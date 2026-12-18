import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { openAsBlob } from 'fs';
import { mkdtemp, readdir, rm, truncate, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createLibraryRouter } from '../src/routes/library.js';
import { createMemoryFileStore, createDgxFileStore, LibraryOfflineError } from '../src/services/fileLibraryStore.js';
import { createLibraryServer } from '../scripts/dgx-file-library.mjs';
import { createMemoryLibraryDb } from './memoryLibraryDb.js';
import { MAX_LIBRARY_BYTES } from '../../shared/fileLibrary.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'library-route-test-secret';

const DWG = 'JZ-S-P-00-001 总平面布置图 2026.09.26_t3.dwg';
const USERS = [
  { id: 1, name: 'Ada Lovelace', email: 'ada@example.com' },
  { id: 2, name: 'Grace Hopper', email: 'grace@example.com' },
];

function bearer(userId) {
  return `Bearer ${jwt.sign({ userId, email: `u${userId}@example.com`, isAdmin: false }, process.env.JWT_SECRET)}`;
}

async function boot({ store, tmpDir } = {}) {
  const db = createMemoryLibraryDb({ users: USERS });
  const app = express();
  app.use(express.json());
  app.use('/api/library', createLibraryRouter({
    prisma: db,
    store: store === undefined ? createMemoryFileStore() : store,
    tmpDir,
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, db, base: `http://127.0.0.1:${server.address().port}/api/library` };
}

async function upload(base, { name = DWG, bytes = 'cad-bytes', parentId, userId = 1 } = {}) {
  const body = new FormData();
  body.append('file', new Blob([bytes]), name);
  if (parentId != null) body.append('parentId', String(parentId));
  const res = await fetch(`${base}/files`, { method: 'POST', headers: { Authorization: bearer(userId) }, body });
  return { status: res.status, data: await res.json() };
}

test('library routes do not point at contract storage', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const route = readFileSync(path.join(here, '../src/routes/library.js'), 'utf8');
  const service = readFileSync(path.join(here, '../src/services/fileLibrary.js'), 'utf8');
  assert.doesNotMatch(route, /contract-files|CONTRACT_STORAGE_DIR|\/home\/ubuntu\/contract/);
  assert.doesNotMatch(service, /contract-files|CONTRACT_STORAGE_DIR|\/home\/ubuntu\/contract/);
});

test('the library is private, and a share link downloads only that file', async () => {
  const { server, base } = await boot();
  try {
    const closed = await fetch(`${base}/nodes`);
    assert.equal(closed.status, 401);

    const up = await upload(base);
    assert.equal(up.status, 201, JSON.stringify(up.data));
    assert.equal(up.data.name, DWG);
    assert.equal(up.data.typeLabel, 'DWG');
    assert.equal(up.data.uploadedBy.name, 'Ada Lovelace');
    assert.equal(up.data.storedName, undefined);

    const list = await fetch(`${base}/nodes`, { headers: { Authorization: bearer(2) } });
    const listed = await list.json();
    assert.equal(listed.nodes.length, 1);
    assert.equal(listed.nodes[0].name, DWG);
    assert.equal(JSON.stringify(listed).includes('storedName'), false);

    const shareRes = await fetch(`${base}/nodes/${up.data.id}/shares`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 7 }),
    });
    const share = await shareRes.json();
    assert.equal(shareRes.status, 201);
    assert.equal(share.token.length, 43);
    assert.equal(share.path, `/api/library/shared/${share.token}`);

    const pub = await fetch(`${base}/shared/${share.token}`);
    assert.equal(pub.status, 200);
    assert.match(pub.headers.get('content-disposition'), /attachment;/);
    assert.match(pub.headers.get('content-disposition'), /filename\*=UTF-8''/);
    assert.equal(pub.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await pub.text(), 'cad-bytes');

    const guess = await fetch(`${base}/shared/${'a'.repeat(43)}`);
    assert.equal(guess.status, 404);
    const guessBody = await guess.text();
    assert.equal(guessBody.includes(DWG), false);
    assert.equal(guessBody.includes('cad-bytes'), false);

    const links = await fetch(`${base}/nodes/${up.data.id}/shares`, { headers: { Authorization: bearer(2) } });
    const managed = await links.json();
    assert.equal(managed.links.length, 1);
    assert.equal(managed.links[0].createdBy.name, 'Ada Lovelace');

    const second = await fetch(`${base}/nodes/${up.data.id}/shares`, {
      method: 'POST',
      headers: { Authorization: bearer(2), 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 15 }),
    });
    const share2 = await second.json();
    const revoke = await fetch(`${base}/shares/${share.id}/revoke`, {
      method: 'POST',
      headers: { Authorization: bearer(2) },
    });
    assert.equal(revoke.status, 200);
    const dead = await fetch(`${base}/shared/${share.token}`);
    assert.equal(dead.status, 404);
    const still = await fetch(`${base}/shared/${share2.token}`);
    assert.equal(still.status, 200);
    assert.equal(await still.text(), 'cad-bytes');

    const after = await fetch(`${base}/nodes/${up.data.id}/shares`, { headers: { Authorization: bearer(1) } });
    const afterBody = await after.json();
    const revoked = afterBody.links.find((link) => link.id === share.id);
    assert.equal(revoked.token, null);
    assert.equal(revoked.state, 'revoked');
    assert.ok(revoked.revokedAt);
    assert.ok(revoked.expiresAt);
  } finally {
    server.close();
  }
});

