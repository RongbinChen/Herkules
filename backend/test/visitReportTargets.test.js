import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractVisitTargets } from '../src/services/visitReport.js';
import {
  parseSourceDate,
  preservedDraft,
  reminderTargets,
  sourceMeta,
  targetsFromOriginalBody,
} from '../src/services/visitReportSource.js';

const ACTION = 'Revise the tech. annex acc. to the new requirement';
const MILESTONE_NOV = 'November 2028 first machine must be in production';
const MILESTONE_MID = 'by Mid 2028 the machine has to be operational';

const REPORTED = [
  'Tech. discussion on the latest requirements.',
  '',
  '| To do: | Responsible | Date |',
  '| --- | --- | --- |',
  `| ${ACTION} | RK & GL | 2026.11.27 |`,
  '',
  'Mill Status / Plant Status',
  '',
  'Details as per a.m. Item 1.',
  '',
  `${MILESTONE_NOV}.`,
  '',
  `${MILESTONE_MID}.`,
].join('\n');

function titles(targets) {
  return targets.map((target) => target.title);
}

function simpleRow(rule, cells) {
  const starts = [...rule.matchAll(/-{3,}/g)].map((match) => match.index);
  const chars = Array.from({ length: rule.length }, () => ' ');
  cells.forEach((cell, index) => {
    const start = starts[index];
    for (let i = 0; i < cell.length && start + i < chars.length; i += 1) chars[start + i] = cell[i];
  });
  return chars.join('');
}

test('the reported To do table yields only the our-side item', async () => {
  const before = REPORTED;
  const targets = targetsFromOriginalBody(REPORTED);
  assert.equal(REPORTED, before);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].title, ACTION);
  assert.equal(targets[0].date, '2026-11-27');
  assert.match(targets[0].note, /RK & GL/);
  assert.match(targets[0].note, /2026\.11\.27/);
  assert.deepEqual(titles(targets), [ACTION]);
  const reminders = reminderTargets({ targets });
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].date, '2026-11-27');
});

test('extractVisitTargets reads the same to-do list without calling a model', async () => {
  const targets = await extractVisitTargets(REPORTED);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].title, ACTION);
  assert.equal(targets[0].date, '2026-11-27');
  const src = readFileSync(fileURLToPath(new URL('../src/services/visitReport.js', import.meta.url)), 'utf8');
  const fn = src.slice(src.indexOf('export async function extractVisitTargets'), src.indexOf('export function targetsFromReply'));
  assert.match(fn, /targetsFromOriginalBody/);
  assert.doesNotMatch(fn, /callDeepSeek/);
  const structured = src.slice(src.indexOf('const targets = targetsFromOriginalBody(rawNotes)'));
  assert.match(structured, /targetsFromOriginalBody\(rawNotes\)/);
});

test('customer milestone sentences and a milestone table do not become reminders', () => {
  const prose = [
    'Mill Status / Plant Status',
    '',
    'Details as per a.m. Item 1.',
    '',
    `${MILESTONE_NOV}.`,
    '',
    `${MILESTONE_MID}.`,
    '',
    'The first machine must be in production in November 2028.',
    '',
    'Submit the updated proposal by August 30th, 2026.',
    '',
    '| Milestone | Date |',
    '| --- | --- |',
    '| First machine in production | November 2028 |',
    '| Machine operational | Mid 2028 |',
    '',
    '| Delivery | Due |',
    '| --- | --- |',
    '| First machine | November 2028 |',
    '',
    '- November 2028 first machine must be in production',
    '- by Mid 2028 the machine has to be operational',
  ].join('\n');
  assert.deepEqual(targetsFromOriginalBody(prose), []);
  assert.deepEqual(reminderTargets({ targets: targetsFromOriginalBody(prose) }), []);
  assert.deepEqual(targetsFromOriginalBody(''), []);
});

test('a next-steps heading followed only by prose does not invent reminders', () => {
  const body = [
    'Next steps',
    '',
    `${MILESTONE_NOV}.`,
    '',
    `${MILESTONE_MID}.`,
    '',
    'Submit the updated proposal by August 30th, 2026.',
  ].join('\n');
  assert.deepEqual(targetsFromOriginalBody(body), []);
});

