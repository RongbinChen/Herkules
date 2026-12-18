#!/usr/bin/env node
/**
 * File-library object store. Run this on the DGX, not on the Lightsail VPS.
 *
 * The main site cannot dial the DGX (no public address; Mihomo TUN). The DGX
 * already dials out with an SSH reverse tunnel that publishes the OCR worker
 * on the VPS at 127.0.0.1:9099 (contract-ocr-tunnel.service). This process is
 * a second listener, on 127.0.0.1:9101, in its own directory. It does not read
 * contract files and it does not attach to the OCR worker.
 *
 * Bytes land only under FILE_LIBRARY_DIR. The default is
 * /home/henner/calendar/file-library — a sibling of the contract backup at
 * /home/henner/calendar/vps-backups/contract-files, not inside it. The VPS
 * directory /home/ubuntu/contract-files is refused by name as well.
 *
 * The VPS backend streams uploads and downloads over that tunnel. It does not
 * keep a copy. Deploy steps (do not apply them from the app repo):
 *
 *   1. On the DGX, pick a long token and a directory outside contract-files:
 *        FILE_LIBRARY_TOKEN=$(openssl rand -hex 32)
 *        FILE_LIBRARY_DIR=/home/henner/calendar/file-library
 *        FILE_LIBRARY_PORT=9101
 *      Start, bound to loopback only:
 *        node backend/scripts/dgx-file-library.mjs
 *      A systemd unit is fine. Do not reuse contract-ocr.service.
 *
 *   2. On the DGX, add a NEW reverse tunnel. Do not edit
 *      contract-ocr-tunnel.service — that one must keep publishing only 9099.
 *        ssh -N -o ExitOnForwardFailure=yes \
 *          -i /home/henner/calendar/LightsailDefaultKey-ap-northeast-1.pem \
 *          -R 127.0.0.1:9101:127.0.0.1:9101 \
 *          ubuntu@35.76.38.203
 *      GatewayPorts stays off. 9101 on the VPS is loopback, not a public port.
 *      Put that ssh in its own unit (file-library-tunnel.service).
 *
 *   3. On the VPS, in /home/ubuntu/calendar-app/.env (same token):
 *        FILE_LIBRARY_DGX_URL=http://127.0.0.1:9101
 *        FILE_LIBRARY_TOKEN=<the token from step 1>
 *      Then: pm2 reload calendar-backend --update-env
 *      Leave the token unset and the library refuses uploads. It will not
 *      fall back to a directory on the VPS.
 *
 *   4. schema.prisma gained LibraryNode / LibraryShare / LibraryStar. Auto-deploy
 *      stops on that diff. On the VPS, after a backup:
 *        bash scripts/backup-db.sh
 *        cd backend && npx prisma db push && npx prisma generate
 *      The push adds tables only. Then re-run the deploy workflow.
 *
 *   One library file may be 60 MiB. Nginx must allow the multipart body around
 *   it. The repo copies proxy/nginx.conf (Docker sandbox) and
 *   proxy/nginx-host.conf say client_max_body_size 64m. Neither is installed
 *   by deploy. The live host config is /etc/nginx/sites-enabled/herkulesgroup
 *   (it was 45m). On the VPS, set that directive to 64m, then:
 *     sudo nginx -t && sudo systemctl reload nginx
 *   Do not do that from the app deploy.
 *
 * Object names are UUID + extension. Anything else, including "..", is 400.
 */
import { createHash, timingSafeEqual } from 'crypto';
import { createServer } from 'http';
import { constants as fsConstants, createWriteStream, existsSync, mkdirSync } from 'fs';
import { copyFile, lstat, mkdir, open, readdir, rename, rm } from 'fs/promises';
import path from 'path';
import { pathToFileURL } from 'url';
import { MAX_LIBRARY_BYTES, isSafeStoredName } from '../../shared/fileLibrary.js';

export const DEFAULT_LIBRARY_DIR = '/home/henner/calendar/file-library';

export function assertLibraryDir(dir) {
  const resolved = path.resolve(String(dir || ''));
  const parts = resolved.split(path.sep).filter(Boolean);
  if (parts.includes('contract-files')) {
    throw new Error(`Refusing to store the file library inside contract-files (${resolved})`);
  }
  if (resolved === path.parse(resolved).root) {
    throw new Error('Refusing to use the filesystem root as the file library');
  }
  return resolved;
}

function tokenOk(got, expected) {
  const a = createHash('sha256').update(String(got ?? ''), 'utf8').digest();
  const b = createHash('sha256').update(String(expected), 'utf8').digest();
  return timingSafeEqual(a, b);
}

function objectPath(root, name) {
  let decoded = name;
  try { decoded = decodeURIComponent(name); } catch { return null; }
  if (!isSafeStoredName(decoded)) return null;
  const abs = path.resolve(root, decoded);
  if (abs !== path.join(root, decoded)) return null;
  if (!abs.startsWith(root + path.sep)) return null;
  return abs;
}

