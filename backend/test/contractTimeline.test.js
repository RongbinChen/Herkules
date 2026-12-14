import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TIMELINE_KINDS, addDays, addMonths, annotateCorrections, assembleProposals,
  commercialClausesFromText, commercialReadingIncomplete, detectDeliveryStart,
  effectiveMilestoneZh, executionClausesFromText, hasConcreteTiming, isIsoDate,
  lcClausesFromText, parseDate, parseTimelineAnswer, parseTiming, planAnchorShift,
  planMilestoneApply, planSigningDateFill, projectTimeline, proposalsFromContractText,
  readEffectiveBasis, redactMoney,
  redactProposalNotes, resolveTimeline, timelineFromSummary, timelineKindsFor, timelinePrompt,
} from '../src/services/contractTimelineFormat.js';
import { orderIdsMatch, selectOpenOrders } from '../src/services/openOrders.js';

const fields = (obj) => Object.entries(obj).map(([key, value]) => ({ key, value }));

function byKind(proposals) {
  return Object.fromEntries(proposals.map((p) => [p.kind, p]));
}

test('calendar arithmetic clamps month ends and steps across years', () => {
  assert.equal(addMonths('2025-01-31', 1), '2025-02-28');
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonths('2026-01-15', -1), '2025-12-15');
  assert.equal(addMonths('2026-03-15', 12), '2027-03-15');
  assert.equal(addDays('2026-01-15', 10), '2026-01-25');
  assert.equal(addDays('2026-01-15', 30), '2026-02-14');
  assert.equal(addDays('2027-01-25', 60), '2027-03-26');
});

test('dates are read in the forms a contract summary actually uses', () => {
  assert.equal(parseDate('2026-03-15').date, '2026-03-15');
  assert.equal(parseDate('15 March 2026').date, '2026-03-15');
  assert.equal(parseDate('15th of March 2026').date, '2026-03-15');
  assert.equal(parseDate('March 15, 2026').date, '2026-03-15');
  assert.equal(parseDate('2026年3月15日').date, '2026-03-15');
  assert.equal(parseDate('15.03.2026').date, '2026-03-15');
  assert.equal(parseDate('03/15/2026').date, '2026-03-15');
  assert.equal(parseDate('March 2027').date, '2027-03-31');
  assert.equal(parseDate('March 2027').monthOnly, true);
  assert.equal(parseDate('31.02.2026'), null);
  assert.equal(isIsoDate('2026-03-15'), true);
  assert.equal(isIsoDate('2026-02-31'), false);
  assert.equal(isIsoDate('15 March 2026'), false);
});

test('summary prose becomes a dated timeline counted from the signature', () => {
  const proposals = resolveTimeline(timelineFromSummary(fields({
    signedDate: '15 March 2026',
    payment: '20% advance within 15 days of signing / 70% by L/C to be opened within 30 days of signing, payable against shipping documents / 10% within 30 days of FAC',
    delivery: '12 months after signing',
    warranty: '12 months from the date of signing the acceptance certificate',
  })), { today: '2026-11-06' });
  const got = byKind(proposals);

  assert.equal(got.CONTRACT_SIGNED.dueDate, '2026-03-15');
  assert.equal(got.CONTRACT_SIGNED.done, true);
  assert.equal(got.PAYMENT_DOWN.dueDate, '2026-03-30');
  assert.equal(got.LC_OPEN_DEADLINE.dueDate, '2026-04-14');
  assert.equal(got.PAYMENT_SHIPMENT.dueDate, '2027-03-15');
  assert.equal(got.SHIPMENT.dueDate, '2027-03-15');
  assert.equal(got.PAYMENT_FINAL.dueDate, null);
  assert.match(got.PAYMENT_FINAL.notes, /FAC|acceptance/i);
  assert.equal(got.WARRANTY_EXPIRY.dueDate, null);
  assert.match(got.WARRANTY_EXPIRY.notes, /12 months/i);
  assert.equal(got.PAYMENT_DOWN.notes.includes('EUR'), false);
});

test('Chinese payment, delivery and a chain through effectiveness', () => {
  const proposals = resolveTimeline(timelineFromSummary(fields({
    signedDate: '2026-03-01',
    payment: '预付款于合同签订后15日内支付；信用证于签订后30日内开立。Effective upon receipt of the down payment.',
    delivery: '12 months after effective',
    warranty: '质保期自终验收之日起12个月',
  })), { today: '2026-03-01' });
  const got = byKind(proposals);

  assert.equal(got.CONTRACT_SIGNED.dueDate, '2026-03-01');
  assert.equal(got.CONTRACT_SIGNED.done, false);
  assert.equal(got.PAYMENT_DOWN.dueDate, '2026-03-16');
  assert.equal(got.LC_OPEN_DEADLINE.dueDate, '2026-03-31');
  assert.equal(got.CONTRACT_EFFECTIVE.dueDate, '2026-03-16');
  assert.equal(got.SHIPMENT.dueDate, '2027-03-16');
  assert.equal(got.WARRANTY_EXPIRY.dueDate, null);
});

test('the one-line payment shape the summariser is asked to write', () => {
  const proposals = resolveTimeline(timelineFromSummary(fields({
    signedDate: '2026-04-01',
    payment: '20% advance / 70% on shipment / 10% on acceptance',
    delivery: '10 months after signing',
    warranty: '12 months from the date of signing the acceptance certificate',
  })), { today: '2026-11-06' });
  const got = byKind(proposals);
  // "20% advance" names the milestone and no clock, so the date stays blank
  // rather than being invented as the signing day.
  assert.equal(got.PAYMENT_DOWN.dueDate, null);
  assert.match(got.PAYMENT_DOWN.notes, /advance/i);
  assert.equal(got.SHIPMENT.dueDate, '2027-02-01');
  assert.equal(got.PAYMENT_SHIPMENT.dueDate, '2027-02-01');
  assert.equal(got.PAYMENT_FINAL.dueDate, null);
  assert.match(got.PAYMENT_FINAL.notes, /acceptance/i);
  assert.equal(got.WARRANTY_EXPIRY.dueDate, null);
});

test('a month name and an absolute deadline are dates, not offsets', () => {
  const proposals = resolveTimeline(timelineFromSummary(fields({
    signedDate: '2026-01-10',
    delivery: 'March 2027',
    payment: '10% advance by 30 June 2026',
  })), { today: '2026-11-06' });
  const got = byKind(proposals);
  assert.equal(got.SHIPMENT.dueDate, '2027-03-31');
  assert.equal(got.PAYMENT_DOWN.dueDate, '2026-06-30');
});

test('FAT before shipment and warranty after a known FAC', () => {
  const proposals = resolveTimeline(timelineFromSummary(fields({
    signedDate: '2026-01-15',
    delivery: '12 months after signing. FAT 14 days before shipment.',
    warranty: '18 months after shipment',
  })), { today: '2026-02-01' });
  const got = byKind(proposals);
  assert.equal(got.SHIPMENT.dueDate, '2027-01-15');
  assert.equal(got.FAT.dueDate, '2027-01-01');
  assert.equal(got.WARRANTY_EXPIRY.dueDate, '2028-07-15');
});

test('the DGX line format resolves the same way, and unknown lines are dropped', () => {
  const clauses = parseTimelineAnswer(`
CONTRACT_SIGNED | 2026-01-15 | signed in Shanghai
PAYMENT_DOWN | 10 days after SIGNED | 20% advance within 10 days of signing
CONTRACT_EFFECTIVE | on PAYMENT_DOWN | effective when the advance arrives
SHIPMENT | 12 months after EFFECTIVE | delivery twelve months after effectiveness
PAYMENT_SHIPMENT | on SHIPMENT | 70% against shipping documents
FAC | 60 days after SHIPMENT | final acceptance within 60 days of arrival
WARRANTY_EXPIRY | 12 months after FAC | 12 months from acceptance
NOT_A_KIND | 2026-01-01 | ignore me
LC_OPEN_DEADLINE | — | L/C mentioned without a date
`);
  const got = byKind(resolveTimeline(clauses, { today: '2026-11-06' }));
  assert.equal(got.NOT_A_KIND, undefined);
  assert.equal(got.PAYMENT_DOWN.dueDate, '2026-01-25');
  assert.equal(got.CONTRACT_EFFECTIVE.dueDate, '2026-01-25');
  assert.equal(got.SHIPMENT.dueDate, '2027-01-25');
  assert.equal(got.PAYMENT_SHIPMENT.dueDate, '2027-01-25');
  assert.equal(got.FAC.dueDate, '2027-03-26');
  assert.equal(got.WARRANTY_EXPIRY.dueDate, '2028-03-26');
  assert.equal(got.LC_OPEN_DEADLINE.dueDate, null);
  assert.match(got.LC_OPEN_DEADLINE.notes, /L\/C/);
});