test('a share link expires and the download explains that instead of sending the file', async () => {
  const { server, base, db } = await boot();
  try {
    const up = await upload(base, { bytes: 'secret-bytes' });
    const missing = await fetch(`${base}/nodes/${up.data.id}/shares`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(missing.status, 400);

    const bad = await fetch(`${base}/nodes/${up.data.id}/shares`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 10 }),
    });
    const badBody = await bad.json();
    assert.equal(bad.status, 400);
    assert.equal(badBody.code, 'BAD_EXPIRY');

    const shareRes = await fetch(`${base}/nodes/${up.data.id}/shares`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 30 }),
    });
    const share = await shareRes.json();
    assert.equal(shareRes.status, 201);
    assert.equal(share.state, 'active');
    const remaining = new Date(share.expiresAt).getTime() - Date.now();
    assert.ok(remaining > 29.9 * 24 * 60 * 60 * 1000);
    assert.ok(remaining < 30.1 * 24 * 60 * 60 * 1000);

    const live = await fetch(`${base}/shared/${share.token}`);
    assert.equal(live.status, 200);
    assert.equal(await live.text(), 'secret-bytes');

    await db.libraryShare.update({
      where: { id: share.id },
      data: { expiresAt: new Date(Date.now() - 60 * 1000) },
    });
    const expired = await fetch(`${base}/shared/${share.token}`);
    assert.equal(expired.status, 410);
    assert.match(expired.headers.get('content-type'), /text\/html/);
    assert.equal(expired.headers.get('content-disposition'), null);
    const page = await expired.text();
    assert.match(page, /This download link has expired/);
    assert.match(page, /此下载链接已过期/);
    assert.equal(page.includes('secret-bytes'), false);
    assert.equal(page.includes(DWG), false);

    const managed = await fetch(`${base}/nodes/${up.data.id}/shares`, { headers: { Authorization: bearer(1) } });
    const row = (await managed.json()).links.find((link) => link.id === share.id);
    assert.equal(row.state, 'expired');
    assert.equal(row.path, null);
    assert.equal(row.token, null);
    assert.ok(row.expiresAt);
  } finally {
    server.close();
  }
});