function send(res, status, body) {
  const payload = body == null ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function unauthorized(res) {
  send(res, 401, { error: 'unauthorized' });
}

async function discard(req) {
  await new Promise((resolve) => {
    req.on('data', () => {});
    req.on('end', resolve);
    req.on('error', resolve);
    req.resume();
  });
}

function readJson(req, limit = 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('invalid json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function putObject(req, res, abs, maxBytes) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > maxBytes) {
    req.resume();
    send(res, 413, { error: 'too large' });
    return;
  }
  const partial = `${abs}.partial`;
  await rm(partial, { force: true });
  let received = 0;
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      const out = createWriteStream(partial, { flags: 'wx' });
      req.on('data', (chunk) => {
        received += chunk.length;
        if (received > maxBytes) {
          req.unpipe(out);
          out.destroy();
          req.resume();
          done(Object.assign(new Error('too large'), { status: 413 }));
        }
      });
      req.on('error', (err) => { out.destroy(); done(err); });
      out.on('error', (err) => done(err));
      out.on('finish', () => done());
      req.pipe(out);
    });
    const info = await lstat(partial);
    if (!info.isFile() || info.isSymbolicLink()) {
      await rm(partial, { force: true });
      send(res, 400, { error: 'not a regular file' });
      return;
    }
    await rename(partial, abs);
    send(res, 201, { ok: true, size: received });
  } catch (err) {
    await rm(partial, { force: true });
    if (err?.code === 'EEXIST') {
      send(res, 409, { error: 'already exists' });
      return;
    }
    if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'write failed' });
  }
}

async function handle(req, res, { root, token, maxBytes }) {
  if (!tokenOk(req.headers['x-library-token'], token)) {
    await discard(req);
    unauthorized(res);
    return;
  }
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const parts = url.pathname.split('/').filter(Boolean);

  if (req.method === 'GET' && url.pathname === '/health') {
    send(res, 200, { ok: true });
    return;
  }

  if (parts[0] !== 'objects' || parts.length < 2 || parts.length > 3) {
    await discard(req);
    send(res, 404, { error: 'not found' });
    return;
  }
  const abs = objectPath(root, parts[1]);
  if (!abs) {
    await discard(req);
    send(res, 400, { error: 'invalid object name' });
    return;
  }

  if (req.method === 'PUT' && parts.length === 2) {
    if (existsSync(abs)) {
      req.resume();
      send(res, 409, { error: 'already exists' });
      return;
    }
    await putObject(req, res, abs, maxBytes);
    return;
  }

  if (req.method === 'GET' && parts.length === 2) {
    try {
      const info = await lstat(abs);
      if (!info.isFile() || info.isSymbolicLink()) {
        send(res, 404, { error: 'not found' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      const fh = await open(abs, 'r');
      const stream = fh.createReadStream();
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (err) {
      if (err.code === 'ENOENT') send(res, 404, { error: 'not found' });
      else send(res, 500, { error: 'read failed' });
    }
    return;
  }

  if (req.method === 'DELETE' && parts.length === 2) {
    try {
      const info = await lstat(abs);
      if (info.isSymbolicLink() || !info.isFile()) {
        send(res, 400, { error: 'not a regular file' });
        return;
      }
      await rm(abs);
      send(res, 200, { ok: true, missing: false });
    } catch (err) {
      if (err.code === 'ENOENT') send(res, 200, { ok: true, missing: true });
      else send(res, 500, { error: 'delete failed' });
    }
    return;
  }

  if (req.method === 'POST' && parts.length === 3 && parts[2] === 'copy') {
    let body;
    try { body = await readJson(req); } catch (err) {
      if (!res.headersSent) send(res, err.status || 400, { error: err.message });
      return;
    }
    const dest = objectPath(root, body?.dest || '');
    if (!dest) {
      send(res, 400, { error: 'invalid object name' });
      return;
    }
    if (dest === abs) {
      send(res, 400, { error: 'same object' });
      return;
    }
    try {
      const info = await lstat(abs);
      if (!info.isFile() || info.isSymbolicLink()) {
        send(res, 404, { error: 'not found' });
        return;
      }
      await copyFile(abs, dest, fsConstants.COPYFILE_EXCL);
      send(res, 201, { ok: true, size: info.size });
    } catch (err) {
      if (err.code === 'ENOENT') send(res, 404, { error: 'not found' });
      else if (err.code === 'EEXIST') send(res, 409, { error: 'already exists' });
      else send(res, 500, { error: 'copy failed' });
    }
    return;
  }

  await discard(req);
  send(res, 404, { error: 'not found' });
}

export function createLibraryServer({ dir, token, maxBytes = MAX_LIBRARY_BYTES } = {}) {
  if (typeof token !== 'string' || token.trim().length < 16) {
    throw new Error('FILE_LIBRARY_TOKEN must be at least 16 characters');
  }
  const root = assertLibraryDir(dir);
  mkdirSync(root, { recursive: true });
  return createServer((req, res) => {
    handle(req, res, { root, token: token.trim(), maxBytes }).catch((err) => {
      if (!res.headersSent) send(res, 500, { error: 'failed' });
      else res.destroy();
      console.error('[file-library]', err.message);
    });
  });
}

async function sweepPartials(root) {
  let names = [];
  try { names = await readdir(root); } catch { return; }
  await Promise.all(names.filter((name) => name.endsWith('.partial')).map((name) => (
    rm(path.join(root, name), { force: true })
  )));
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isDirectRun()) {
  const token = String(process.env.FILE_LIBRARY_TOKEN || '').trim();
  const dir = assertLibraryDir(process.env.FILE_LIBRARY_DIR || DEFAULT_LIBRARY_DIR);
  const port = Number(process.env.FILE_LIBRARY_PORT || 9101);
  if (!token || token.length < 16) {
    console.error('FILE_LIBRARY_TOKEN is missing. Refusing to start. Bytes will not be written anywhere.');
    process.exit(1);
  }
  await mkdir(dir, { recursive: true });
  await sweepPartials(dir);
  const server = createLibraryServer({ dir, token });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[file-library] 127.0.0.1:${port}  dir=${dir}`);
  });
}