test('relative timing prefers the base next to the number', () => {
  const t = parseTiming('预付款于合同签订后15日内支付');
  assert.equal(t.offset.base, 'SIGNED');
  assert.equal(t.offset.n, 15);
  assert.equal(t.offset.dir, 'after');
  const before = parseTiming('FAT 14 days before shipment');
  assert.equal(before.offset.base, 'SHIPMENT');
  assert.equal(before.offset.dir, 'before');
  const acceptance = parseTiming('12 months from the date of signing the acceptance certificate');
  assert.equal(acceptance.offset.base, 'FAC');
  assert.equal(acceptance.offset.unit, 'months');
});

test('currency amounts leave the note, percentages stay', () => {
  assert.equal(redactMoney('20% advance of EUR 1,180,000 within 15 days'), '20% advance of [value] within 15 days');
  assert.equal(redactMoney('€5.900.000 on shipment'), '[value] on shipment');
  assert.equal(redactMoney('欧元5,900,000'), '[value]');
  const proposals = redactProposalNotes(resolveTimeline(timelineFromSummary(fields({
    signedDate: '2026-03-15',
    payment: '20% advance of EUR 1,180,000 within 15 days of signing',
  })), { today: '2026-11-06' }));
  assert.match(byKind(proposals).PAYMENT_DOWN.notes, /20%/);
  assert.equal(byKind(proposals).PAYMENT_DOWN.dueDate, '2026-03-30');
  assert.doesNotMatch(byKind(proposals).PAYMENT_DOWN.notes, /1,180,000|EUR/);
});

test('apply writes empty milestones and skips ones that already have a date', () => {
  const proposals = [
    { kind: 'PAYMENT_DOWN', dueDate: '2026-04-01', notes: '20% within 15 days' },
    { kind: 'SHIPMENT', dueDate: '2027-03-15', notes: '12 months' },
    { kind: 'LC_OPEN_DEADLINE', dueDate: '2026-04-14', notes: 'open the L/C' },
    { kind: 'CONTRACT_SIGNED', dueDate: '2026-03-15', notes: 'signed', done: true },
  ];
  const existing = [
    { kind: 'PAYMENT_DOWN', dueDate: new Date('2026-05-01'), doneAt: null, notes: 'typed' },
    { kind: 'SHIPMENT', dueDate: null, doneAt: null, notes: 'keep this' },
    { kind: 'LC_OPEN_DEADLINE', dueDate: null, doneAt: new Date('2026-04-01'), notes: null },
  ];
  const actions = planMilestoneApply(existing, proposals, { replace: false });
  const by = Object.fromEntries(actions.map((a) => [a.kind, a]));
  assert.equal(by.PAYMENT_DOWN.action, 'skip');
  assert.equal(by.PAYMENT_DOWN.reason, 'filled');
  assert.equal(by.LC_OPEN_DEADLINE.action, 'skip');
  assert.equal(by.SHIPMENT.action, 'update');
  assert.equal(by.SHIPMENT.data.dueDate, '2027-03-15');
  assert.equal(by.SHIPMENT.data.notes, undefined);
  assert.equal(by.CONTRACT_SIGNED.action, 'create');
  assert.equal(by.CONTRACT_SIGNED.data.done, true);

  const replaced = planMilestoneApply(existing, proposals, { replace: true });
  const down = replaced.find((a) => a.kind === 'PAYMENT_DOWN');
  assert.equal(down.action, 'update');
  assert.equal(down.data.dueDate, '2026-04-01');
  assert.equal(down.data.done, undefined);
});

test('order numbers match across punctuation and do not match short fragments', () => {
  assert.equal(orderIdsMatch('HT-2026-001', 'ht2026001'), true);
  assert.equal(orderIdsMatch('30-0004', '30-0004'), true);
  assert.equal(orderIdsMatch('12', '12345'), false);
  assert.equal(orderIdsMatch('', '12345'), false);
});

test('open orders are readable commercial contracts with no live or completed follow-up', () => {
  const summary = (obj) => ({ fields: fields(obj) });
  const files = [
    {
      id: 1, filename: 'a-commercial.pdf', docType: 'COMMERCIAL', note: 'Kom. No.: 30-0004',
      customerId: 9, customerName: 'Qingdao Haixi', ocrStatus: 'DONE', team: 'HRC',
      summary: summary({ contractNo: 'HT-2026-001', signedDate: '15 March 2026', amount: 'EUR 9,000,000' }),
      linkedFollowUps: [],
    },
    {
      id: 2, filename: 'a-technical.pdf', docType: 'TECHNICAL', note: null,
      customerId: 9, customerName: 'Qingdao Haixi', ocrStatus: 'DONE', team: 'HRC',
      summary: summary({ contractNo: 'HT-2026-001', machine: 'ProfiGrind 400' }),
      linkedFollowUps: [],
    },
    {
      id: 3, filename: 'already.pdf', docType: 'COMMERCIAL', note: null,
      customerId: 9, customerName: 'Qingdao Haixi', ocrStatus: 'DONE', team: 'HRC',
      summary: summary({ contractNo: 'HT-2020-9' }),
      linkedFollowUps: [{ status: 'ACTIVE' }],
    },
    {
      id: 4, filename: 'same-kom.pdf', docType: 'COMMERCIAL', note: null,
      customerId: 4, customerName: 'Other Mill', ocrStatus: 'DONE', team: 'HRC',
      summary: summary({ komNo: '30-0004' }),
      linkedFollowUps: [],
    },
    {
      id: 5, filename: 'unread.pdf', docType: 'COMMERCIAL', note: null,
      customerId: 4, customerName: 'Other Mill', ocrStatus: 'PENDING', team: 'HRC',
      summary: null, linkedFollowUps: [],
    },
    {
      id: 6, filename: 'tech-only.pdf', docType: 'TECHNICAL', note: null,
      customerId: 7, customerName: 'Bare Tech', ocrStatus: 'DONE', team: 'HRC',
      summary: summary({ machine: 'WS 450' }),
      linkedFollowUps: [],
    },
    {
      id: 7, filename: 'cancelled-link.pdf', docType: 'COMMERCIAL', note: null,
      customerId: 8, customerName: 'Restart', ocrStatus: 'DONE', team: 'HRC',
      summary: summary({ contractNo: 'HT-9' }),
      linkedFollowUps: [{ status: 'CANCELLED' }],
    },
  ];
  const followUps = [
    { id: 50, customerId: 9, status: 'ACTIVE', orderNo: 'OTHER-1', title: 'Older order' },
    { id: 51, customerId: 4, status: 'COMPLETED', orderNo: '30-0004', title: 'Done kom' },
  ];
  const orders = selectOpenOrders(files, followUps);
  const ids = orders.map((o) => o.fileIds.slice().sort((a, b) => a - b).join(','));
  assert.deepEqual(ids.sort(), ['1,2', '6', '7']);
  const haixi = orders.find((o) => o.customerId === 9);
  assert.equal(haixi.orderNo, 'HT-2026-001');
  assert.equal(haixi.machineType, 'ProfiGrind 400');
  assert.equal(haixi.signedDate, '2026-03-15');
  assert.equal(haixi.title.includes('Qingdao Haixi'), true);
  assert.equal(JSON.stringify(haixi).includes('9,000,000'), false);
  assert.equal(haixi.alsoOpen.length, 1);
  assert.equal(haixi.alsoOpen[0].id, 50);
  assert.equal(orders.some((o) => o.fileIds.includes(4)), false);
  assert.equal(orders.some((o) => o.fileIds.includes(5)), false);
});