test('upload, folder move, rename, copy, star, and delete', async () => {
  const store = createMemoryFileStore();
  const { server, base } = await boot({ store });
  try {
    const folder = await fetch(`${base}/folders`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '总图' }),
    });
    const folderBody = await folder.json();
    assert.equal(folder.status, 201);

    const child = await fetch(`${base}/folders`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '内层', parentId: folderBody.id }),
    });
    const childBody = await child.json();

    const up = await upload(base, { parentId: folderBody.id, bytes: 'one' });
    assert.equal(up.status, 201);
    const inside = await fetch(`${base}/nodes?parentId=${folderBody.id}`, { headers: { Authorization: bearer(1) } });
    const insideBody = await inside.json();
    assert.deepEqual(insideBody.breadcrumb.map((crumb) => crumb.name), ['总图']);
    assert.equal(insideBody.nodes.some((node) => node.name === DWG), true);

    const renamed = await fetch(`${base}/nodes/${up.data.id}`, {
      method: 'PATCH',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'renamed 总图.dwg' }),
    });
    assert.equal((await renamed.json()).name, 'renamed 总图.dwg');

    const clash = await fetch(`${base}/folders`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '总图' }),
    });
    assert.equal(clash.status, 409);

    const moved = await fetch(`${base}/nodes/${up.data.id}/move`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: childBody.id }),
    });
    assert.equal(moved.status, 200);
    assert.equal((await moved.json()).parentId, childBody.id);

    const cycle = await fetch(`${base}/nodes/${folderBody.id}/move`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: childBody.id }),
    });
    const cycleBody = await cycle.json();
    assert.equal(cycle.status, 400);
    assert.equal(cycleBody.code, 'CYCLE');

    const copied = await fetch(`${base}/nodes/${up.data.id}/copy`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null }),
    });
    const copyBody = await copied.json();
    assert.equal(copied.status, 201);
    assert.match(copyBody.name, /\(copy\)\.dwg$/);
    assert.notEqual(copyBody.id, up.data.id);

    await fetch(`${base}/nodes/${up.data.id}`, { method: 'DELETE', headers: { Authorization: bearer(1) } });
    const copyDl = await fetch(`${base}/nodes/${copyBody.id}/download`, { headers: { Authorization: bearer(2) } });
    assert.equal(copyDl.status, 200);
    assert.equal(await copyDl.text(), 'one');

    const star = await fetch(`${base}/nodes/${copyBody.id}/star`, {
      method: 'POST',
      headers: { Authorization: bearer(1) },
    });
    assert.deepEqual(await star.json(), { starred: true });
    const asAda = await fetch(`${base}/nodes`, { headers: { Authorization: bearer(1) } });
    const asGrace = await fetch(`${base}/nodes`, { headers: { Authorization: bearer(2) } });
    assert.equal((await asAda.json()).nodes.find((node) => node.id === copyBody.id).starred, true);
    assert.equal((await asGrace.json()).nodes.find((node) => node.id === copyBody.id).starred, false);

    const info = await fetch(`${base}/nodes/${copyBody.id}`, { headers: { Authorization: bearer(1) } });
    const infoBody = await info.json();
    assert.equal(infoBody.typeLabel, 'DWG');
    assert.equal(infoBody.size, 3);
    assert.equal(infoBody.uploadedBy.name, 'Ada Lovelace');
    assert.ok(infoBody.createdAt);

    const sneaky = await upload(base, { name: '../../etc/passwd.dwg', bytes: 'no' });
    assert.equal(sneaky.status, 201);
    assert.equal(sneaky.data.name, 'passwd.dwg');
    assert.equal(JSON.stringify(sneaky.data).includes('storedName'), false);

    const exe = await upload(base, { name: 'virus.exe', bytes: 'no' });
    assert.equal(exe.status, 400);
    assert.equal(exe.data.code, 'BAD_TYPE');
    assert.equal([...store.files.keys()].some((name) => name.endsWith('.exe')), false);
  } finally {
    server.close();
  }
});

