import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyVisitReport, withCompanyTeam } from '../../shared/visitReportTeam.js';

const jinguiPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../shared/fixtures/guangxi-jingui-original.md',
);
const jinguiBody = readFileSync(jinguiPath, 'utf8');

const users = [
  { id: 5, name: 'Rongbin Chen', team: 'WRC' },
  { id: 2, name: 'Greg Lewis', team: 'HRC' },
  { id: 11, name: 'Stefan Elze', team: 'WRC' },
  { id: 7, name: 'Boldoo Bao', team: 'WRC' },
  { id: 4, name: 'Pat Other', team: 'OTHER' },
];

function report(body, extra = {}) {
  return {
    id: extra.id ?? 70,
    authorId: extra.authorId ?? 5,
    author: { id: extra.authorId ?? 5, name: 'Rongbin Chen' },
    content: {
      ...(extra.meta ? { meta: extra.meta } : {}),
      originalBody: body,
    },
  };
}

const waldrichLetterhead = [
  'WALDRICH SIEGEN',
  '',
  '| To | M. Thoma | From | Boldoo Bao |',
  '| --- | --- | --- | --- |',
  '| Company | Example Mill | Date | 26.11.2026 |',
  '| Participants Customer | Function | Participants WaldrichSiegen |',
  '| Mr. A | Chief | Boldoo Bao |',
].join('\n');

const waldrichParticipantsOnly = [
  '**Please select type of report**',
  '',
  '| To | M. Thoma | From | Boldoo Bao |',
  '| --- | --- | --- | --- |',
  '| Company | Example Mill | Date | 26.11.2026 |',
  '| Participants Customer | Function | Participants WaldrichSiegen |',
  '| Mr. A | Chief | B. Bao |',
].join('\n');

test('the Guangxi Jingui stored original is HRC from our-side participants, not the WRC saver', () => {
  const row = report(jinguiBody, { id: 70, authorId: 5 });
  const before = row.content.originalBody;
  const classified = classifyVisitReport(row, users);
  assert.equal(row.content.originalBody, before);
  assert.equal(row.authorId, 5);
  assert.equal(classified.team, 'HRC');
  assert.equal(classified.source, 'participants');
  // Ralf Klews is the written From and has no account. Not Rongbin, not Greg.
  assert.equal(classified.personId, null);
  assert.doesNotMatch(jinguiBody.slice(0, jinguiBody.indexOf('+--')), /herkules/i);
  assert.doesNotMatch(jinguiBody, /Herkules_Logo/);
  const shown = withCompanyTeam(row, users);
  assert.equal(shown.reportTeam, 'HRC');
  assert.equal(shown.reportPersonId, null);
  assert.equal(shown.authorId, 5);
  assert.equal(shown.content, row.content);
  assert.equal(shown.content.originalBody, jinguiBody);
  assert.equal(Object.hasOwn(shown, 'canEdit'), false);
  assert.equal(Object.hasOwn(row, 'reportTeam'), false);
});

test('a Herkules column is HRC even when no listed name is a user', () => {
  const classified = classifyVisitReport(report(jinguiBody, { authorId: 5 }), [
    { id: 5, name: 'Rongbin Chen', team: 'WRC' },
  ]);
  assert.equal(classified.team, 'HRC');
  assert.equal(classified.source, 'participants');
  assert.equal(classified.personId, null);
});

test('a Waldrich Siegen letterhead is WRC and follows the From user when the document agrees', () => {
  const row = report(waldrichLetterhead, {
    authorId: 5,
    meta: { author: 'Boldoo Bao' },
  });
  const classified = classifyVisitReport(row, users);
  assert.equal(classified.team, 'WRC');
  assert.equal(classified.source, 'letterhead');
  assert.equal(classified.personId, 7);
  assert.notEqual(classified.personId, 5);
});

test('an image alt for the Waldrich logo is WRC when the column does not name a company', () => {
  const body = [
    '![WALDRICHSIEGEN](media/logo.png)',
    '',
    '| To | M. Thoma | From | Boldoo Bao |',
    '| --- | --- | --- | --- |',
    '| Company | Example Mill | Date | 26.11.2026 |',
  ].join('\n');
  const classified = classifyVisitReport(report(body, { authorId: 5, meta: { author: 'Boldoo Bao' } }), users);
  assert.equal(classified.team, 'WRC');
  assert.equal(classified.source, 'letterhead');
  assert.equal(classified.personId, 7);
});

test('a stored Herkules logo alt is HRC when participants do not name a company', () => {
  const body = [
    '![Herkules_Logo_RGB_2012_RZ-55](media/image1.jpeg)',
    '',
    '**Visit Report**',
    '',
    '| To | M. Thoma |  | From | Ralf Klews |',
    '| --- | --- | --- | --- | --- |',
    '| Company | Example Mill |  | Date | 2026.11.04 |',
  ].join('\n');
  const classified = classifyVisitReport(report(body, { authorId: 5 }), users);
  assert.equal(classified.team, 'HRC');
  assert.equal(classified.source, 'letterhead');
  assert.equal(classified.personId, null);
});