test('a matching FAC or a closed commercial is finished and stays off the list', () => {
  const summary = (obj) => ({ fields: fields(obj) });
  const row = (over) => ({
    filename: `f${over.id}.pdf`,
    note: null,
    ocrStatus: 'DONE',
    team: 'WRC',
    summary: null,
    linkedFollowUps: [],
    closedAt: null,
    ...over,
  });
  const files = [
    row({
      id: 1, docType: 'COMMERCIAL', customerId: 1, customerName: 'Anshan',
      summary: summary({ contractNo: 'GD-WS-01-2512', signedDate: '2024-06-01' }),
    }),
    row({
      id: 2, docType: 'FAC', customerId: 1, customerName: 'Anshan',
      summary: summary({ contractNo: 'GD-WS-01-2512' }),
    }),
    row({
      id: 3, docType: 'COMMERCIAL', customerId: 1, customerName: 'Anshan',
      note: 'Kom. No.: 30-4410',
      summary: summary({ contractNo: 'OPEN-4410', signedDate: '1 March 2026' }),
    }),
    row({
      id: 4, docType: 'TECHNICAL', customerId: 1, customerName: 'Anshan',
      summary: summary({ contractNo: 'OPEN-4410', machine: 'WS 450' }),
    }),
    row({
      id: 5, docType: 'FAC', customerId: 2, customerName: 'Other Mill',
      summary: summary({ contractNo: 'SOME-OTHER-ORDER' }),
    }),
    row({
      id: 6, docType: 'COMMERCIAL', customerId: 2, customerName: 'Other Mill',
      summary: summary({ contractNo: 'KEEP-ME', signedDate: '2025-01-15' }),
    }),
    row({
      id: 7, docType: 'COMMERCIAL', customerId: 3, customerName: 'Marked',
      summary: summary({ contractNo: 'DONE-1', signedDate: '2023-05-01' }),
      closedAt: '2026-10-01T00:00:00.000Z',
    }),
    row({
      id: 8, docType: 'TECHNICAL', customerId: 3, customerName: 'Marked',
      summary: summary({ contractNo: 'DONE-1', machine: 'ProfiGrind' }),
    }),
    row({
      id: 9, docType: 'COMMERCIAL', customerId: 4, customerName: 'Unread but open',
      ocrStatus: 'DONE', summary: null,
    }),
    row({
      id: 10, docType: 'COMMERCIAL', customerId: 5, customerName: 'Closed before summary',
      ocrStatus: 'DONE', summary: null, closedAt: new Date('2026-09-01'),
    }),
    row({
      id: 11, docType: 'COMMERCIAL', customerId: 6, customerName: 'Same number, other mill',
      summary: summary({ contractNo: 'GD-WS-01-2512', signedDate: '2022-02-02' }),
    }),
    row({
      id: 12, docType: 'COMMERCIAL', customerId: 1, customerName: 'Anshan',
      summary: summary({ contractNo: 'OPEN-4410' }),
    }),
    row({
      id: 13, docType: 'FAC', customerId: 1, customerName: 'Anshan', filename: 'fac-note.pdf',
      ocrStatus: 'PENDING', summary: null, note: 'Kom. No.: 30-8800',
    }),
    row({
      id: 14, docType: 'COMMERCIAL', customerId: 1, customerName: 'Anshan',
      summary: summary({ komNo: '30-8800', signedDate: '2021-01-01' }),
    }),
    row({
      id: 15, docType: 'COMMERCIAL', customerId: 7, customerName: 'Queued',
      ocrStatus: 'PENDING', summary: null, closedAt: '2026-08-01T00:00:00.000Z',
      note: 'Kom. No.: 30-1500',
    }),
    row({
      id: 16, docType: 'TECHNICAL', customerId: 7, customerName: 'Queued',
      summary: summary({ contractNo: '30-1500', machine: 'WS 180' }),
    }),
    row({
      id: 17, docType: 'COMMERCIAL', customerId: 3, customerName: 'Marked',
      summary: summary({ contractNo: 'DONE-1', signedDate: '2023-05-01' }),
    }),
  ];
  const orders = selectOpenOrders(files, []);
  const ids = orders.map((o) => o.fileIds.slice().sort((a, b) => a - b).join(','));
  assert.deepEqual(ids.sort(), ['11', '3,4,12', '6', '9']);
  assert.equal(orders.some((o) => o.fileIds.includes(1)), false);
  assert.equal(orders.some((o) => o.fileIds.includes(7)), false);
  assert.equal(orders.some((o) => o.fileIds.includes(8)), false);
  assert.equal(orders.some((o) => o.fileIds.includes(10)), false);
  assert.equal(orders.some((o) => o.fileIds.includes(14)), false);
  assert.equal(orders.some((o) => o.fileIds.includes(16)), false);
  assert.equal(orders.some((o) => o.fileIds.includes(17)), false);
  const stillOpen = orders.find((o) => o.fileIds.includes(3));
  assert.equal(stillOpen.machineType, 'WS 450');
  assert.equal(stillOpen.files.some((f) => !f.summarised), false);
  const notSummarised = orders.find((o) => o.fileIds.includes(9));
  assert.equal(notSummarised.files[0].summarised, false);
});

test('open orders sort by signed date descending, undated last', () => {
  const summary = (obj) => ({ fields: fields(obj) });
  const row = (over) => ({
    filename: `f${over.id}.pdf`,
    docType: 'COMMERCIAL',
    note: null,
    ocrStatus: 'DONE',
    team: 'HRC',
    linkedFollowUps: [],
    closedAt: null,
    ...over,
  });
  const files = [
    row({
      id: 30, customerId: 1, customerName: 'Older',
      summary: summary({ contractNo: 'A', signedDate: '2020-01-01' }),
    }),
    row({
      id: 10, customerId: 2, customerName: 'Newer',
      summary: summary({ contractNo: 'B', signedDate: '15 March 2026' }),
    }),
    row({
      id: 40, customerId: 3, customerName: 'Mango',
      summary: summary({ contractNo: 'C', signedDate: 'March 2026' }),
    }),
    row({
      id: 21, customerId: 4, customerName: 'Apple',
      summary: summary({ contractNo: 'D' }),
    }),
    row({
      id: 20, customerId: 4, customerName: 'Apple',
      summary: summary({ contractNo: 'E' }),
    }),
    row({
      id: 50, customerId: 5, customerName: 'Newer',
      summary: summary({ contractNo: 'F', signedDate: '2026-03-15' }),
    }),
  ];
  const orders = selectOpenOrders(files, []);
  assert.deepEqual(orders.map((o) => o.fileIds[0]), [10, 50, 30, 20, 21, 40]);
  assert.deepEqual(orders.map((o) => o.signedDate), [
    '2026-03-15', '2026-03-15', '2020-01-01', null, null, null,
  ]);
});

