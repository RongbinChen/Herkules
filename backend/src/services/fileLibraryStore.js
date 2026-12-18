// Client for the DGX file-library daemon.
//
// The VPS never stores library bytes. put/get/copy/delete are HTTP calls to
// 127.0.0.1:9101, which a reverse SSH tunnel forwards to the daemon on the DGX.
// There is no local-disk fallback: a missing token or an explicit empty URL
// makes this return null, and the routes answer 503 instead of writing a file
// under /home/ubuntu.
import { request as httpRequest } from 'http';
import { request as httpsRequest } from 'https';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import { isSafeStoredName } from '../../../shared/fileLibrary.js';

const PUT_TIMEOUT_MS = Number(process.env.FILE_LIBRARY_TIMEOUT_MS || 120000);

export class LibraryOfflineError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LibraryOfflineError';
  }
}

function assertName(storedName) {
  if (!isSafeStoredName(storedName)) {
    throw Object.assign(new Error('invalid object name'), { status: 400 });
  }
}

function transport(url) {
  return url.protocol === 'https:' ? httpsRequest : httpRequest;
}

function call({ baseUrl, token, method, pathname, headers, timeout = PUT_TIMEOUT_MS }) {
  const url = new URL(pathname, `${baseUrl}/`);
  return new Promise((resolve, reject) => {
    const req = transport(url)(url, {
      method,
      headers: { 'X-Library-Token': token, ...(headers || {}) },
      timeout,
    }, (res) => resolve(res));
    req.on('error', (err) => reject(new LibraryOfflineError(err.message)));
    req.on('timeout', () => {
      req.destroy();
      reject(new LibraryOfflineError('timeout'));
    });
    req.end();
  });
}

function readBody(res, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        res.destroy();
        reject(new Error('storage response too large'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(text ? JSON.parse(text) : {}); } catch { resolve({ raw: text }); }
    });
    res.on('error', reject);
  });
}

export function createDgxFileStore({ baseUrl, token, timeoutMs = PUT_TIMEOUT_MS } = {}) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  if (!base || !token) throw new Error('file library store needs a URL and a token');

  return {
    kind: 'dgx',
    baseUrl: base,

    async health() {
      try {
        const res = await call({ baseUrl: base, token, method: 'GET', pathname: '/health', timeout: 4000 });
        res.resume();
        return res.statusCode === 200;
      } catch {
        return false;
      }
    },

    async put(storedName, filePath) {
      assertName(storedName);
      const size = (await stat(filePath)).size;
      const res = await new Promise((resolve, reject) => {
        const url = new URL(`/objects/${storedName}`, `${base}/`);
        const req = transport(url)(url, {
          method: 'PUT',
          headers: {
            'X-Library-Token': token,
            'Content-Type': 'application/octet-stream',
            'Content-Length': size,
          },
          timeout: timeoutMs,
        }, resolve);
        req.on('error', (err) => reject(new LibraryOfflineError(err.message)));
        req.on('timeout', () => {
          req.destroy();
          reject(new LibraryOfflineError('timeout'));
        });
        createReadStream(filePath).on('error', (err) => {
          req.destroy(err);
          reject(err);
        }).pipe(req);
      });
      const body = await readBody(res);
      if (res.statusCode === 201) return { size: body.size ?? size };
      if (res.statusCode >= 500 || res.statusCode === 401) {
        throw new LibraryOfflineError(`storage ${res.statusCode}`);
      }
      throw Object.assign(new Error(body.error || 'upload to storage failed'), { status: res.statusCode });
    },

    async open(storedName) {
      assertName(storedName);
      const res = await call({ baseUrl: base, token, method: 'GET', pathname: `/objects/${storedName}` });
      if (res.statusCode === 404) {
        res.resume();
        return null;
      }
      if (res.statusCode !== 200) {
        res.resume();
        throw new LibraryOfflineError(`storage ${res.statusCode}`);
      }
      return {
        size: Number(res.headers['content-length'] || 0),
        stream: res,
      };
    },

    async delete(storedName) {
      assertName(storedName);
      const res = await call({ baseUrl: base, token, method: 'DELETE', pathname: `/objects/${storedName}`, timeout: 20000 });
      const body = await readBody(res);
      if (res.statusCode === 200) return { missing: Boolean(body.missing) };
      throw new LibraryOfflineError(`storage ${res.statusCode}`);
    },

    async copy(fromName, toName) {
      assertName(fromName);
      assertName(toName);
      const payload = Buffer.from(JSON.stringify({ dest: toName }));
      const res = await new Promise((resolve, reject) => {
        const url = new URL(`/objects/${fromName}/copy`, `${base}/`);
        const req = transport(url)(url, {
          method: 'POST',
          headers: {
            'X-Library-Token': token,
            'Content-Type': 'application/json',
            'Content-Length': payload.length,
          },
          timeout: timeoutMs,
        }, resolve);
        req.on('error', (err) => reject(new LibraryOfflineError(err.message)));
        req.on('timeout', () => {
          req.destroy();
          reject(new LibraryOfflineError('timeout'));
        });
        req.end(payload);
      });
      const body = await readBody(res);
      if (res.statusCode === 201) return { size: body.size };
      if (res.statusCode === 404) throw Object.assign(new Error('missing'), { status: 404 });
      if (res.statusCode >= 500 || res.statusCode === 401) throw new LibraryOfflineError(`storage ${res.statusCode}`);
      throw Object.assign(new Error(body.error || 'copy failed'), { status: res.statusCode });
    },
  };
}

// Null when the library is not configured. An empty URL is the explicit off
// switch (local dev, or before the DGX side exists). A missing token is also
// off — we do not talk to the port unauthenticated, and we do not write locally.
export function fileLibraryStoreFromEnv(env = process.env) {
  if (env.FILE_LIBRARY_DGX_URL === '') return null;
  const token = String(env.FILE_LIBRARY_TOKEN || '').trim();
  if (!token) return null;
  const baseUrl = String(env.FILE_LIBRARY_DGX_URL || 'http://127.0.0.1:9101').replace(/\/$/, '');
  return createDgxFileStore({ baseUrl, token });
}

export function createMemoryFileStore() {
  const files = new Map();
  return {
    kind: 'memory',
    files,
    async health() { return true; },
    async put(storedName, filePath) {
      assertName(storedName);
      const { readFile } = await import('fs/promises');
      const buf = await readFile(filePath);
      files.set(storedName, buf);
      return { size: buf.length };
    },
    async open(storedName) {
      assertName(storedName);
      const buf = files.get(storedName);
      if (!buf) return null;
      const { Readable } = await import('stream');
      return { size: buf.length, stream: Readable.from(buf) };
    },
    async delete(storedName) {
      assertName(storedName);
      const had = files.delete(storedName);
      return { missing: !had };
    },
    async copy(fromName, toName) {
      assertName(fromName);
      assertName(toName);
      const buf = files.get(fromName);
      if (!buf) throw Object.assign(new Error('missing'), { status: 404 });
      if (files.has(toName)) throw Object.assign(new Error('already exists'), { status: 409 });
      const next = Buffer.from(buf);
      files.set(toName, next);
      return { size: next.length };
    },
  };
}
