import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_LIBRARY_BYTES,
  conflictName,
  contentDispositionAttachment,
  copyDisplayName,
  fileTypeLabel,
  folderKeyFor,
  isAllowedLibraryFile,
  isSafeStoredName,
  parseNodeId,
  proposedLibraryName,
  sanitizeLibraryName,
  shareDownloadPath,
  SHARE_DAY_CHOICES,
  storedNameFor,
  wouldCycle,
} from '../../shared/fileLibrary.js';
import { expiryFromDays, newShareToken, shareLinkState } from '../src/services/fileLibrary.js';
import { DEFAULT_LIBRARY_DIR, assertLibraryDir } from '../scripts/dgx-file-library.mjs';

const DWG = 'JZ-S-P-00-001 总平面布置图 2026.09.26_t3.dwg';

test('CAD drawings are accepted and executables are not', () => {
  assert.equal(isAllowedLibraryFile(DWG), true);
  assert.equal(isAllowedLibraryFile('site.dxf'), true);
  assert.equal(isAllowedLibraryFile('notes.pdf'), true);
  assert.equal(isAllowedLibraryFile('tool.exe'), false);
  assert.equal(isAllowedLibraryFile('tool.dwg.exe'), false);
  assert.equal(isAllowedLibraryFile('page.html'), false);
  assert.equal(isAllowedLibraryFile('icon.svg'), false);
  assert.equal(isAllowedLibraryFile('no-extension'), false);
  assert.equal(isAllowedLibraryFile('.dwg'), false);
});

test('a path in the upload name is reduced to a basename, never a path', () => {
  assert.deepEqual(sanitizeLibraryName(`../../etc/${DWG}`), { ok: true, name: DWG });
  assert.deepEqual(sanitizeLibraryName('..\\windows\\system32\\evil.dwg'), { ok: true, name: 'evil.dwg' });
  assert.equal(sanitizeLibraryName('..').ok, false);
  assert.equal(sanitizeLibraryName('.').ok, false);
  assert.equal(sanitizeLibraryName('   ').ok, false);
  assert.equal(sanitizeLibraryName('plan\u0000.dwg').name, 'plan.dwg');
});

test('a rename keeps a missing extension and rejects slashes', () => {
  const file = { kind: 'FILE', name: '690d18eb9a3af6ff474de12347385033.mp4' };
  assert.deepEqual(proposedLibraryName(file, '现场视频'), { ok: true, name: '现场视频.mp4', code: null });
  assert.deepEqual(proposedLibraryName(file, '现场视频.mp4'), { ok: true, name: '现场视频.mp4', code: null });
  assert.deepEqual(proposedLibraryName(file, '现场视频.mov'), { ok: true, name: '现场视频.mov', code: null });
  assert.equal(proposedLibraryName(file, 'a/b.mp4').code, 'PATH');
  assert.equal(proposedLibraryName(file, 'a\\b.mp4').code, 'PATH');
  assert.equal(proposedLibraryName(file, '   ').code, 'EMPTY');
  assert.deepEqual(proposedLibraryName({ kind: 'FOLDER', name: '总图' }, '图纸'), { ok: true, name: '图纸', code: null });
  assert.equal(proposedLibraryName({ kind: 'FOLDER', name: '总图' }, '图纸/备份').code, 'PATH');
});

test('stored names are uuid plus extension and reject traversal', () => {
  const id = '3f1c0b2a-4d5e-4f60-8a71-9b0c1d2e3f40';
  const stored = storedNameFor(DWG, id);
  assert.equal(stored, `${id}.dwg`);
  assert.equal(isSafeStoredName(stored), true);
  assert.equal(storedNameFor('tool.exe', id), null);
  assert.equal(isSafeStoredName('../contract-files/secret.dwg'), false);
  assert.equal(isSafeStoredName(`${id}.dwg.partial`), false);
  assert.equal(isSafeStoredName(`${id}/evil.dwg`), false);
});

