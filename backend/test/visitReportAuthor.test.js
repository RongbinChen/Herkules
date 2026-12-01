import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  authorNameFromContent,
  planReportCredit,
  resolveAuthorIdFromUsers,
  withWrittenAuthor,
} from '../src/services/visitReportAuthor.js';

const jinguiPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../shared/fixtures/guangxi-jingui-letterhead.md');

const users = [
  { id: 1, name: 'Ada North' },
  { id: 2, name: 'Ben South' },
];
const uploader = 99;

const fromBody = [
  'Telephone Call Report',
  '',
  '+----------+------------+---+------+------------+',
  '| To       | A. Example |   | From | Ada North  |',
  '+----------+------------+---+------+------------+',
  '| Company  | Northline  |   | Date | August 19, 2022 |',
  '+----------+------------+---+------+------------+',
  '',
  'The call covered the project briefing.',
].join('\n');

const faxNameBody = [
  '+----------+------------+---+------+------------+',
  '| To       | A. Example |   | Fax  | Pat Lee    |',
  '+----------+------------+---+------+------------+',
  '| Company  | Northline  |   | Date | August 19, 2022 |',
  '+----------+------------+---+------+------------+',
].join('\n');

const faxNumberBody = [
  '+----------+------------+---+------+------------+',
  '| To       | A. Example |   | Fax  | 555-0199   |',
  '+----------+------------+---+------+------------+',
  '| Company  | Northline  |   | Phone| 555-0100   |',
  '+----------+------------+---+------+------------+',
].join('\n');

test('a unique meta.author match credits that user', () => {
  assert.equal(resolveAuthorIdFromUsers({ meta: { author: 'Ada North' } }, users, uploader), 1);
  assert.equal(resolveAuthorIdFromUsers({ meta: { author: 'ada north' } }, users, uploader), 1);
  assert.equal(resolveAuthorIdFromUsers({ meta: { author: 'North' } }, users, uploader), 1);
});

test('no match, a short name, or an empty name keeps the uploader', () => {
  assert.equal(resolveAuthorIdFromUsers({ meta: { author: 'Zoe West' } }, users, uploader), uploader);
  assert.equal(resolveAuthorIdFromUsers({ meta: { author: 'Al' } }, users, uploader), uploader);
  assert.equal(resolveAuthorIdFromUsers({ meta: { author: '  ' } }, users, uploader), uploader);
  assert.equal(resolveAuthorIdFromUsers({}, users, uploader), uploader);
  assert.equal(resolveAuthorIdFromUsers(null, users, uploader), uploader);
});

test('an ambiguous name keeps the uploader', () => {
  const overlapping = [...users, { id: 3, name: 'Ada West' }];
  assert.equal(resolveAuthorIdFromUsers({ meta: { author: 'Ada' } }, overlapping, uploader), uploader);
  assert.equal(resolveAuthorIdFromUsers({ meta: { author: 'Ada North' } }, overlapping, uploader), 1);
});

test('a letterhead From is used when meta.author is empty', () => {
  assert.equal(authorNameFromContent({ originalBody: fromBody }), 'Ada North');
  assert.equal(resolveAuthorIdFromUsers({ originalBody: fromBody }, users, uploader), 1);
});

test('a value already in meta.author wins over the letterhead From', () => {
  const content = { meta: { author: 'Ben South' }, originalBody: fromBody };
  assert.equal(authorNameFromContent(content), 'Ben South');
  assert.equal(resolveAuthorIdFromUsers(content, users, uploader), 2);
  const unmatched = { meta: { author: 'Zoe West' }, originalBody: fromBody };
  assert.equal(resolveAuthorIdFromUsers(unmatched, users, uploader), uploader);
});

test('a name-like Fax slot can credit a unique user when From is missing', () => {
  const withPat = [...users, { id: 4, name: 'Pat Lee' }];
  assert.equal(authorNameFromContent({ originalBody: faxNameBody }), 'Pat Lee');
  assert.equal(resolveAuthorIdFromUsers({ originalBody: faxNameBody }, withPat, uploader), 4);
});

test('a fax number is not used as the author', () => {
  assert.equal(authorNameFromContent({ originalBody: faxNumberBody }), '');
  assert.equal(resolveAuthorIdFromUsers({ originalBody: faxNumberBody }, users, uploader), uploader);
});

const jinguiBody = readFileSync(jinguiPath, 'utf8');
const herkulesUsers = [
  { id: 99, name: 'Rongbin Chen', team: 'HRC' },
  { id: 8, name: 'G. Lewis', team: 'HRC' },
  { id: 11, name: 'Stefan Elze', team: 'WRC' },
];

