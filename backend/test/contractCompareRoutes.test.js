import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createCompareRouter } from '../src/routes/contractCompare.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'compare-route-test-secret';

const here = path.dirname(fileURLToPath(import.meta.url));
const JOB_ID = '11111111-1111-4111-8111-111111111111';

function bearer(userId) {
  return `Bearer ${jwt.sign({ userId, email: `u${userId}@example.com`, isAdmin: false }, process.env.JWT_SECRET)}`;
}

async function boot() {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use('/api/contract-compare', createCompareRouter({
    startJob: async (args) => {
      calls.push(args);
      return {
        id: JOB_ID,
        status: 'running',
        phase: 'extract',
        percent: 5,
        run: 1,
        downloads: { docx: false, pdf: false },
      };
    },
    getJob: async ({ id, userId }) => {
      if (userId !== 7 || id !== JOB_ID) return null;
      return { id, status: 'done', downloads: { docx: true, pdf: true } };
    },
    readJobFile: async ({ id, userId, format }) => {
      if (userId !== 7 || id !== JOB_ID) return null;
      return {
        buffer: Buffer.from(format === 'pdf' ? '%PDF' : 'PK'),
        filename: format === 'pdf' ? 'contract-comparison-report.pdf' : 'contract-comparison-report.docx',
      };
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, calls, base: `http://127.0.0.1:${server.address().port}/api/contract-compare` };
}

function twoFiles(nameA = 'a.docx', nameB = 'b.pdf') {
  const body = new FormData();
  body.append('fileA', new Blob(['a']), nameA);
  body.append('fileB', new Blob(['b']), nameB);
  return body;
}

test('comparison is a signed-in route and does not use the contract PIN', () => {
  const route = readFileSync(path.join(here, '../src/routes/contractCompare.js'), 'utf8');
  const contracts = readFileSync(path.join(here, '../src/routes/contracts.js'), 'utf8');
  const index = readFileSync(path.join(here, '../src/index.js'), 'utf8');
  assert.doesNotMatch(route, /requireUnlock|X-Contract-Token|contractTeam/);
  assert.match(route, /authenticateToken/);
  assert.doesNotMatch(contracts, /mountCompareRoutes|contractCompare/);
  assert.match(index, /\/api\/contract-compare/);
});

test('anonymous visitors cannot start, poll, or download a comparison', async () => {
  const { server, calls, base } = await boot();
  try {
    const start = await fetch(base, { method: 'POST', body: twoFiles() });
    assert.equal(start.status, 401);
    assert.equal((await start.json()).error, 'Access token required');
    assert.equal(calls.length, 0);

    const status = await fetch(`${base}/${JOB_ID}`);
    assert.equal(status.status, 401);
    const download = await fetch(`${base}/${JOB_ID}/download`);
    assert.equal(download.status, 401);

    const pinned = await fetch(base, {
      method: 'POST',
      headers: { 'X-Contract-Token': 'not-a-login' },
      body: twoFiles(),
    });
    assert.equal(pinned.status, 401);
    assert.equal(calls.length, 0);
  } finally {
    server.close();
  }
});

test('a signed-in user compares two files without a team PIN, and another user cannot read the job', async () => {
  const { server, calls, base } = await boot();
  try {
    const bad = await fetch(base, {
      method: 'POST',
      headers: { Authorization: bearer(7) },
      body: twoFiles('notes.xlsx', 'sheet.xls'),
    });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /docx/);
    assert.equal(calls.length, 0);

    const one = await fetch(base, {
      method: 'POST',
      headers: { Authorization: bearer(7) },
      body: (() => {
        const body = new FormData();
        body.append('fileA', new Blob(['a']), 'only.docx');
        return body;
      })(),
    });
    assert.equal(one.status, 400);
    assert.equal((await one.json()).error, 'Upload two contracts');

    const start = await fetch(base, {
      method: 'POST',
      headers: { Authorization: bearer(7) },
      body: twoFiles('draft.docx', 'signed.pdf'),
    });
    assert.equal(start.status, 202, await start.clone().text());
    const job = await start.json();
    assert.equal(job.id, JOB_ID);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].userId, 7);
    assert.equal(calls[0].team, undefined);
    assert.equal(calls[0].fileA.filename.endsWith('.docx'), true);
    assert.equal(calls[0].fileB.filename, 'signed.pdf');

    const mine = await fetch(`${base}/${JOB_ID}`, { headers: { Authorization: bearer(7) } });
    assert.equal(mine.status, 200);
    const other = await fetch(`${base}/${JOB_ID}`, { headers: { Authorization: bearer(8) } });
    assert.equal(other.status, 404);

    const file = await fetch(`${base}/${JOB_ID}/download?format=pdf`, { headers: { Authorization: bearer(7) } });
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-type'), /pdf/);
    assert.equal(await file.text(), '%PDF');
    const stolen = await fetch(`${base}/${JOB_ID}/download`, { headers: { Authorization: bearer(8) } });
    assert.equal(stolen.status, 404);
  } finally {
    server.close();
  }
});