test('a Word-template dash table keeps the action, the initials, and the dotted date', () => {
  const rule = '  ---------------------------------------------------- --------------------------- --------------------';
  const body = [
    rule,
    '  [To do:]{.underline}                                 [Responsible]{.underline}   [Date]{.underline}',
    '',
    simpleRow(rule, [ACTION, 'RK & GL', '2026.11.27']),
    rule,
    '',
    `${MILESTONE_NOV}.`,
    `${MILESTONE_MID}.`,
  ].join('\n');
  const targets = targetsFromOriginalBody(body);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].title, ACTION);
  assert.equal(targets[0].date, '2026-11-27');
  assert.match(targets[0].note, /RK & GL/);
});

test('a grid to-do table is read the same way', () => {
  const rows = [
    ['To do:', 'Responsible', 'Date'],
    [ACTION, 'R.K./G.L.', '2026.11.27'],
  ];
  const widths = rows[0].map((_, col) => Math.max(...rows.map((row) => row[col].length)) + 2);
  const border = `+${widths.map((width) => '-'.repeat(width)).join('+')}+`;
  const line = (row) => `|${row.map((cell, col) => {
    const pad = widths[col] - cell.length - 1;
    return ` ${cell}${' '.repeat(Math.max(pad, 0))}`;
  }).join('|')}|`;
  const body = [border, line(rows[0]), border, line(rows[1]), border, '', MILESTONE_MID].join('\n');
  const targets = targetsFromOriginalBody(body);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].title, ACTION);
  assert.equal(targets[0].date, '2026-11-27');
  assert.match(targets[0].note, /R\.K\.\/G\.L\./);
});

test('other to-do wordings still extract, including lists and a second table row', () => {
  const actionItems = [
    'Action items',
    '',
    '- Send the revised layout by 14 November 2026',
    '- Call the customer next week',
    '',
    MILESTONE_NOV,
  ].join('\n');
  const fromItems = targetsFromOriginalBody(actionItems);
  assert.equal(fromItems.length, 2);
  assert.equal(fromItems[0].date, '2026-11-14');
  assert.match(fromItems[0].title, /Send the revised layout by 14 November 2026/);
  assert.equal(fromItems[1].date, null);
  assert.match(fromItems[1].title, /Call the customer next week/);
  assert.equal(reminderTargets({ targets: fromItems }).length, 1);

  const openPoints = [
    'Open points',
    '',
    '1. Confirm the spare-parts list by Nov. 14th, 2026',
  ].join('\n');
  const fromPoints = targetsFromOriginalBody(openPoints);
  assert.equal(fromPoints.length, 1);
  assert.equal(fromPoints[0].date, '2026-11-14');

  const followUp = [
    '| Follow-up | Who | Deadline |',
    '| --- | --- | --- |',
    '| Issue the updated annex | GL | Nov. 27, 2026 |',
    `| ${MILESTONE_MID} | Customer | Mid 2028 |`,
  ].join('\n');
  // The second row is inside the follow-up table, so it is our listed item,
  // but "Mid 2028" is not a calendar day and must not become a reminder.
  const fromFollow = targetsFromOriginalBody(followUp);
  assert.equal(fromFollow.length, 2);
  assert.equal(fromFollow[0].title, 'Issue the updated annex');
  assert.equal(fromFollow[0].date, '2026-11-27');
  assert.match(fromFollow[0].note, /GL/);
  assert.equal(fromFollow[1].date, null);
  assert.equal(reminderTargets({ targets: fromFollow }).map((target) => target.date).join(','), '2026-11-27');

  const tasks = [
    '| Task | Owner | Due |',
    '| --- | --- | --- |',
    '| Prepare the FAT protocol | F. Example/WAV | 2026/11/27 |',
    '| Send the drawing |  | 2026-12-01 |',
  ].join('\n');
  const fromTasks = targetsFromOriginalBody(tasks);
  assert.equal(fromTasks.length, 2);
  assert.equal(fromTasks[0].date, '2026-11-27');
  assert.match(fromTasks[0].note, /F\. Example\/WAV/);
  assert.equal(fromTasks[1].title, 'Send the drawing');
  assert.equal(fromTasks[1].date, '2026-12-01');

  const chinese = [
    '| 待办 | 负责人 | 日期 |',
    '| --- | --- | --- |',
    '| 提交修改后的技术附件 | RK | 2026年11月27日 |',
  ].join('\n');
  const fromChinese = targetsFromOriginalBody(chinese);
  assert.equal(fromChinese.length, 1);
  assert.equal(fromChinese[0].title, '提交修改后的技术附件');
  assert.equal(fromChinese[0].date, '2026-11-27');
  assert.match(fromChinese[0].note, /RK/);

  const next = [
    'Things to do',
    '',
    `- ${ACTION} — RK & GL — 2026.11.27`,
  ].join('\n');
  const fromNext = targetsFromOriginalBody(next);
  assert.equal(fromNext.length, 1);
  assert.equal(fromNext[0].date, '2026-11-27');
  assert.match(fromNext[0].title, /RK & GL/);
});