test('From Ralf Klews stays the author name and the reminder goes to G. Lewis', () => {
  const content = { originalBody: jinguiBody };
  const before = content.originalBody;
  const plan = planReportCredit(content, herkulesUsers);
  assert.equal(content.originalBody, before);
  assert.equal(plan.authorName, 'Ralf Klews');
  assert.equal(plan.matchedUserId, null);
  assert.deepEqual(plan.reminderUserIds, [8]);
  assert.equal(plan.reminderSource, 'participants');
  assert.equal(resolveAuthorIdFromUsers(content, herkulesUsers, 99), 99);
  const shown = withWrittenAuthor({
    author: { id: 99, name: 'Rongbin Chen' },
    content,
  });
  assert.equal(shown.author.name, 'Ralf Klews');
  assert.equal(shown.author.id, 99);
  assert.equal(shown.content.originalBody, jinguiBody);
});

test('a From name that matches a user still gets the reminder, not the co-travelers', () => {
  const content = {
    meta: { author: 'Ada North' },
    originalBody: jinguiBody,
  };
  const plan = planReportCredit(content, [...users, ...herkulesUsers]);
  assert.equal(plan.authorName, 'Ada North');
  assert.equal(plan.matchedUserId, 1);
  assert.deepEqual(plan.reminderUserIds, [1]);
  assert.equal(plan.reminderSource, 'from');
});

test('an unknown From with no Herkules co-traveler is not replaced by the uploader', () => {
  const content = { meta: { author: 'Zoe West' }, originalBody: 'The shop was quiet.' };
  const plan = planReportCredit(content, herkulesUsers);
  assert.equal(plan.authorName, 'Zoe West');
  assert.equal(plan.matchedUserId, null);
  assert.deepEqual(plan.reminderUserIds, []);
  assert.equal(plan.reminderSource, 'none');
  assert.notEqual(plan.authorName, 'Rongbin Chen');
  const shown = withWrittenAuthor({ author: { id: 99, name: 'Rongbin Chen' }, content });
  assert.equal(shown.author.name, 'Zoe West');
});

test('a report with no From name keeps the saving account for reminders and the byline', () => {
  const plan = planReportCredit({ originalBody: 'Notes from the visit.' }, herkulesUsers);
  assert.equal(plan.authorName, '');
  assert.equal(plan.reminderUserIds, null);
  const shown = withWrittenAuthor({ author: { id: 99, name: 'Rongbin Chen' }, content: {} });
  assert.equal(shown.author.name, 'Rongbin Chen');
});

test('every Herkules-team co-traveler gets a reminder, in list order', () => {
  const content = {
    meta: { author: 'Ralf Klews' },
    originalBody: [
      '| Participants Customer | Function | Participants Herkules |',
      '| --- | --- | --- |',
      '| Mr. A | Chief | Pat Lee |',
      '| Mr. B | Lead | G. Lewis |',
    ].join('\n'),
  };
  const plan = planReportCredit(content, [
    ...herkulesUsers,
    { id: 4, name: 'Pat Lee', team: 'HRC' },
  ]);
  assert.deepEqual(plan.reminderUserIds, [4, 8]);
  assert.equal(plan.reminderSource, 'participants');
});

test('an initial on the Herkules list matches one Herkules-team user by last name', () => {
  const content = {
    meta: { author: 'Ralf Klews' },
    originalBody: [
      '| Participants Customer | Participants Herkules |',
      '| --- | --- |',
      '| Mr. A | G. Lewis |',
    ].join('\n'),
  };
  const plan = planReportCredit(content, [
    { id: 99, name: 'Rongbin Chen', team: 'HRC' },
    { id: 12, name: 'Graham Lewis', team: 'HRC' },
  ]);
  assert.deepEqual(plan.reminderUserIds, [12]);
});

test('two possible initial matches are not guessed', () => {
  const content = {
    meta: { author: 'Ralf Klews' },
    originalBody: [
      '| Participants Herkules |',
      '| --- |',
      '| G. Lewis |',
    ].join('\n'),
  };
  const plan = planReportCredit(content, [
    { id: 12, name: 'Graham Lewis', team: 'HRC' },
    { id: 13, name: 'George Lewis', team: 'HRC' },
  ]);
  assert.deepEqual(plan.reminderUserIds, []);
});

test('CC is used only when the Herkules participants list has no system user', () => {
  const onlyKlews = {
    meta: { author: 'Ralf Klews', cc: 'S. Elze, G. Lewis' },
    originalBody: [
      '| Participants Customer | Participants Herkules |',
      '| --- | --- |',
      '| Mr. A | R. Klews |',
    ].join('\n'),
  };
  const fromCc = planReportCredit(onlyKlews, herkulesUsers);
  assert.deepEqual(fromCc.reminderUserIds, [8]);
  assert.equal(fromCc.reminderSource, 'cc');

  const wrcOnTheList = {
    meta: { author: 'Ralf Klews', cc: 'G. Lewis' },
    originalBody: [
      '| Participants Herkules |',
      '| --- |',
      '| Stefan Elze |',
    ].join('\n'),
  };
  const blocked = planReportCredit(wrcOnTheList, herkulesUsers);
  assert.deepEqual(blocked.reminderUserIds, []);
  assert.equal(blocked.reminderSource, 'none');
});