test('offline upload returns 503 and leaves the folder empty', async () => {
  const store = {
    async health() { return false; },
    async put() { throw new LibraryOfflineError('tunnel down'); },
    async open() { throw new LibraryOfflineError('tunnel down'); },
    async delete() { throw new LibraryOfflineError('tunnel down'); },
    async copy() { throw new LibraryOfflineError('tunnel down'); },
  };
  const { server, base } = await boot({ store });
  try {
    const status = await fetch(`${base}/status`, { headers: { Authorization: bearer(1) } });
    assert.deepEqual(await status.json(), { configured: true, reachable: false });
    const up = await upload(base);
    assert.equal(up.status, 503);
    assert.equal(up.data.code, 'OFFLINE');
    const list = await fetch(`${base}/nodes`, { headers: { Authorization: bearer(1) } });
    assert.deepEqual((await list.json()).nodes, []);
  } finally {
    server.close();
  }
});

test('without a configured store the API refuses the upload instead of keeping bytes', async () => {
  const { server, base } = await boot({ store: null });
  try {
    const status = await fetch(`${base}/status`, { headers: { Authorization: bearer(1) } });
    assert.deepEqual(await status.json(), { configured: false, reachable: false });
    const up = await upload(base);
    assert.equal(up.status, 503);
    assert.equal(up.data.code, 'NOT_CONFIGURED');
    const guess = await fetch(`${base}/shared/${'b'.repeat(43)}`);
    assert.equal(guess.status, 404);
  } finally {
    server.close();
  }
});

test('an upload through the router lands only in the DGX directory and the temp file is removed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'herkules-dgx-'));
  const tmp = await mkdtemp(path.join(tmpdir(), 'herkules-upload-'));
  const daemon = createLibraryServer({ dir, token: 'integration-token-0123456789', maxBytes: 1024 * 1024 });
  await new Promise((resolve) => daemon.listen(0, '127.0.0.1', resolve));
  const store = createDgxFileStore({
    baseUrl: `http://127.0.0.1:${daemon.address().port}`,
    token: 'integration-token-0123456789',
  });
  const { server, base } = await boot({ store, tmpDir: tmp });
  try {
    const up = await upload(base, { name: DWG, bytes: 'dgx-only' });
    assert.equal(up.status, 201, JSON.stringify(up.data));
    const names = await readdir(dir);
    assert.equal(names.length, 1);
    assert.match(names[0], /\.dwg$/);
    const dl = await fetch(`${base}/nodes/${up.data.id}/download`, { headers: { Authorization: bearer(1) } });
    assert.equal(await dl.text(), 'dgx-only');
    const leftovers = await readdir(tmp);
    assert.deepEqual(leftovers, []);
    await fetch(`${base}/nodes/${up.data.id}`, { method: 'DELETE', headers: { Authorization: bearer(1) } });
    assert.deepEqual(await readdir(dir), []);
  } finally {
    server.close();
    daemon.close();
    await rm(dir, { recursive: true, force: true });
    await rm(tmp, { recursive: true, force: true });
  }
});