test('timeline kinds stay aligned with the catalogue and the schema', () => {
  const follow = readFileSync(new URL('../src/services/followUps.js', import.meta.url), 'utf8');
  const catalogue = [...follow.matchAll(/kind:\s*'([A-Z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(TIMELINE_KINDS, catalogue);

  const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
  const block = schema.split('enum MilestoneKind')[1].split('}')[0];
  const enumKinds = [...block.matchAll(/^\s*([A-Z_]+)\b/gm)].map((m) => m[1]);
  assert.deepEqual(TIMELINE_KINDS, enumKinds);
});

test('linking contracts fills signing dates from text already on file', () => {
  const src = readFileSync(new URL('../src/routes/followUps.js', import.meta.url), 'utf8');
  const putAt = src.indexOf("router.put('/:id/contracts'");
  const nextAt = src.indexOf('router.post', putAt);
  const handler = src.slice(putAt, nextAt);
  assert.match(handler, /fillSigningDatesFromContracts/);
  assert.doesNotMatch(handler, /suggestTimelineForFiles|summariseContractFile|askDgx/);

  const service = readFileSync(new URL('../src/services/contractTimeline.js', import.meta.url), 'utf8');
  const fillAt = service.indexOf('export async function fillSigningDatesFromContracts');
  const fill = service.slice(fillAt, fillAt + 1600);
  assert.match(fill, /proposalsFromContractText/);
  assert.match(fill, /planSigningDateFill/);
  assert.match(fill, /commitMilestoneActions/);
  assert.doesNotMatch(fill, /suggestTimelineForFiles|summariseContractFile|timelineFromDgx|askDgx/);
});

test('open-orders is registered before the :id route', () => {
  const src = readFileSync(new URL('../src/routes/followUps.js', import.meta.url), 'utf8');
  const openAt = src.indexOf("router.get('/open-orders'");
  const idAt = src.indexOf("router.get('/:id'");
  assert.ok(openAt !== -1 && openAt < idAt);
  assert.match(src, /suggestTimelineForFiles/);
  assert.match(src, /planMilestoneApply/);
  assert.match(src, /shiftFollowUpMilestones/);
  assert.match(src, /'COMMERCIAL', 'TECHNICAL', 'FAC'/);
  assert.match(src, /closedAt: true/);
  assert.match(src, /closedAt: f\.closedAt/);

  const contracts = readFileSync(new URL('../src/routes/contracts.js', import.meta.url), 'utf8');
  assert.match(contracts, /closed:\s*z\.boolean\(\)/);
  assert.match(contracts, /closedAt:\s*true/);
});

test('a past down-payment expectation is not marked received', () => {
  const proposals = resolveTimeline(timelineFromSummary(fields({
    signedDate: '16 October 2026',
    payment: 'The Buyer shall pay the down payment within 10 days after the signature date.',
  })), { today: '2026-11-10' });
  const got = byKind(proposals);
  assert.equal(got.PAYMENT_DOWN.dueDate, '2026-10-26');
  assert.equal(got.PAYMENT_DOWN.done, false);
  assert.equal(got.PAYMENT_DOWN.confirmReceipt, true);
  const actions = planMilestoneApply([], [{
    kind: 'PAYMENT_DOWN', dueDate: '2026-10-26', notes: 'within 10 days', done: true,
  }]);
  assert.equal(actions[0].action, 'create');
  assert.equal(actions[0].data.done, undefined);
  assert.equal(actions[0].data.dueDate, '2026-10-26');
});

test('letter-of-credit receipt and latest shipment come only from a commercial file, and only with a real number', () => {
  const commercial = timelineFromSummary(fields({
    signedDate: '16 October 2026',
    payment: 'Down payment within 10 days after the signature date / Not later than 30 days after the signature date, the Buyer shall open an irrevocable letter of credit.',
    delivery: 'Delivery time of the first lot is 3 months FOB after receipt of the down payment. The letter of credit shall be received within 15 days of the opening deadline. The latest shipment date is 90 days after the letter of credit is received.',
  }));
  const technical = [
    { kind: 'LC_RECEIVED', notes: 'The letter of credit must be received within N days of the opening deadline.' },
    { kind: 'LC_LATEST_SHIPMENT', notes: 'The latest shipment date is N days after the letter of credit is received.' },
    { kind: 'INSTALLATION', offset: { n: 30, unit: 'days', dir: 'after', base: 'SHIPMENT' }, notes: 'Installation within 30 days of arrival' },
    { kind: 'SHIPMENT', absolute: '2027-06-01', notes: 'Technical protocol shipment 1 June 2027' },
  ];
  const { proposals, deliveryStart } = assembleProposals([
    { docType: 'COMMERCIAL', fileId: 1, clauses: commercial },
    { docType: 'TECHNICAL', fileId: 2, clauses: technical },
  ], { today: '2026-11-10' });
  const got = byKind(proposals);

  assert.equal(got.LC_OPEN_DEADLINE.docType, 'COMMERCIAL');
  assert.equal(got.LC_OPEN_DEADLINE.dueDate, '2026-11-15');
  assert.equal(got.LC_RECEIVED.docType, 'COMMERCIAL');
  assert.equal(got.LC_RECEIVED.dueDate, '2026-11-30');
  assert.equal(got.LC_LATEST_SHIPMENT.docType, 'COMMERCIAL');
  assert.equal(got.LC_LATEST_SHIPMENT.dueDate, '2027-02-28');
  assert.equal(got.INSTALLATION.docType, 'TECHNICAL');
  assert.equal(got.SHIPMENT.docType, 'COMMERCIAL');
  assert.equal(got.SHIPMENT.dueDate, '2027-01-26');
  assert.equal(deliveryStart.rule, 'PAYMENT_DOWN');
  assert.doesNotMatch(got.LC_RECEIVED.notes, /\bN days\b/);
  assert.doesNotMatch(got.LC_LATEST_SHIPMENT.notes, /\bN days\b/);

  const technicalOnly = assembleProposals([
    { docType: 'TECHNICAL', fileId: 2, clauses: technical },
  ], { today: '2026-11-10' });
  const tech = byKind(technicalOnly.proposals);
  assert.equal(tech.LC_RECEIVED, undefined);
  assert.equal(tech.LC_LATEST_SHIPMENT, undefined);
  assert.equal(tech.INSTALLATION.docType, 'TECHNICAL');
  assert.equal(tech.SHIPMENT.docType, 'TECHNICAL');
  assert.equal(tech.SHIPMENT.dueDate, '2027-06-01');

  const pages = lcClausesFromText([
    'The letter of credit must be received within N days of the opening deadline.',
    'The letter of credit shall be received within 15 days of the opening deadline.',
    '最晚装运期为收到信用证后90日。',
  ].join('\n'));
  assert.equal(pages.length, 2);
  assert.equal(pages.find((c) => c.kind === 'LC_RECEIVED').offset.n, 15);
  assert.equal(pages.find((c) => c.kind === 'LC_RECEIVED').offset.base, 'LC_OPEN');
  assert.equal(pages.find((c) => c.kind === 'LC_LATEST_SHIPMENT').offset.base, 'LC_RECEIVED');
  assert.equal(hasConcreteTiming(pages[0]), true);
});

test('a technical prompt does not ask for letter-of-credit milestones', () => {
  const technical = timelinePrompt('TECHNICAL');
  const commercial = timelinePrompt('COMMERCIAL');
  assert.deepEqual(timelineKindsFor('TECHNICAL').includes('LC_RECEIVED'), false);
  assert.deepEqual(timelineKindsFor('TECHNICAL').includes('LC_LATEST_SHIPMENT'), false);
  assert.equal(timelineKindsFor('TECHNICAL').includes('INSTALLATION'), true);
  assert.match(technical, /Do not extract letter-of-credit/);
  assert.doesNotMatch(technical, /LC_RECEIVED/);
  assert.match(commercial, /LC_RECEIVED/);
  assert.match(commercial, /LC_LATEST_SHIPMENT/);
  assert.match(commercial, /Never write the letter N/);
});

test('delivery counted from the down payment follows that receipt, not the signature', () => {
  const clauses = timelineFromSummary(fields({
    signedDate: '16 October 2026',
    payment: 'Down payment within 10 days after the signature date / 70% against shipping documents / The Buyer shall open the L/C within 30 days of signing. The contract becomes effective when the down payment arrives.',
    delivery: 'Delivery time of the first lot is 3 months FOB after receipt of the down payment.',
  }));
  const detected = detectDeliveryStart(clauses);
  assert.equal(detected.rule, 'PAYMENT_DOWN');
  assert.equal(detected.ambiguous, false);
  assert.match(detected.evidence, /down payment/i);

  const { proposals, deliveryStart } = assembleProposals([
    { docType: 'COMMERCIAL', clauses },
  ], { today: '2026-10-01' });
  const got = byKind(proposals);
  assert.equal(deliveryStart.rule, 'PAYMENT_DOWN');
  assert.equal(deliveryStart.source, 'contract');
  assert.equal(got.PAYMENT_DOWN.dueDate, '2026-10-26');
  assert.equal(got.PAYMENT_DOWN.done, false);
  assert.equal(got.CONTRACT_EFFECTIVE.dueDate, '2026-10-26');
  assert.equal(got.SHIPMENT.dueDate, '2027-01-26');
  assert.equal(got.PAYMENT_SHIPMENT.dueDate, '2027-01-26');
  assert.equal(got.LC_OPEN_DEADLINE.dueDate, '2026-11-15');
  assert.equal(got.LC_OPEN_DEADLINE.docType, 'COMMERCIAL');

  const shifted = planAnchorShift({
    clauses,
    existing: [
      { id: 1, kind: 'PAYMENT_DOWN', dueDate: '2026-10-26', doneAt: null },
      { id: 2, kind: 'SHIPMENT', dueDate: '2027-01-26', doneAt: null },
      { id: 3, kind: 'PAYMENT_SHIPMENT', dueDate: '2027-01-26', doneAt: null },
      { id: 4, kind: 'LC_OPEN_DEADLINE', dueDate: '2026-11-15', doneAt: null },
    ],
    movedKind: 'PAYMENT_DOWN',
    before: { paymentDate: '2026-10-26' },
    after: { paymentDate: '2026-11-05' },
  });
  const by = Object.fromEntries(shifted.map((s) => [s.kind, s]));
  assert.equal(by.PAYMENT_DOWN, undefined);
  assert.equal(by.SHIPMENT.dueDate, '2027-02-05');
  assert.equal(by.PAYMENT_SHIPMENT.dueDate, '2027-02-05');
  assert.equal(by.LC_OPEN_DEADLINE, undefined);
});

test('delivery counted from signing does not move when the down payment date moves', () => {
  const clauses = timelineFromSummary(fields({
    signedDate: '16 October 2026',
    payment: '20% advance within 10 days of signing / 70% on shipment. The Buyer shall open the L/C within 30 days of signing.',
    delivery: '12 months after signing',
  }));
  const detected = detectDeliveryStart(clauses);
  assert.equal(detected.rule, 'SIGNED');
  assert.equal(detected.ambiguous, false);
  const dated = byKind(projectTimeline(clauses, { today: '2026-10-01' }));
  assert.equal(dated.SHIPMENT.dueDate, '2027-10-16');
  assert.equal(dated.LC_OPEN_DEADLINE.dueDate, '2026-11-15');

  const shifted = planAnchorShift({
    clauses,
    existing: [
      { id: 2, kind: 'SHIPMENT', dueDate: '2027-10-16', doneAt: null },
      { id: 3, kind: 'PAYMENT_SHIPMENT', dueDate: '2027-10-16', doneAt: null },
      { id: 4, kind: 'LC_OPEN_DEADLINE', dueDate: '2026-11-15', doneAt: null },
      { id: 5, kind: 'SHIPMENT_HAND', dueDate: '2027-01-01', doneAt: null },
    ],
    movedKind: 'PAYMENT_DOWN',
    before: { signedDate: '2026-10-16', paymentDate: '2026-10-26' },
    after: { signedDate: '2026-10-16', paymentDate: '2026-12-01' },
  });
  assert.equal(shifted.find((s) => s.kind === 'SHIPMENT'), undefined);
  assert.equal(shifted.find((s) => s.kind === 'LC_OPEN_DEADLINE'), undefined);
});

test('an unclear delivery start is not invented, and a chosen basis then dates it', () => {
  const clauses = timelineFromSummary(fields({
    signedDate: '16 October 2026',
    payment: 'Down payment within 10 days of signing.',
    delivery: 'Delivery within 12 months.',
  }));
  const detected = detectDeliveryStart(clauses);
  assert.equal(detected.rule, null);
  assert.equal(detected.ambiguous, true);

  const open = assembleProposals([{ docType: 'COMMERCIAL', clauses }], { today: '2026-10-01' });
  assert.equal(open.deliveryStart.ambiguous, true);
  assert.equal(open.deliveryStart.rule, null);
  assert.equal(byKind(open.proposals).SHIPMENT.dueDate, null);
  assert.equal(byKind(open.proposals).SHIPMENT.needsStart, true);
  assert.equal(byKind(open.proposals).PAYMENT_DOWN.dueDate, '2026-10-26');

  const fromSigning = assembleProposals(
    [{ docType: 'COMMERCIAL', clauses }],
    { today: '2026-10-01', deliveryStart: 'SIGNED' },
  );
  assert.equal(fromSigning.deliveryStart.rule, 'SIGNED');
  assert.equal(fromSigning.deliveryStart.source, 'manual');
  assert.equal(fromSigning.deliveryStart.ambiguous, false);
  assert.equal(byKind(fromSigning.proposals).SHIPMENT.dueDate, '2027-10-16');

  const fromPayment = assembleProposals(
    [{ docType: 'COMMERCIAL', clauses }],
    { today: '2026-10-01', deliveryStart: 'PAYMENT_DOWN' },
  );
  assert.equal(byKind(fromPayment.proposals).SHIPMENT.dueDate, '2027-10-26');

  const shifted = planAnchorShift({
    clauses,
    existing: [
      { id: 2, kind: 'SHIPMENT', dueDate: null, doneAt: null },
    ],
    movedKind: 'DELIVERY_START',
    before: {},
    after: { deliveryStart: 'PAYMENT_DOWN', deliveryStartSource: 'manual', paymentDate: '2026-10-26' },
  });
  assert.equal(shifted.find((s) => s.kind === 'SHIPMENT').dueDate, '2027-10-26');
  assert.equal(shifted.find((s) => s.kind === 'SHIPMENT').action, 'update');
});

test('effectiveness names the delivery start when the delivery clause says "after effective"', () => {
  const onPayment = timelineFromSummary(fields({
    signedDate: '1 March 2026',
    payment: '预付款于合同签订后15日内支付。Effective upon receipt of the down payment.',
    delivery: '12 months after effective',
  }));
  assert.equal(detectDeliveryStart(onPayment).rule, 'PAYMENT_DOWN');
  assert.equal(byKind(resolveTimeline(onPayment)).SHIPMENT.dueDate, '2027-03-16');

  const onSigning = timelineFromSummary(fields({
    signedDate: '1 March 2026',
    payment: 'The contract is effective on signing.',
    delivery: '6 months after effective',
  }));
  assert.equal(detectDeliveryStart(onSigning).rule, 'SIGNED');
  assert.equal(byKind(resolveTimeline(onSigning)).SHIPMENT.dueDate, '2026-09-01');

  const unnamed = timelineFromSummary(fields({
    signedDate: '1 March 2026',
    delivery: '6 months after the contract becomes effective',
  }));
  assert.equal(detectDeliveryStart(unnamed).rule, null);
  assert.equal(detectDeliveryStart(unnamed).ambiguous, true);
  assert.equal(byKind(resolveTimeline(unnamed)).SHIPMENT.dueDate, null);
});

test('a hand-edited or finished date is not moved when the down payment confirmation moves', () => {
  const clauses = timelineFromSummary(fields({
    signedDate: '16 October 2026',
    payment: 'Down payment within 10 days of signing. 70% on shipment.',
    delivery: '3 months after receipt of the down payment.',
  }));
  const shifted = planAnchorShift({
    clauses,
    existing: [
      { id: 2, kind: 'SHIPMENT', dueDate: '2028-01-01', doneAt: null },
      { id: 3, kind: 'PAYMENT_SHIPMENT', dueDate: '2027-01-26', doneAt: new Date('2027-01-20') },
    ],
    movedKind: 'PAYMENT_DOWN',
    before: { paymentDate: '2026-10-26' },
    after: { paymentDate: '2026-11-20' },
  });
  assert.equal(shifted.length, 0);
});

test('correcting the signed date moves a down payment that is still the contractual formula', () => {
  const clauses = timelineFromSummary(fields({
    signedDate: '16 October 2026',
    payment: 'Down payment within 10 days of signing.',
    delivery: '12 months after signing',
  }));
  const shifted = planAnchorShift({
    clauses,
    existing: [
      { id: 1, kind: 'PAYMENT_DOWN', dueDate: '2026-10-26', doneAt: null },
      { id: 2, kind: 'SHIPMENT', dueDate: '2027-10-16', doneAt: null },
    ],
    movedKind: 'CONTRACT_SIGNED',
    before: { signedDate: '2026-10-16' },
    after: { signedDate: '2026-10-20' },
  });
  const by = Object.fromEntries(shifted.map((s) => [s.kind, s]));
  assert.equal(by.PAYMENT_DOWN.dueDate, '2026-10-30');
  assert.equal(by.SHIPMENT.dueDate, '2027-10-20');
});

// A commercial contract in the shape of a multi-lot order whose delivery and
// the first letter of credit are counted from signing. Amounts are omitted.
// The technical agreement states installation and warranty, and a letter of
// credit sentence that must not become a date.
const MULTI_LOT_COMMERCIAL = [
  'The Contract shall come into effective after being signed by both parties.',
  '本合同在经买卖双方签字后生效。',
  '3.1 Time of delivery. The delivery period is counted from the signing of this Contract.',
  'Units 1-2: the first lot shall be delivered no later than Apr. 4, 2028 FOB (19 months after signing); the last lot of units 1-2 no later than Jun. 4, 2028 FOB (21 months after signing).',
  'Units 3-4: the first lot shall be delivered no later than Jun. 4, 2028 FOB (21 months after signing); the last lot no later than Aug. 4, 2028 FOB (23 months after signing).',
  '合同签订后 19 个月交货，合同签订后 23 个月为最后一批交货。',
  'The Buyer shall pay the advance no later than 30 days after receipt of the Seller\'s advance-payment documents.',
  'The first irrevocable Letter of Credit shall be opened six (6) months after the signing of this Contract.',
  'The Letter of Credit shall be valid until 30 days after the delivery period in clause 3.1.',
  'The second irrevocable Letter of Credit shall be opened one (1) month before the last lot in clause 3.1, but before the Seller sends engineers to the site.',
  'The Seller shall present the L/C documents to its bank within 21 days after the B/L date.',
  'The shipment portion is paid at sight, pro rata, against documents after shipment.',
  'The final portion is tied to acceptance.',
].join('\n');

const MULTI_LOT_TECHNICAL = [
  'Installation has to be carried out within 12 months after FOB shipment.',
  'The warranty and the bank guarantee run 12 months from FAC, or 23 months from the last B/L if the FAC cannot be signed, whichever comes first.',
  'The letter of credit shall be opened six (6) months after the signing of this Contract.',
].join('\n');

function multiLotGroups() {
  const commercial = commercialClausesFromText(MULTI_LOT_COMMERCIAL);
  const summary = timelineFromSummary(fields({
    signedDate: '4 September 2026',
    payment: '20% advance / 70% on shipment / 10% on acceptance',
  }));
  return {
    commercial,
    groups: [
      {
        docType: 'COMMERCIAL',
        fileId: 51,
        clauses: [...summary, ...commercial.clauses],
        conditional: commercial.conditional,
      },
      {
        docType: 'TECHNICAL',
        fileId: 50,
        clauses: [
          ...executionClausesFromText(MULTI_LOT_TECHNICAL),
          ...commercialClausesFromText(MULTI_LOT_TECHNICAL).clauses,
        ],
      },
    ],
  };
}

test('commercial pages supply opening, last lot, presentation and a signing start', () => {
  const coarse = timelineFromSummary(fields({
    signedDate: '4 September 2026',
    payment: '20% advance / 70% on shipment / 10% on acceptance',
    delivery: '19 months after signing',
  }));
  assert.equal(byKind(resolveTimeline(coarse)).LC_OPEN_DEADLINE, undefined);
  assert.equal(commercialReadingIncomplete(coarse, MULTI_LOT_COMMERCIAL), true);

  const { commercial, groups } = multiLotGroups();
  assert.equal(commercialReadingIncomplete([...coarse, ...commercial.clauses], MULTI_LOT_COMMERCIAL), false);
  const { proposals, conditional, deliveryStart } = assembleProposals(groups, { today: '2026-11-13' });
  const got = byKind(proposals);

  assert.equal(deliveryStart.rule, 'SIGNED');
  assert.equal(deliveryStart.source, 'contract');
  assert.equal(deliveryStart.effectiveZh, '合同生效');
  assert.equal(got.CONTRACT_SIGNED.dueDate, '2026-09-04');
  assert.equal(got.CONTRACT_EFFECTIVE.dueDate, '2026-09-04');
  assert.equal(got.CONTRACT_EFFECTIVE.zh, '合同生效');
  assert.equal(got.CONTRACT_EFFECTIVE.zh.includes('定金到账'), false);
  assert.equal(got.SHIPMENT.dueDate, '2028-04-04');
  assert.equal(got.SHIPMENT.docType, 'COMMERCIAL');
  assert.equal(got.LC_LATEST_SHIPMENT.dueDate, '2028-08-04');
  assert.equal(got.LC_LATEST_SHIPMENT.docType, 'COMMERCIAL');
  assert.equal(got.LC_OPEN_DEADLINE.dueDate, '2027-03-04');
  assert.equal(got.LC_OPEN_DEADLINE.docType, 'COMMERCIAL');
  assert.equal(got.LC_PRESENTATION.dueDate, '2028-04-25');
  assert.equal(got.LC_PRESENTATION.docType, 'COMMERCIAL');
  assert.equal(got.LC_RECEIVED, undefined);
  assert.equal(got.PAYMENT_DOWN.dueDate, null);
  assert.equal(got.PAYMENT_DOWN.confirmReceipt, false);
  assert.equal(got.PAYMENT_SHIPMENT.dueDate, '2028-04-04');
  assert.equal(got.PAYMENT_FINAL.dueDate, null);
  assert.equal(got.INSTALLATION.dueDate, '2029-08-04');
  assert.equal(got.INSTALLATION.docType, 'TECHNICAL');
  assert.equal(got.WARRANTY_EXPIRY.dueDate, null);
  assert.equal(got.WARRANTY_EXPIRY.rejectSigning, true);
  assert.equal(got.GUARANTEE_EXPIRY.dueDate, null);
  assert.equal(conditional.length, 1);
  assert.equal(conditional[0].dueDate, '2028-07-04');
  assert.equal(conditional[0].conditional, true);
  assert.match(conditional[0].notes, /last lot|before/i);

  const technicalOnly = assembleProposals([groups[1]], { today: '2026-11-13' });
  const tech = byKind(technicalOnly.proposals);
  assert.equal(tech.LC_OPEN_DEADLINE, undefined);
  assert.equal(tech.LC_LATEST_SHIPMENT, undefined);
  assert.equal(tech.LC_PRESENTATION, undefined);
  assert.equal(tech.LC_RECEIVED, undefined);
});

test('confirming the down payment does not move dates this contract counts from signing', () => {
  const { groups } = multiLotGroups();
  const { proposals } = assembleProposals(groups, { today: '2026-11-13' });
  const clauses = groups.flatMap((g) => (g.clauses || []).map((c) => ({ ...c, docType: c.docType || g.docType })));
  const shifted = planAnchorShift({
    clauses,
    existing: [
      { id: 1, kind: 'LC_OPEN_DEADLINE', dueDate: '2027-03-04', doneAt: null },
      { id: 2, kind: 'SHIPMENT', dueDate: '2028-04-04', doneAt: null },
      { id: 3, kind: 'LC_LATEST_SHIPMENT', dueDate: '2028-08-04', doneAt: null },
      { id: 4, kind: 'LC_PRESENTATION', dueDate: '2028-04-25', doneAt: null },
      { id: 5, kind: 'INSTALLATION', dueDate: '2029-08-04', doneAt: null },
      { id: 6, kind: 'CONTRACT_EFFECTIVE', dueDate: '2026-09-04', doneAt: null },
    ],
    movedKind: 'PAYMENT_DOWN',
    before: { signedDate: '2026-09-04', paymentDate: null },
    after: { signedDate: '2026-09-04', paymentDate: '2026-10-30' },
  });
  assert.equal(shifted.length, 0);
  assert.equal(byKind(proposals).LC_OPEN_DEADLINE.dueDate, '2027-03-04');
});

test('presentation follows the first shipment and installation follows the last lot', () => {
  const { groups } = multiLotGroups();
  const clauses = groups.flatMap((g) => (g.clauses || []).map((c) => ({ ...c, docType: c.docType || g.docType })));
  const movedShipment = planAnchorShift({
    clauses,
    existing: [
      { id: 4, kind: 'LC_PRESENTATION', dueDate: '2028-04-25', doneAt: null },
      { id: 5, kind: 'INSTALLATION', dueDate: '2029-08-04', doneAt: null },
      { id: 1, kind: 'LC_OPEN_DEADLINE', dueDate: '2027-03-04', doneAt: null },
      { id: 9, kind: 'LC_PRESENTATION', dueDate: '2028-06-01', doneAt: null },
    ],
    movedKind: 'SHIPMENT',
    before: { signedDate: '2026-09-04', shipmentDate: '2028-04-04' },
    after: { signedDate: '2026-09-04', shipmentDate: '2028-05-01' },
  });
  const by = Object.fromEntries(movedShipment.map((s) => [s.kind, s]));
  assert.equal(by.LC_PRESENTATION.dueDate, '2028-05-22');
  assert.equal(by.INSTALLATION, undefined);
  assert.equal(by.LC_OPEN_DEADLINE, undefined);

  const handEdited = planAnchorShift({
    clauses,
    existing: [
      { id: 4, kind: 'LC_PRESENTATION', dueDate: '2028-06-01', doneAt: null },
    ],
    movedKind: 'SHIPMENT',
    before: { signedDate: '2026-09-04', shipmentDate: '2028-04-04' },
    after: { signedDate: '2026-09-04', shipmentDate: '2028-05-01' },
  });
  assert.equal(handEdited.length, 0);

  const movedLast = planAnchorShift({
    clauses,
    existing: [
      { id: 5, kind: 'INSTALLATION', dueDate: '2029-08-04', doneAt: null },
      { id: 4, kind: 'LC_PRESENTATION', dueDate: '2028-04-25', doneAt: null },
    ],
    movedKind: 'LC_LATEST_SHIPMENT',
    before: { signedDate: '2026-09-04', latestShipmentDate: '2028-08-04' },
    after: { signedDate: '2026-09-04', latestShipmentDate: '2028-09-04' },
  });
  assert.equal(movedLast.find((s) => s.kind === 'INSTALLATION').dueDate, '2029-09-04');
  assert.equal(movedLast.find((s) => s.kind === 'LC_PRESENTATION'), undefined);
});

test('a filled effective date that was the down payment is a correction, and a signing-based warranty is cleared', () => {
  const { groups } = multiLotGroups();
  const { proposals } = assembleProposals(groups, { today: '2026-11-13' });
  const existing = [
    { kind: 'CONTRACT_EFFECTIVE', dueDate: '2026-10-30', doneAt: new Date('2026-10-30') },
    { kind: 'WARRANTY_EXPIRY', dueDate: '2027-09-04', doneAt: null },
    { kind: 'LC_OPEN_DEADLINE', dueDate: '2027-03-04', doneAt: null },
  ];
  const annotated = annotateCorrections(proposals, existing);
  const got = byKind(annotated);
  assert.equal(got.CONTRACT_EFFECTIVE.correction, true);
  assert.equal(got.CONTRACT_EFFECTIVE.storedDate, '2026-10-30');
  assert.equal(got.CONTRACT_EFFECTIVE.dueDate, '2026-09-04');
  assert.equal(got.CONTRACT_EFFECTIVE.storedDone, true);
  assert.equal(got.WARRANTY_EXPIRY.correction, true);
  assert.equal(got.WARRANTY_EXPIRY.clearDate, true);
  assert.equal(got.WARRANTY_EXPIRY.dueDate, null);
  assert.equal(got.LC_OPEN_DEADLINE.correction, undefined);

  const leftAlone = planMilestoneApply(existing, annotated, { replace: false });
  assert.equal(leftAlone.find((a) => a.kind === 'CONTRACT_EFFECTIVE').action, 'skip');
  assert.equal(leftAlone.find((a) => a.kind === 'WARRANTY_EXPIRY').reason, 'filled');

  const applied = planMilestoneApply(existing, annotated, { corrections: true });
  const effective = applied.find((a) => a.kind === 'CONTRACT_EFFECTIVE');
  const warranty = applied.find((a) => a.kind === 'WARRANTY_EXPIRY');
  assert.equal(effective.action, 'update');
  assert.equal(effective.data.dueDate, '2026-09-04');
  assert.equal(effective.data.done, undefined);
  assert.equal(warranty.action, 'update');
  assert.equal(warranty.data.dueDate, null);

  const unrelated = annotateCorrections(proposals, [
    { kind: 'WARRANTY_EXPIRY', dueDate: '2029-01-15', doneAt: null },
  ]);
  assert.equal(byKind(unrelated).WARRANTY_EXPIRY.correction, undefined);
});

test('the effective-date name mentions the down payment only when that contract uses it', () => {
  assert.equal(effectiveMilestoneZh({ effectiveness: 'SIGNED', deliveryStart: 'SIGNED' }), '合同生效');
  assert.equal(effectiveMilestoneZh({}), '合同生效');
  assert.equal(effectiveMilestoneZh({ effectiveness: 'PAYMENT_DOWN' }), '合同生效（定金到账）');
  assert.equal(effectiveMilestoneZh({ deliveryStart: 'PAYMENT_DOWN' }), '合同生效（定金到账）');

  const follow = readFileSync(new URL('../src/services/followUps.js', import.meta.url), 'utf8');
  const line = follow.split('\n').find((l) => l.includes("kind: 'CONTRACT_EFFECTIVE'"));
  assert.match(line, /合同生效'/);
  assert.doesNotMatch(line, /定金到账/);

  const fromPayment = readEffectiveBasis([{
    docType: 'COMMERCIAL',
    summary: { fields: fields({
      payment: 'The contract becomes effective when the down payment arrives.',
      delivery: '3 months after receipt of the down payment.',
    }) },
  }]);
  assert.equal(fromPayment.zh, '合同生效（定金到账）');

  const fromSigning = readEffectiveBasis([{
    docType: 'COMMERCIAL',
    timeline: {
      deliveryStart: 'SIGNED',
      deliveryStartSource: 'contract',
      clauses: commercialClausesFromText(MULTI_LOT_COMMERCIAL).clauses,
    },
    summary: { fields: fields({ signedDate: '4 September 2026' }) },
  }]);
  assert.equal(fromSigning.deliveryStart, 'SIGNED');
  assert.equal(fromSigning.zh, '合同生效');
});

// Qingdao Haixi commercial contract: page 1 dates the document, and clause 27.7
// makes it effective on that signing. A deposit mentioned elsewhere is not
// the effectiveness rule.
const HAIXI_PAGE = [
  'DATE(日期): 2026-9-1',
  '定金到账后支付余款。',
  '27.7 The Contract shall become effective upon the date of its signing by the authorized representatives of three parties.',
  '本合同自三方授权代表签字盖章之日起开始生效。',
].join('\n');

function haixiProposals({ pageText = HAIXI_PAGE, summarySigned = null, technicalText = '', today = '2026-12-14' } = {}) {
  const files = [{
    id: 1,
    docType: 'COMMERCIAL',
    filename: 'contract (signed).pdf',
    summary: summarySigned ? { fields: fields({ signedDate: summarySigned }) } : null,
    pageText,
  }];
  if (technicalText) {
    files.push({
      id: 2,
      docType: 'TECHNICAL',
      filename: 'Technical agreement (signed version).pdf',
      pageText: technicalText,
    });
  }
  return proposalsFromContractText(files, { today });
}

test('Qingdao Haixi wording fills contract signed and contract effective from the signing date', () => {
  const phrases = [
    'The Contract shall become effective upon the date of its signing by the authorized representatives of three parties.',
    '本合同自三方授权代表签字盖章之日起开始生效。',
    'The contract is effective upon signing.',
    'effective on the date of its signing',
    'The contract takes effect as of the date of signature.',
    'come into effective after being signed by both parties',
    '本合同自双方授权代表签字之日起开始生效。',
    '合同经双方签字盖章后生效。',
    '自签订之日起生效',
    '签署之日生效',
  ];
  for (const phrase of phrases) {
    const { proposals } = haixiProposals({ pageText: `DATE(日期): 2026-9-1\n${phrase}` });
    const got = byKind(proposals);
    assert.equal(got.CONTRACT_SIGNED?.dueDate, '2026-09-01', phrase);
    assert.equal(got.CONTRACT_EFFECTIVE?.dueDate, '2026-09-01', phrase);
    assert.equal(got.CONTRACT_EFFECTIVE?.done, false, phrase);
  }

  const { proposals } = haixiProposals({ summarySigned: '2026-9-1' });
  const got = byKind(proposals);
  assert.equal(got.CONTRACT_SIGNED.dueDate, '2026-09-01');
  assert.equal(got.CONTRACT_EFFECTIVE.dueDate, '2026-09-01');
  assert.equal(got.CONTRACT_EFFECTIVE.notes, 'Effective on signing');
  // A past signature is already done when Apply creates it. Effectiveness is not.
  assert.equal(got.CONTRACT_SIGNED.done, true);
  assert.equal(got.CONTRACT_EFFECTIVE.done, false);

  const fromSummaryOnly = haixiProposals({
    pageText: 'The Contract shall become effective upon the date of its signing by the authorized representatives of three parties.\n本合同自三方授权代表签字盖章之日起开始生效。',
    summarySigned: '2026-9-1',
  });
  assert.equal(byKind(fromSummaryOnly.proposals).CONTRACT_SIGNED.dueDate, '2026-09-01');
  assert.equal(byKind(fromSummaryOnly.proposals).CONTRACT_EFFECTIVE.dueDate, '2026-09-01');

  const technicalFirst = proposalsFromContractText([
    { id: 2, docType: 'TECHNICAL', pageText: 'DATE(日期): 2026-8-1' },
    { id: 1, docType: 'COMMERCIAL', pageText: HAIXI_PAGE },
  ], { today: '2026-12-14' });
  assert.equal(byKind(technicalFirst.proposals).CONTRACT_SIGNED.dueDate, '2026-09-01');
  assert.equal(byKind(technicalFirst.proposals).CONTRACT_EFFECTIVE.dueDate, '2026-09-01');
});

test('linking contracts fills empty signing dates and leaves a typed date alone', () => {
  const { proposals } = haixiProposals();
  const fresh = planSigningDateFill([], proposals);
  const signed = fresh.find((a) => a.kind === 'CONTRACT_SIGNED');
  const effective = fresh.find((a) => a.kind === 'CONTRACT_EFFECTIVE');
  assert.equal(signed.action, 'create');
  assert.equal(signed.data.dueDate, '2026-09-01');
  assert.equal(signed.data.done, true);
  assert.equal(effective.action, 'create');
  assert.equal(effective.data.dueDate, '2026-09-01');
  assert.equal(effective.data.done, undefined);
  assert.equal(fresh.some((a) => a.kind !== 'CONTRACT_SIGNED' && a.kind !== 'CONTRACT_EFFECTIVE'), false);

  const withOther = planSigningDateFill([], [
    ...proposals,
    { kind: 'SHIPMENT', dueDate: '2027-09-01', notes: '12 months after signing' },
    { kind: 'PAYMENT_DOWN', dueDate: '2026-09-15', notes: 'advance' },
  ]);
  assert.equal(withOther.some((a) => a.kind === 'SHIPMENT' || a.kind === 'PAYMENT_DOWN'), false);

  const kept = planSigningDateFill([
    { kind: 'CONTRACT_SIGNED', dueDate: '2026-08-20', doneAt: null, notes: 'typed' },
    { kind: 'CONTRACT_EFFECTIVE', dueDate: '2026-08-21', doneAt: null },
  ], proposals);
  assert.equal(kept.find((a) => a.kind === 'CONTRACT_SIGNED').action, 'skip');
  assert.equal(kept.find((a) => a.kind === 'CONTRACT_SIGNED').reason, 'filled');
  assert.equal(kept.find((a) => a.kind === 'CONTRACT_EFFECTIVE').action, 'skip');
  assert.equal(kept.find((a) => a.kind === 'CONTRACT_EFFECTIVE').reason, 'filled');
  assert.equal(kept.some((a) => a.action === 'update' || a.action === 'create'), false);

  const oneEmpty = planSigningDateFill([
    { kind: 'CONTRACT_SIGNED', dueDate: '2026-08-20', doneAt: new Date('2026-08-20'), notes: 'typed' },
    { kind: 'CONTRACT_EFFECTIVE', dueDate: null, doneAt: null, notes: 'keep this note' },
  ], proposals);
  assert.equal(oneEmpty.find((a) => a.kind === 'CONTRACT_SIGNED').action, 'skip');
  const fillEffective = oneEmpty.find((a) => a.kind === 'CONTRACT_EFFECTIVE');
  assert.equal(fillEffective.action, 'update');
  assert.equal(fillEffective.data.dueDate, '2026-09-01');
  assert.equal(fillEffective.data.notes, undefined);
  assert.equal(fillEffective.data.done, undefined);

  const tickedWithoutDate = planSigningDateFill([
    { kind: 'CONTRACT_SIGNED', dueDate: null, doneAt: new Date('2026-09-01') },
  ], proposals);
  assert.equal(tickedWithoutDate.find((a) => a.kind === 'CONTRACT_SIGNED').action, 'skip');
});

test('a contract that does not state a signing date or an on-signing rule does not invent one', () => {
  const silent = proposalsFromContractText([
    { id: 1, docType: 'COMMERCIAL', pageText: 'The seller shall deliver the machine within 12 months.' },
  ], { today: '2026-12-14' });
  const silentPlan = planSigningDateFill([], silent.proposals);
  assert.equal(silentPlan.some((a) => a.action === 'create' || a.action === 'update'), false);

  const ruleOnly = proposalsFromContractText([
    {
      id: 1,
      docType: 'COMMERCIAL',
      pageText: 'The Contract shall become effective upon the date of its signing by the authorized representatives of three parties.',
    },
  ], { today: '2026-12-14' });
  assert.equal(byKind(ruleOnly.proposals).CONTRACT_EFFECTIVE.dueDate, null);
  assert.equal(planSigningDateFill([], ruleOnly.proposals).some((a) => a.action !== 'skip'), false);

  const delayed = proposalsFromContractText([
    {
      id: 1,
      docType: 'COMMERCIAL',
      summary: { fields: fields({ signedDate: '2026-9-1' }) },
      pageText: 'The contract becomes effective 30 days after signing.',
    },
  ], { today: '2026-12-14' });
  assert.notEqual(byKind(delayed.proposals).CONTRACT_EFFECTIVE?.dueDate, '2026-09-01');
  const delayedPlan = planSigningDateFill([], delayed.proposals);
  assert.equal(delayedPlan.find((a) => a.kind === 'CONTRACT_SIGNED').data.dueDate, '2026-09-01');
  assert.equal(delayedPlan.find((a) => a.kind === 'CONTRACT_EFFECTIVE'), undefined);

  const warranty = proposalsFromContractText([
    {
      id: 1,
      docType: 'COMMERCIAL',
      summary: { fields: fields({ signedDate: '2026-9-1' }) },
      pageText: 'The warranty is effective upon the date of signing the acceptance certificate.',
    },
  ], { today: '2026-12-14' });
  assert.equal(byKind(warranty.proposals).CONTRACT_EFFECTIVE, undefined);

  const trap = commercialClausesFromText(
    'Warranty: 12 months from the date of signing the acceptance certificate, by 30 March 2027.',
  );
  assert.equal(trap.clauses.find((c) => c.kind === 'CONTRACT_SIGNED'), undefined);

  const labeled = commercialClausesFromText('签订日期：2026年9月1日');
  assert.equal(labeled.clauses.find((c) => c.kind === 'CONTRACT_SIGNED').absolute, '2026-09-01');
  const fullwidth = commercialClausesFromText('DATE（日期）：2026-9-1');
  assert.equal(fullwidth.clauses.find((c) => c.kind === 'CONTRACT_SIGNED').absolute, '2026-09-01');
  const signedOn = commercialClausesFromText('Date of signature: 1 September 2026');
  assert.equal(signedOn.clauses.find((c) => c.kind === 'CONTRACT_SIGNED').absolute, '2026-09-01');

  const deposit = timelineFromSummary(fields({
    signedDate: '2026-09-01',
    payment: '定金到账后发货',
    delivery: '3 months after receipt of the down payment.',
  }));
  assert.equal(deposit.find((c) => c.kind === 'CONTRACT_EFFECTIVE').anchor, 'PAYMENT_DOWN');
  const depositResolved = byKind(resolveTimeline(deposit, { today: '2026-12-14' }));
  assert.notEqual(depositResolved.CONTRACT_EFFECTIVE.dueDate, '2026-09-01');
});

