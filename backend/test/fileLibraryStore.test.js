import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { createLibraryServer } from '../scripts/dgx-file-library.mjs';
import { createDgxFileStore, fileLibraryStoreFromEnv } from '../src/services/fileLibraryStore.js';
import { MAX_LIBRARY_BYTES, storedNameFor } from '../../shared/fileLibrary.js';

const TOKEN = 'library-test-token-0123456789';

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return port;
}

test('the VPS client is off unless a token is configured, and it never implies a local directory', () => {
  assert.equal(fileLibraryStoreFromEnv({ FILE_LIBRARY_TOKEN: '', FILE_LIBRARY_DGX_URL: 'http://127.0.0.1:9101' }), null);
  assert.equal(fileLibraryStoreFromEnv({ FILE_LIBRARY_TOKEN: TOKEN, FILE_LIBRARY_DGX_URL: '' }), null);
  assert.equal(fileLibraryStoreFromEnv({}), null);
  const store = fileLibraryStoreFromEnv({ FILE_LIBRARY_TOKEN: TOKEN });
  assert.equal(store.baseUrl, 'http://127.0.0.1:9101');
  assert.equal(store.kind, 'dgx');
});

test('daemon stores, copies, and deletes only inside its own directory', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'herkules-lib-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'herkules-outside-'));
  const server = createLibraryServer({ dir, token: TOKEN, maxBytes: 1024 * 1024 });
  const port = await listen(server);
  const store = createDgxFileStore({ baseUrl: `http://127.0.0.1:${port}`, token: TOKEN });
  const name = storedNameFor('plan.dwg', randomUUID());
  const copy = storedNameFor('plan.dwg', randomUUID());
  const src = path.join(outside, 'upload.bin');
  await writeFile(src, Buffer.from('DWG-BYTES'));
  try {
    assert.equal(await store.health(), true);
    const put = await store.put(name, src);
    assert.equal(put.size, 9);
    const opened = await store.open(name);
    const chunks = [];
    for await (const chunk of opened.stream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), 'DWG-BYTES');
    await store.copy(name, copy);
    const copied = await readFile(path.join(dir, copy));
    assert.equal(copied.toString(), 'DWG-BYTES');
    await store.delete(name);
    assert.equal(await store.open(name), null);
    const left = await readdir(dir);
    assert.deepEqual(left.sort(), [copy]);
    const info = await stat(path.join(dir, copy));
    assert.equal(info.isFile(), true);

    const bad = await fetch(`http://127.0.0.1:${port}/objects/${name}`, { method: 'PUT', body: 'nope' });
    assert.equal(bad.status, 401);
    const traversal = await fetch(`http://127.0.0.1:${port}/objects/..%2F..%2Fetc%2Fpasswd`, {
      method: 'PUT',
      headers: { 'X-Library-Token': TOKEN, 'Content-Type': 'application/octet-stream' },
      body: 'nope',
    });
    assert.equal(traversal.status, 400);
    const names = await readdir(dir);
    assert.deepEqual(names, [copy]);
    const outsideNames = await readdir(outside);
    assert.deepEqual(outsideNames, ['upload.bin']);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('daemon refuses a second put of the same object and an oversized body', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'herkules-lib-'));
  const server = createLibraryServer({ dir, token: TOKEN, maxBytes: 8 });
  const port = await listen(server);
  const name = storedNameFor('a.txt', randomUUID());
  try {
    const first = await fetch(`http://127.0.0.1:${port}/objects/${name}`, {
      method: 'PUT',
      headers: { 'X-Library-Token': TOKEN, 'Content-Type': 'application/octet-stream' },
      body: '1234',
    });
    assert.equal(first.status, 201);
    const again = await fetch(`http://127.0.0.1:${port}/objects/${name}`, {
      method: 'PUT',
      headers: { 'X-Library-Token': TOKEN },
      body: '9999',
    });
    assert.equal(again.status, 409);
    const big = await fetch(`http://127.0.0.1:${port}/objects/${storedNameFor('b.txt', randomUUID())}`, {
      method: 'PUT',
      headers: { 'X-Library-Token': TOKEN },
      body: '0123456789abcdef',
    });
    assert.equal(big.status, 413);
    const names = await readdir(dir);
    assert.deepEqual(names.filter((item) => !item.endsWith('.partial')), [name]);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the daemon default ceiling is 60 MiB and refuses a larger declared body', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'herkules-lib-'));
  const server = createLibraryServer({ dir, token: TOKEN });
  const port = await listen(server);
  const name = storedNameFor('plan.dwg', randomUUID());
  try {
    const status = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'PUT',
        path: `/objects/${name}`,
        headers: {
          'X-Library-Token': TOKEN,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(MAX_LIBRARY_BYTES + 1),
        },
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', (err) => {
        if (err.code === 'ECONNRESET') resolve(413);
        else reject(err);
      });
      req.end();
    });
    assert.equal(status, 413);
    assert.equal(MAX_LIBRARY_BYTES, 60 * 1024 * 1024);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
