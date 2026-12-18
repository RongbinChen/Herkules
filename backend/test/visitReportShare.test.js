import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { authenticateToken } from '../src/middleware/auth.js';
import {
  handleDisableShare,
  handleEnableShare,
  handlePublicVisitReport,
  handlePublicVisitReportPhoto,
  isShareToken,
  newShareToken,
  toPublicVisitReport,
  visitReportShareCard,
} from '../src/services/visitReportShare.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'visit-report-share-test-secret';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(here, '..');
const repoRoot = path.resolve(backendRoot, '..');

const SHA = 'ab'.repeat(32);

function finalReport() {
  return {
    id: 1,
    title: '**Hainan** visit',
    visitDate: new Date('2026-10-26T00:00:00.000Z'),
    status: 'FINAL',
    summary: 'The grinder is performing well.',
    rawNotes: 'SECRET scratch pad',
    shareToken: null,
    aiModel: 'deepseek-secret',
    authorId: 7,
    customerId: 9,
    threadKey: 'thread-secret',
    customer: { id: 9, name: 'APP Jinhai Hainan' },
    author: { id: 7, name: 'Account User' },
    content: {
      bodySource: 'original',
      originalBody: 'Roundness still reaches 5 microns.',
      meta: { author: 'Boldoo Bao', location: 'Danzhou' },
      summaryModel: 'deepseek-chat',
      targetsModel: 'deepseek-reasoner',
      targets: [{ title: 'Address the drive', date: '2026-11-01', note: null }],
      extractionWarnings: [{ code: 'text-box' }],
    },
    attachments: [
      {
        name: 'roll.jpg',
        kind: 'image',
        storedName: 'roll.jpg',
        caption: 'Steel roll',
        sha256: SHA,
        width: 800,
        height: 600,
      },
      {
        name: 'original.docx',
        kind: 'document',
        storedName: 'original.docx',
      },
    ],
  };
}

test('a share token is 40 hex chars and anything else is refused', () => {
  assert.equal(isShareToken(newShareToken()), true);
  assert.equal(isShareToken(''), false);
  assert.equal(isShareToken('short'), false);
  assert.equal(isShareToken(`${'a'.repeat(40)}'`), false);
  assert.equal(isShareToken('g'.repeat(40)), false);
});

test('an unshared report has no public payload', () => {
  const report = finalReport();
  assert.equal(toPublicVisitReport(report), null);
  assert.equal(toPublicVisitReport(null), null);
  report.shareToken = 'not-a-token';
  assert.equal(toPublicVisitReport(report), null);
});

test('a shared report keeps the reader-facing fields and drops the private ones', () => {
  const report = finalReport();
  report.shareToken = 'a'.repeat(40);
  const payload = toPublicVisitReport(report);
  assert.equal(payload.title, '**Hainan** visit');
  assert.equal(payload.status, 'FINAL');
  assert.equal(payload.summary, 'The grinder is performing well.');
  assert.equal(payload.content.originalBody, 'Roundness still reaches 5 microns.');
  assert.equal(payload.content.meta.location, 'Danzhou');
  assert.equal(payload.content.targets[0].title, 'Address the drive');
  assert.equal(payload.customer.name, 'APP Jinhai Hainan');
  assert.equal(payload.author.name, 'Boldoo Bao');
  assert.equal(payload.attachments.length, 1);
  assert.equal(payload.attachments[0].storedName, 'roll.jpg');
  assert.equal(payload.attachments[0].caption, 'Steel roll');
  assert.equal(payload.attachments[0].width, 800);
  assert.equal('sha256' in payload.attachments[0], false);
  assert.equal('id' in payload.customer, false);
  assert.equal('id' in payload.author, false);

  const blob = JSON.stringify(payload);
  for (const secret of ['SECRET', 'original.docx', 'thread-secret', 'deepseek', 'summaryModel', 'shareToken', 'authorId', 'rawNotes']) {
    assert.equal(blob.includes(secret), false, secret);
  }
});

test('draft status is part of the public payload', () => {
  const report = finalReport();
  report.status = 'DRAFT';
  report.shareToken = 'b'.repeat(40);
  assert.equal(toPublicVisitReport(report).status, 'DRAFT');
});

test('the link card uses the visible title, not the emphasis marks', () => {
  const report = finalReport();
  const card = visitReportShareCard(report);
  assert.equal(card.title, 'Visit report: Hainan visit');
  assert.match(card.description, /2026-10-26/);
  assert.match(card.description, /APP Jinhai Hainan/);
  assert.match(card.description, /performing well/);
  assert.equal(visitReportShareCard({ title: '' }).description, 'Shared visit report');
});