test('copy and conflict names keep the extension', () => {
  assert.equal(copyDisplayName(DWG), 'JZ-S-P-00-001 总平面布置图 2026.09.26_t3 (copy).dwg');
  assert.equal(copyDisplayName(copyDisplayName(DWG)), 'JZ-S-P-00-001 总平面布置图 2026.09.26_t3 (copy 2).dwg');
  assert.equal(conflictName('plan.dwg', 2), 'plan (2).dwg');
  assert.equal(folderKeyFor(null), 'root');
  assert.equal(folderKeyFor(12), '12');
});

test('moving a folder into its descendant is a cycle; root is not', () => {
  const parentOf = (id) => ({ 2: 1, 3: 2 }[id] ?? null);
  assert.equal(wouldCycle(1, null, parentOf), false);
  assert.equal(wouldCycle(1, 1, parentOf), true);
  assert.equal(wouldCycle(1, 3, parentOf), true);
  assert.equal(wouldCycle(1, 9, parentOf), false);
});

test('share links only last 7, 15, or 30 days', () => {
  assert.deepEqual(SHARE_DAY_CHOICES, [7, 15, 30]);
  const now = new Date('2026-12-11T00:00:00.000Z');
  assert.equal(expiryFromDays(7, now).toISOString(), '2026-12-18T00:00:00.000Z');
  assert.equal(expiryFromDays(15, now).toISOString(), '2026-12-26T00:00:00.000Z');
  assert.equal(expiryFromDays(30, now).toISOString(), '2027-01-10T00:00:00.000Z');
  assert.equal(expiryFromDays(0, now), null);
  assert.equal(expiryFromDays(365, now), null);
  const active = { expiresAt: '2026-12-18T00:00:00.000Z', revokedAt: null };
  assert.equal(shareLinkState(active, now), 'active');
  assert.equal(shareLinkState(active, new Date('2026-12-18T00:00:00.000Z')), 'expired');
  assert.equal(shareLinkState({ ...active, revokedAt: now.toISOString() }, now), 'revoked');
  assert.equal(shareLinkState({ expiresAt: null }, now), 'expired');
});

test('ids and share tokens are not guessable short strings', () => {
  assert.equal(parseNodeId('12'), 12);
  assert.equal(parseNodeId(''), null);
  assert.equal(parseNodeId('0'), undefined);
  assert.equal(parseNodeId('../1'), undefined);
  const token = newShareToken();
  assert.equal(token.length, 43);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.notEqual(newShareToken(), token);
  assert.equal(shareDownloadPath(token), `/api/library/shared/${token}`);
});

test('download header keeps a Chinese filename and forces attachment', () => {
  const header = contentDispositionAttachment(DWG);
  assert.match(header, /^attachment;/);
  assert.match(header, /filename\*=UTF-8''/);
  assert.match(header, /%E6%80%BB/);
  assert.doesNotMatch(header, /[\r\n]/);
  assert.equal(fileTypeLabel(DWG), 'DWG');
  assert.equal(MAX_LIBRARY_BYTES, 60 * 1024 * 1024);
});

test('checked-in nginx is 64m so a 60 MiB file plus multipart overhead fits', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  for (const rel of ['proxy/nginx.conf', 'proxy/nginx-host.conf']) {
    const text = readFileSync(path.join(root, rel), 'utf8');
    assert.match(text, /client_max_body_size\s+64m;/);
    assert.equal(text.includes('client_max_body_size 45m'), false);
  }
  // 64 MiB is the request ceiling. The app still stops at 60 MiB of file bytes.
  assert.ok(64 * 1024 * 1024 > MAX_LIBRARY_BYTES + 1024 * 1024);
});

test('the library directory is not the contract store', () => {
  assert.equal(DEFAULT_LIBRARY_DIR, '/home/henner/calendar/file-library');
  assert.equal(DEFAULT_LIBRARY_DIR.includes('contract-files'), false);
  assert.equal(DEFAULT_LIBRARY_DIR.startsWith('/home/ubuntu'), false);
  assert.throws(() => assertLibraryDir('/home/ubuntu/contract-files'), /contract-files/);
  assert.throws(() => assertLibraryDir('/home/henner/calendar/vps-backups/contract-files'), /contract-files/);
  assert.equal(assertLibraryDir('/tmp/herkules-library-test'), '/tmp/herkules-library-test');
});