async function uploadSized(base, size) {
  const dir = await mkdtemp(path.join(tmpdir(), 'herkules-sized-'));
  const file = path.join(dir, 'sized.dwg');
  await writeFile(file, Buffer.from([1]));
  await truncate(file, size);
  const body = new FormData();
  body.append('file', await openAsBlob(file), 'sized.dwg');
  try {
    const res = await fetch(`${base}/files`, {
      method: 'POST',
      headers: { Authorization: bearer(1) },
      body,
    });
    const data = await res.json();
    return { status: res.status, data };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function downloadName(header) {
  const star = String(header || '').split("filename*=UTF-8''")[1] || '';
  return decodeURIComponent(star);
}

test('rename changes the displayed name only and keeps the stored file and share link', async () => {
  const { server, base, db } = await boot();
  const original = '690d18eb9a3af6ff474de12347385033.mp4';
  try {
    const up = await upload(base, { name: original, bytes: 'video-bytes' });
    assert.equal(up.status, 201, JSON.stringify(up.data));
    const before = await db.libraryNode.findUnique({ where: { id: up.data.id } });

    const shareRes = await fetch(`${base}/nodes/${up.data.id}/shares`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: 7 }),
    });
    const share = await shareRes.json();
    assert.equal(shareRes.status, 201);

    const renamed = await fetch(`${base}/nodes/${up.data.id}`, {
      method: 'PATCH',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '现场视频' }),
    });
    const renamedBody = await renamed.json();
    assert.equal(renamed.status, 200, JSON.stringify(renamedBody));
    assert.equal(renamedBody.name, '现场视频.mp4');

    const after = await db.libraryNode.findUnique({ where: { id: up.data.id } });
    assert.equal(after.storedName, before.storedName);
    assert.notEqual(after.storedName, null);

    const pub = await fetch(`${base}/shared/${share.token}`);
    assert.equal(pub.status, 200);
    assert.equal(downloadName(pub.headers.get('content-disposition')), '现场视频.mp4');
    assert.equal(await pub.text(), 'video-bytes');

    const direct = await fetch(`${base}/nodes/${up.data.id}/download`, { headers: { Authorization: bearer(1) } });
    assert.equal(direct.status, 200);
    assert.equal(downloadName(direct.headers.get('content-disposition')), '现场视频.mp4');

    const other = await upload(base, { name: 'other.mp4', bytes: 'other' });
    const clash = await fetch(`${base}/nodes/${other.data.id}`, {
      method: 'PATCH',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '现场视频.mp4' }),
    });
    const clashBody = await clash.json();
    assert.equal(clash.status, 409);
    assert.equal(clashBody.code, 'CONFLICT');

    const slash = await fetch(`${base}/nodes/${up.data.id}`, {
      method: 'PATCH',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'folder/现场视频.mp4' }),
    });
    const slashBody = await slash.json();
    assert.equal(slash.status, 400);
    assert.equal(slashBody.code, 'BAD_NAME');
    const still = await fetch(`${base}/nodes/${up.data.id}`, { headers: { Authorization: bearer(1) } });
    assert.equal((await still.json()).name, '现场视频.mp4');

    const blank = await fetch(`${base}/nodes/${up.data.id}`, {
      method: 'PATCH',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '   ' }),
    });
    assert.equal(blank.status, 400);
    assert.equal((await blank.json()).code, 'BAD_NAME');

    const blocked = await fetch(`${base}/nodes/${up.data.id}`, {
      method: 'PATCH',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '现场视频.exe' }),
    });
    assert.equal(blocked.status, 400);
    assert.equal((await blocked.json()).code, 'BAD_TYPE');

    const folder = await fetch(`${base}/folders`, {
      method: 'POST',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '总图' }),
    });
    const folderBody = await folder.json();
    const folderRenamed = await fetch(`${base}/nodes/${folderBody.id}`, {
      method: 'PATCH',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '图纸' }),
    });
    assert.equal((await folderRenamed.json()).name, '图纸');
    const folderSlash = await fetch(`${base}/nodes/${folderBody.id}`, {
      method: 'PATCH',
      headers: { Authorization: bearer(1), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '图纸/备份' }),
    });
    assert.equal(folderSlash.status, 400);
    assert.equal((await folderSlash.json()).code, 'BAD_NAME');
  } finally {
    server.close();
  }
});

test('a file of exactly 60 MB is stored and one byte more is rejected', async () => {
  const store = createMemoryFileStore();
  const { server, base } = await boot({ store });
  try {
    const ok = await uploadSized(base, MAX_LIBRARY_BYTES);
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.size, MAX_LIBRARY_BYTES);
    assert.equal(ok.data.name, 'sized.dwg');
    assert.equal([...store.files.values()][0].length, MAX_LIBRARY_BYTES);

    const over = await uploadSized(base, MAX_LIBRARY_BYTES + 1);
    assert.equal(over.status, 413);
    assert.equal(over.data.code, 'TOO_LARGE');
    assert.match(over.data.error, /60 MB/);
    assert.equal(store.files.size, 1);
    const list = await fetch(`${base}/nodes`, { headers: { Authorization: bearer(1) } });
    const names = (await list.json()).nodes.map((node) => node.name);
    assert.deepEqual(names, ['sized.dwg']);
  } finally {
    server.close();
  }
});