test('public routes ignore auth; the report id and share management do not', async () => {
  const reports = new Map([
    [1, finalReport()],
    [2, {
      ...finalReport(),
      id: 2,
      title: 'Unshared draft',
      status: 'DRAFT',
      summary: 'PRIVATE unshared body',
      shareToken: null,
      attachments: [{ name: 'other.jpg', kind: 'image', storedName: 'other.jpg', caption: 'Other' }],
    }],
  ]);
  const files = new Map([
    ['roll.jpg', { buffer: Buffer.from('jpeg-bytes'), mime: 'image/jpeg' }],
    ['original.docx', { buffer: Buffer.from('docx-bytes'), mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }],
    ['other.jpg', { buffer: Buffer.from('other-bytes'), mime: 'image/jpeg' }],
  ]);
  const issued = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
  let issuedCount = 0;

  const deps = {
    findByToken: async (token) => {
      for (const report of reports.values()) {
        if (report.shareToken === token) return report;
      }
      return null;
    },
    findById: async (id) => reports.get(id) || null,
    setShareToken: async (id, shareToken) => {
      const report = reports.get(id);
      if (!report) return null;
      report.shareToken = shareToken;
      return report;
    },
    readImage: async (storedName) => files.get(storedName) || null,
    newToken: () => issued[issuedCount++],
  };

  const app = express();
  app.use(express.json());
  const router = express.Router();
  // Same order as backend/src/routes/visitReports.js.
  router.get('/share/:token/photos/:storedName', (req, res) => handlePublicVisitReportPhoto(req, res, deps));
  router.get('/share/:token', (req, res) => handlePublicVisitReport(req, res, deps));
  router.use(authenticateToken);
  router.get('/:id', async (req, res) => {
    const report = await deps.findById(Number(req.params.id));
    if (!report) return res.status(404).json({ error: 'Not found' });
    return res.json({ id: report.id, title: report.title, status: report.status, shareToken: report.shareToken });
  });
  router.post('/:id/share', (req, res) => handleEnableShare(req, res, deps));
  router.delete('/:id/share', (req, res) => handleDisableShare(req, res, deps));
  app.use('/api/visit-reports', router);

  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const auth = jwt.sign({ userId: 4, isAdmin: false }, process.env.JWT_SECRET);

  async function call(method, urlPath, { token, raw = false } = {}) {
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (raw) {
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, buf, type: res.headers.get('content-type'), cache: res.headers.get('cache-control') };
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
    return { status: res.status, json, cache: res.headers.get('cache-control') };
  }

  try {
    const hiddenId = await call('GET', '/api/visit-reports/1');
    assert.equal(hiddenId.status, 401);

    const badToken = await call('GET', `/api/visit-reports/share/${'d'.repeat(40)}`);
    assert.equal(badToken.status, 404);

    const malformed = await call('GET', '/api/visit-reports/share/not-a-token');
    assert.equal(malformed.status, 404);

    const noAuthCreate = await call('POST', '/api/visit-reports/1/share');
    assert.equal(noAuthCreate.status, 401);
    assert.equal(reports.get(1).shareToken, null);

    const junkAuth = await call('GET', '/api/visit-reports/1', { token: 'nope' });
    assert.equal(junkAuth.status, 403);

    const created = await call('POST', '/api/visit-reports/1/share', { token: auth });
    assert.equal(created.status, 201);
    assert.equal(created.json.shared, true);
    assert.equal(created.json.shareToken, 'a'.repeat(40));

    const again = await call('POST', '/api/visit-reports/1/share', { token: auth });
    assert.equal(again.status, 200);
    assert.equal(again.json.shareToken, 'a'.repeat(40));
    assert.equal(issuedCount, 1);

    const shared = await call('GET', `/api/visit-reports/share/${'a'.repeat(40)}`, { token: 'nope' });
    assert.equal(shared.status, 200);
    assert.equal(shared.cache, 'private, no-store');
    assert.equal(shared.json.summary, 'The grinder is performing well.');
    assert.equal(shared.json.status, 'FINAL');
    assert.equal(shared.json.author.name, 'Boldoo Bao');
    assert.equal(JSON.stringify(shared.json).includes('PRIVATE unshared body'), false);
    assert.equal(JSON.stringify(shared.json).includes('original.docx'), false);
    assert.equal('shareToken' in shared.json, false);

    const photo = await call('GET', `/api/visit-reports/share/${'a'.repeat(40)}/photos/roll.jpg`, { raw: true });
    assert.equal(photo.status, 200);
    assert.equal(photo.type, 'image/jpeg');
    assert.equal(photo.cache, 'private, no-store');
    assert.equal(photo.buf.toString(), 'jpeg-bytes');

    const docx = await call('GET', `/api/visit-reports/share/${'a'.repeat(40)}/photos/original.docx`);
    assert.equal(docx.status, 404);

    const other = await call('GET', `/api/visit-reports/share/${'a'.repeat(40)}/photos/other.jpg`);
    assert.equal(other.status, 404);

    const stillPrivate = await call('GET', '/api/visit-reports/1');
    assert.equal(stillPrivate.status, 401);

    const loggedIn = await call('GET', '/api/visit-reports/1', { token: auth });
    assert.equal(loggedIn.status, 200);
    assert.equal(loggedIn.json.shareToken, 'a'.repeat(40));

    const unsharedRead = await call('GET', '/api/visit-reports/2', { token: auth });
    assert.equal(unsharedRead.status, 200);
    assert.equal(unsharedRead.json.title, 'Unshared draft');
    assert.equal(unsharedRead.json.shareToken, null);
    assert.equal((await call('GET', '/api/visit-reports/2')).status, 401);

    const missingId = await call('POST', '/api/visit-reports/nope/share', { token: auth });
    assert.equal(missingId.status, 404);

    const revoked = await call('DELETE', '/api/visit-reports/1/share', { token: auth });
    assert.equal(revoked.status, 200);
    assert.deepEqual(revoked.json, { shareToken: null, shared: false });

    const after = await call('GET', `/api/visit-reports/share/${'a'.repeat(40)}`);
    assert.equal(after.status, 404);
    const photoAfter = await call('GET', `/api/visit-reports/share/${'a'.repeat(40)}/photos/roll.jpg`);
    assert.equal(photoAfter.status, 404);

    const recreated = await call('POST', '/api/visit-reports/1/share', { token: auth });
    assert.equal(recreated.status, 201);
    assert.equal(recreated.json.shareToken, 'b'.repeat(40));
    assert.equal((await call('GET', `/api/visit-reports/share/${'a'.repeat(40)}`)).status, 404);
    const fresh = await call('GET', `/api/visit-reports/share/${'b'.repeat(40)}`);
    assert.equal(fresh.status, 200);
    assert.equal(fresh.json.status, 'FINAL');

    const idempotentOff = await call('DELETE', '/api/visit-reports/2/share', { token: auth });
    assert.equal(idempotentOff.status, 200);
    assert.equal(idempotentOff.json.shared, false);
    assert.equal(reports.get(2).shareToken, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the visit-report router keeps public share in front of auth', () => {
  const src = readFileSync(path.join(backendRoot, 'src/routes/visitReports.js'), 'utf8');
  const authAt = src.indexOf('router.use(authenticateToken)');
  const shareGet = src.indexOf("router.get('/share/:token'");
  const sharePhoto = src.indexOf("router.get('/share/:token/photos/:storedName'");
  const byId = src.indexOf("router.get('/:id'");
  const privatePhoto = src.indexOf("router.get('/:id/photos/:storedName'");
  const exporter = src.indexOf("router.get('/:id/export'");
  const enable = src.indexOf("router.post('/:id/share'");
  const disable = src.indexOf("router.delete('/:id/share'");
  assert.ok(authAt > 0);
  assert.ok(sharePhoto > 0 && sharePhoto < authAt);
  assert.ok(shareGet > sharePhoto && shareGet < authAt);
  assert.ok(byId > authAt);
  assert.ok(privatePhoto > authAt);
  assert.ok(exporter > authAt);
  assert.ok(enable > authAt);
  assert.ok(disable > authAt);
});

test('WeChat shell routing includes the visit-report share path', () => {
  const meta = readFileSync(path.join(backendRoot, 'src/routes/shareMeta.js'), 'utf8');
  const nginx = readFileSync(path.join(repoRoot, 'proxy/nginx-host.conf'), 'utf8');
  assert.match(meta, /router\.get\('\/visit-reports\/share\/:token'/);
  assert.match(meta, /noindex/);
  assert.match(nginx, /location ~ \^\/\(bidopen\|trip\|visit-reports\)\/share\//);
});