test('an item-and-date table is not a to-do list unless a heading says so', () => {
  const loose = [
    '| Item | Date |',
    '| --- | --- |',
    '| First machine in production | November 2028 |',
    `| ${ACTION} | 2026.11.27 |`,
  ].join('\n');
  assert.deepEqual(targetsFromOriginalBody(loose), []);
  const headed = [
    'Our actions',
    '',
    '| Item | Owner | When |',
    '| --- | --- | --- |',
    `| ${ACTION} | RK & GL | 2026.11.27 |`,
    '| Wait for the customer | Plant | Mid 2028 |',
  ].join('\n');
  const targets = targetsFromOriginalBody(headed);
  assert.equal(targets.length, 2);
  assert.equal(targets[0].date, '2026-11-27');
  assert.equal(targets[0].title, ACTION);
  assert.equal(targets[1].date, null);
});

test('year-first dotted dates parse, and older date forms still do', () => {
  assert.equal(parseSourceDate('2026.11.27'), '2026-11-27');
  assert.equal(parseSourceDate('2026.11.04'), '2026-11-04');
  assert.equal(parseSourceDate('2026.11.4'), '2026-11-04');
  assert.equal(parseSourceDate('2026.11.27.'), '2026-11-27');
  assert.equal(parseSourceDate('2026年11月27日'), '2026-11-27');
  assert.equal(parseSourceDate('Nov. 14th, 2026'), '2026-11-14');
  assert.equal(parseSourceDate('August. 19, 2022'), '2022-08-19');
  assert.equal(parseSourceDate('14 November 2026'), '2026-11-14');
  assert.equal(parseSourceDate('2026-11-27'), '2026-11-27');
  assert.equal(parseSourceDate('2026/11/27'), '2026-11-27');
  assert.equal(parseSourceDate('07/14/2026'), null);
  assert.equal(parseSourceDate('20261127'), null);
  assert.equal(parseSourceDate('2026.02.31'), null);
  assert.equal(parseSourceDate('November 2028'), null);
  assert.equal(parseSourceDate('Mid 2028'), null);
  assert.equal(sourceMeta('Date of Visit: 2026.11.04\nCompany: Example Plant').visitDate, '2026-11-04');
  const bare = [
    '+---------+------------+',
    '| Date    | 2026.11.04 |',
    '+---------+------------+',
    '| Company | Example    |',
    '+---------+------------+',
  ].join('\n');
  assert.equal(sourceMeta(bare).visitDate, null);
  assert.equal(sourceMeta(bare).customerName, 'Example');
});

test('saving the extracted targets does not rewrite the original body', () => {
  const targets = targetsFromOriginalBody(REPORTED);
  const draft = preservedDraft({
    originalBody: REPORTED,
    targets,
    targetsModel: 'todo-list',
  });
  assert.equal(draft.content.originalBody, REPORTED);
  assert.equal(draft.content.targetsModel, 'todo-list');
  assert.equal(draft.content.targets.length, 1);
  assert.match(draft.content.originalBody, /November 2028 first machine must be in production/);
  assert.match(draft.content.originalBody, /by Mid 2028 the machine has to be operational/);
});