test('WRC our-side participants classify as WRC when the logo text was not stored', () => {
  const classified = classifyVisitReport(
    report(waldrichParticipantsOnly, { authorId: 2, meta: { author: 'Boldoo Bao' } }),
    users,
  );
  assert.equal(classified.team, 'WRC');
  assert.equal(classified.source, 'participants');
  assert.equal(classified.personId, 7);
});

test('our-side names classify the team when the column label does not', () => {
  const body = [
    '| To | M. Thoma |  | From | Ralf Klews |',
    '| --- | --- | --- | --- | --- |',
    '| Company | Example Mill |  | Date | 2026.11.04 |',
    '| Participants |',
    '| --- |',
    '| G. Lewis |',
  ].join('\n');
  const classified = classifyVisitReport(report(body, { authorId: 5 }), users);
  assert.equal(classified.team, 'HRC');
  assert.equal(classified.source, 'participants');
  assert.equal(classified.personId, null);
});

test('a From user on the document team is the person chip even when someone else saved the row', () => {
  const body = [
    'HERKULES',
    '',
    '| To | M. Thoma |  | From | Greg Lewis |',
    '| --- | --- | --- | --- | --- |',
    '| Company | Example Mill |  | Date | 2026.11.04 |',
  ].join('\n');
  const classified = classifyVisitReport(report(body, { authorId: 5 }), users);
  assert.equal(classified.team, 'HRC');
  assert.equal(classified.source, 'letterhead');
  assert.equal(classified.personId, 2);
});

test('the document wins when the written From user is on the other team', () => {
  const classified = classifyVisitReport(
    report(jinguiBody, { authorId: 7, meta: { author: 'Boldoo Bao' } }),
    users,
  );
  assert.equal(classified.team, 'HRC');
  assert.equal(classified.source, 'participants');
  assert.equal(classified.personId, null);
});

test('letterhead wins when our-side participants name the other company', () => {
  const body = [
    'HERKULES',
    '',
    '| To | M. Thoma | From | Boldoo Bao |',
    '| --- | --- | --- | --- |',
    '| Participants Customer | Participants WaldrichSiegen |',
    '| --- | --- |',
    '| Mr. A | Boldoo Bao |',
  ].join('\n');
  const classified = classifyVisitReport(report(body, { authorId: 7, meta: { author: 'Boldoo Bao' } }), users);
  assert.equal(classified.team, 'HRC');
  assert.equal(classified.source, 'letterhead');
  assert.equal(classified.personId, null);
});

test('a supplier sentence is not a letterhead, so the saver team remains', () => {
  const body = 'Inquiry sent to Herkules, Waldrich, SBA and 2 other overseas suppliers.';
  const wrc = classifyVisitReport(report(body, { authorId: 5 }), users);
  assert.equal(wrc.team, 'WRC');
  assert.equal(wrc.source, 'author');
  assert.equal(wrc.personId, 5);
  const other = classifyVisitReport(report(body, { authorId: 4 }), users);
  assert.equal(other.team, null);
  assert.equal(other.personId, 4);
});

test('mixed our-side users are not a team, and Waldrich Coburg is not WRC', () => {
  const mixed = [
    '| Participants |',
    '| --- |',
    '| G. Lewis |',
    '| Stefan Elze |',
  ].join('\n');
  const mixedTeam = classifyVisitReport(report(mixed, { authorId: 5 }), users);
  assert.equal(mixedTeam.team, 'WRC');
  assert.equal(mixedTeam.source, 'author');

  const coburg = [
    'Waldrich Coburg',
    '',
    '| To | A. Example | From | Boldoo Bao |',
    '| --- | --- | --- | --- |',
    '| Company | Coburg Plant | Date | 2026.11.04 |',
  ].join('\n');
  const coburgTeam = classifyVisitReport(report(coburg, { authorId: 7, meta: { author: 'Boldoo Bao' } }), users);
  assert.equal(coburgTeam.team, 'WRC');
  assert.equal(coburgTeam.source, 'author');
  assert.equal(coburgTeam.personId, 7);
});

test('a manual report with no From stays on the saving account', () => {
  const manual = classifyVisitReport({ id: 3, authorId: 2, content: { originalBody: 'Shop notes.' } }, users);
  assert.equal(manual.team, 'HRC');
  assert.equal(manual.personId, 2);
  assert.equal(manual.source, 'author');
  const blank = classifyVisitReport({ id: 8, authorId: 4, author: { id: 4, name: 'Pat Other' } }, users);
  assert.equal(blank.team, null);
  assert.equal(blank.personId, 4);
});

test('text recovered from the header can name the letterhead company', () => {
  const body = [
    '**Visit Report**',
    '',
    '| To | M. Thoma | From | Ralf Klews |',
    '| --- | --- | --- | --- |',
    '| Company | Example Mill | Date | 2026.11.04 |',
    '',
    'Text recovered from the header',
    '',
    'Maschinenfabrik Herkules GmbH',
  ].join('\n');
  const classified = classifyVisitReport(report(body, { authorId: 5 }), users);
  assert.equal(classified.team, 'HRC');
  assert.equal(classified.source, 'letterhead');
});
