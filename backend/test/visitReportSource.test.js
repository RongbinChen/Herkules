import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { deflateRawSync } from 'node:zlib';
import { reportToMarkdown } from '../src/services/visitReportExport.js';
import { alignGeneratedTitleDate, targetsFromReply } from '../src/services/visitReport.js';
import { sanitizeAttachment } from '../src/services/visitReportPhotos.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyOriginalCaptions,
  assembleFromDocx,
  assembleOriginalBody,
  piecesFromWordXml,
  assertPreservedContent,
  enrichPreservedPhotos,
  isPreservedBody,
  MAX_ORIGINAL_CHARS,
  parseSourceDate,
  preservedContent,
  preservedDraft,
  reminderTargets,
  reprocessPreservedFromRawNotes,
  sanitizeOriginalBody,
  sourceMeta,
  titleFromSource,
} from '../src/services/visitReportSource.js';
import { retainSavableAttachments, storedNamesOwnedByOthers } from '../src/services/visitReportPhotos.js';
import { letterheadMetaFields } from '../../shared/originalBodyBlocks.js';

const execFileAsync = promisify(execFile);

const PHRASES = [
  'X axis driven system is with problem',
  'Beijing No.1 people working on this matter',
  'full hydrostatic, full casted part, sufficient reference',
  'Customer got in general a good impression',
  'non-critical workpiece of their own',
  'changed for table movement',
  '20% downpayment, 70% B/L, 10% FAT',
  'L/C terms',
];

function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const payload = file.deflate ? deflateRawSync(file.data) : file.data;
    const method = file.deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    local.writeUInt16LE(method, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(file.data.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    const blob = Buffer.concat([local, name, payload]);
    central.push(Buffer.concat([centralHeader, name]));
    parts.push(blob);
    offset += blob.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

function paragraph(text) {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function sourceDocx() {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraph('X axis driven system is with problem')}
    ${paragraph('Beijing No.1 people working on this matter')}
    ${paragraph('Customer got in general a good impression')}
    ${paragraph('non-critical workpiece of their own')}
    ${paragraph('changed for table movement')}
    ${paragraph('Payment: 20% downpayment, 70% B/L, 10% FAT')}
    ${paragraph('Settlement by L/C terms')}
    ${paragraph('客户对非关键工件的安排保持原文。')}
    <w:p>
      <w:r><w:t>Visible lead-in.</w:t></w:r>
      <w:r>
        <w:pict>
          <w:txbxContent>${paragraph('full hydrostatic, full casted part, sufficient reference')}</w:txbxContent>
        </w:pict>
      </w:r>
    </w:p>
    ${paragraph('Padding sentence about the shop floor. '.repeat(400))}
    <w:sectPr/>
  </w:body>
</w:document>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  return zip([
    { name: '[Content_Types].xml', data: Buffer.from(types) },
    { name: '_rels/.rels', data: Buffer.from(rels) },
    { name: 'word/document.xml', data: Buffer.from(document), deflate: true },
  ]);
}

test('a text box the markdown missed is appended, and angle brackets stay as text', () => {
  const packed = assembleOriginalBody({
    markdown: 'X axis driven system is with problem\n\n<script>alert(1)</script>Beijing No.1 people working on this matter',
    documentXml: `<w:document><w:body><w:p><w:r><w:pict><w:txbxContent><w:p><w:r><w:t>full hydrostatic, full casted part, sufficient reference</w:t></w:r></w:p></w:txbxContent></w:pict></w:r></w:p></w:body></w:document>`,
  });
  assert.match(packed.originalBody, /full hydrostatic, full casted part, sufficient reference/);
  assert.match(packed.originalBody, /X axis driven system is with problem/);
  assert.match(packed.originalBody, /<script>alert\(1\)<\/script>/);
  assert.ok(packed.warnings.length > 0);
});

test('summary failure and a long source do not change the retained body', () => {
  const long = `${'Shop note. '.repeat(2000)}\nX axis driven system is with problem`;
  assert.ok(long.length > 12000);
  const draft = preservedDraft({
    originalBody: sanitizeOriginalBody(long),
    summary: null,
    summaryError: 'DeepSeek unavailable',
    targets: [],
    targetsError: 'DeepSeek unavailable',
  });
  assert.equal(draft.aiModel, null);
  assert.equal(draft.content.bodySource, 'original');
  assert.equal(draft.content.summaryModel, null);
  assert.equal(draft.content.targetsModel, null);
  assert.equal(draft.content.originalBody, sanitizeOriginalBody(long));
  assert.match(draft.content.originalBody, /X axis driven system is with problem/);
  assert.equal(draft.summary, null);
});

test('target extraction keeps wording and does not become the body', () => {
  const targets = targetsFromReply(JSON.stringify({
    targets: [
      { title: 'X axis driven system is with problem', date: '2026-11-30', note: 'X axis driven system is with problem' },
      { title: 'No date yet', date: 'soon', note: null },
    ],
  }));
  assert.equal(targets[0].title, 'X axis driven system is with problem');
  assert.equal(targets[0].date, '2026-11-30');
  assert.equal(targets[1].date, null);
  assert.equal(targets.length, 2);
});

test('reminders are only the dated targets, and reprocess keeps those targets', () => {
  const content = {
    targets: [
      { title: 'Follow the L/C terms', date: '2026-11-30', note: 'L/C terms' },
      { title: 'No date', date: null, note: 'soon' },
    ],
  };
  assert.equal(reminderTargets(content).length, 1);
  assert.equal(reminderTargets(content)[0].title, 'Follow the L/C terms');

  const raw = PHRASES.join('\n\n');
  const update = reprocessPreservedFromRawNotes({
    rawNotes: raw,
    customerId: 9,
    visitDate: '2026-11-12',
    title: 'Keep me',
    status: 'FINAL',
    attachments: [{ storedName: 'a.jpg', kind: 'image', caption: 'Kept', captionEdited: true }],
    content,
  });
  assert.equal(update.customerId, undefined);
  assert.equal(update.visitDate, undefined);
  assert.equal(update.title, undefined);
  assert.equal(update.status, undefined);
  assert.equal(update.attachments, undefined);
  assert.equal(update.summary, undefined);
  assert.deepEqual(update.content.targets, content.targets);
  for (const phrase of PHRASES) assert.match(update.content.originalBody, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('export prints the retained body and does not add a second structured copy', () => {
  const body = PHRASES.join('\n\n');
  const md = reportToMarkdown({
    title: 'Northline visit',
    summary: 'A separate summary.',
    content: { bodySource: 'original', originalBody: body, needs: 'This rewritten section must not appear', targets: [{ title: 'Follow the L/C terms', date: '2026-11-30' }] },
  }, { photos: [{ caption: 'Shop floor', markdownPath: 'photo-1.jpg' }] });
  const bodyAt = md.indexOf('X axis driven system is with problem');
  assert.ok(bodyAt > md.indexOf('## Summary'));
  assert.ok(md.indexOf('## Report photos') > bodyAt);
  assert.match(md, /20% downpayment, 70% B\/L, 10% FAT/);
  assert.doesNotMatch(md, /This rewritten section must not appear/);
  assert.doesNotMatch(md, /## Customer Needs/);

  const legacy = reportToMarkdown({
    title: 'Older report',
    content: { needs: 'Capacity is short.' },
  });
  assert.match(legacy, /## Customer Needs/);
  assert.equal(isPreservedBody({ needs: 'Capacity is short.' }), false);
});

test('literal angle-bracket notation is kept, and an oversized body is rejected', () => {
  assert.equal(sanitizeOriginalBody('gap <X> and <10 mm>'), 'gap <X> and <10 mm>');
  assert.throws(() => sanitizeOriginalBody('x'.repeat(MAX_ORIGINAL_CHARS + 1)), (err) => err.code === 'BODY_TOO_LARGE');
  assert.throws(
    () => assertPreservedContent({ bodySource: 'original', originalBody: 12 }),
    (err) => err.code === 'BODY_TYPE',
  );
  const kept = assertPreservedContent({ bodySource: 'original', originalBody: 'gap <X>' });
  assert.equal(kept.originalBody, 'gap <X>');
  assert.equal(assertPreservedContent({ needs: 'legacy' }).needs, 'legacy');
});

test('export converts a preserved pandoc grid body to pipe tables, not grid ASCII', () => {
  const fixture = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../shared/fixtures/alpine-grid-original.md'), 'utf8');
  const md = reportToMarkdown({
    title: 'Alpine works visit',
    summary: 'Separate summary.',
    content: { bodySource: 'original', originalBody: fixture, needs: 'This rewritten section must not appear' },
  }, { photos: [{ caption: 'Shop floor', markdownPath: 'photo-1.jpg' }] });

  assert.match(md, /^\| ---/m);
  assert.doesNotMatch(md, /\+\-{3,}\+/);
  assert.doesNotMatch(md, /\+\-+\-+\-+\-+/);
  assert.match(md, /Mornhill/);
  assert.match(md, /Brocklane/);
  assert.match(md, /Industry/);
  assert.match(md, /Helena Frost/);
  assert.match(md, /20% downpayment, 70% B\/L, 10% FAT/);
  assert.match(md, /L\/C terms/);
  assert.match(md, /<X>/);
  assert.doesNotMatch(md, /This rewritten section must not appear/);
  assert.ok(md.indexOf('## Report photos') > md.indexOf('Mornhill'));
});

const LETTERHEAD_GRID = [
  'Telephone Call Report',
  '',
  '+---------------+------------------+---+------+------------------+',
  '| To            | Alex Reed        |   | Fax  | Pat Lee          |',
  '+---------------+------------------+---+------+------------------+',
  '| CC            | Jordan Cole      |   | Date | August. 19, 2022 |',
  '+---------------+------------------+---+------+------------------+',
  '| Company       | Example Plant    |   |      |                  |',
  '+---------------+------------------+---+------+------------------+',
  '| Date of Visit | August 18, 2022  |   |      |                  |',
  '+---------------+------------------+---+------+------------------+',
  '',
  'The call covered the project briefing.',
].join('\n');

test('a source date and company are read only when the line is unambiguous', () => {
  const meta = sourceMeta('Date of Visit: 14 July 2026\nCompany: Northline Works\n\nX axis driven system is with problem');
  assert.equal(meta.visitDate, '2026-07-14');
  assert.equal(meta.customerName, 'Northline Works');
  assert.equal(parseSourceDate('07/14/2026'), null);
  assert.equal(sourceMeta('Date of Visit: 07/14/2026').visitDate, null);
  assert.equal(sourceMeta('Date of Visit: 07/14/2026').visitDateUnrecognized, true);
  assert.equal(sourceMeta('No header here').visitDate, null);
  assert.equal(sourceMeta('No header here').visitDateUnrecognized, false);
  assert.equal(sourceMeta('No header here').customerName, null);
});

test('a letterhead table date of visit is preferred over a bare Date', () => {
  const meta = sourceMeta(LETTERHEAD_GRID);
  assert.equal(meta.visitDate, '2022-08-18');
  assert.equal(meta.customerName, 'Example Plant');
});

test('a date of visit label can stand on the line above the date', () => {
  const meta = sourceMeta('Date of Visit\n\nAugust 18, 2022\n\nCompany: Example Plant\n');
  assert.equal(meta.visitDate, '2022-08-18');
  assert.equal(meta.customerName, 'Example Plant');
});

test('a bare letterhead Date is not used as the visit date', () => {
  const onlyLetterDate = [
    '+---------+------------------+',
    '| Date    | August. 19, 2022 |',
    '+---------+------------------+',
    '| Company | Example Plant    |',
    '+---------+------------------+',
  ].join('\n');
  const meta = sourceMeta(onlyLetterDate);
  assert.equal(meta.visitDate, null);
  assert.equal(meta.visitDateUnrecognized, false);
  assert.equal(meta.customerName, 'Example Plant');
});

test('ordinal and abbreviated Date of Visit values parse, slash dates still do not', () => {
  assert.equal(parseSourceDate('Nov. 14th, 2026'), '2026-11-14');
  assert.equal(parseSourceDate('Nov 14, 2026'), '2026-11-14');
  assert.equal(parseSourceDate('July 2nd, 2026'), '2026-07-02');
  assert.equal(parseSourceDate('2nd July 2026'), '2026-07-02');
  assert.equal(parseSourceDate('14th November 2026'), '2026-11-14');
  assert.equal(parseSourceDate('Sept. 3rd, 2026'), '2026-09-03');
  assert.equal(parseSourceDate('1st May 2026'), '2026-05-01');
  assert.equal(parseSourceDate('August 18, 2022'), '2022-08-18');
  assert.equal(parseSourceDate('August. 19, 2022'), '2022-08-19');
  assert.equal(parseSourceDate('07/14/2026'), null);
});

function twoUpLetterhead(visitValue, writingValue = '1999.06.15') {
  return [
    `| Company | Example Plant |  | Date | ${writingValue} |`,
    '| --- | --- | --- | --- | --- |',
    `| Date of Visit | ${visitValue} |  | Quotation No. | 22-3191 |`,
  ].join('\n');
}

test('unambiguous Date of Visit formats fill the visit date, and ambiguous ones do not', () => {
  const accepted = [
    ['2026.11.04', '2026-11-04'],
    ['2026.11.4', '2026-11-04'],
    ['2026-11-04', '2026-11-04'],
    ['2026-11-4', '2026-11-04'],
    ['2026/11/04', '2026-11-04'],
    ['2026/11/4', '2026-11-04'],
    ['2026.11-04', '2026-11-04'],
    ['2026-11.4', '2026-11-04'],
    ['2026 / 11 / 04', '2026-11-04'],
    ['2026年11月4日', '2026-11-04'],
    ['2026年11月04日', '2026-11-04'],
    ['2026 年 11 月 4 日', '2026-11-04'],
    ['Nov. 4, 2026', '2026-11-04'],
    ['Nov 4th 2026', '2026-11-04'],
    ['November. 4, 2026', '2026-11-04'],
    ['4 November 2026', '2026-11-04'],
    ['4. November 2026', '2026-11-04'],
    ['4. Nov. 2026', '2026-11-04'],
    ['04. November 2026', '2026-11-04'],
    ['1. Dezember 2026', '2026-12-01'],
    ['15. Januar 2026', '2026-01-15'],
    ['3. März 2026', '2026-03-03'],
    ['1. Mai 2026', '2026-05-01'],
    ['2. Okt. 2026', '2026-10-02'],
    ['4th of November, 2026', '2026-11-04'],
    ['  **2026.11.04**  ', '2026-11-04'],
    ['*Nov. 4, 2026*', '2026-11-04'],
    ['[2026.11.04]{.underline}', '2026-11-04'],
    ['2024.02.29', '2024-02-29'],
    ['14.11.2026', '2026-11-14'],
    ['11.14.2026', '2026-11-14'],
    ['4.13.2026', '2026-04-13'],
    ['31.01.2026', '2026-01-31'],
    ['2026–11–04', '2026-11-04'],
  ];
  for (const [raw, iso] of accepted) {
    assert.equal(parseSourceDate(raw), iso, raw);
    const meta = sourceMeta(twoUpLetterhead(raw));
    assert.equal(meta.visitDate, iso, raw);
    assert.equal(meta.visitDateUnrecognized, false, raw);
    assert.notEqual(meta.visitDate, '1999-06-15', raw);
  }

  for (const raw of [
    '07/14/2026',
    '14/07/2026',
    '07.11.2026',
    '11.07.2026',
    '04.11.2026',
    '4.11.2026',
    '20260716',
    '20261104',
    '2026年11月',
    '2026年11月日',
    '2026.02.29',
    '2026.13.01',
    '2026.11.31',
  ]) {
    assert.equal(parseSourceDate(raw), null, raw);
  }

  const slash = sourceMeta(twoUpLetterhead('07/14/2026', '2026.11.04'));
  assert.equal(slash.visitDate, null);
  assert.equal(slash.visitDateUnrecognized, true);
  assert.equal(slash.customerName, 'Example Plant');

  const ambiguous = sourceMeta('Date of Visit: 07.11.2026\nCompany: Example Plant');
  assert.equal(ambiguous.visitDate, null);
  assert.equal(ambiguous.visitDateUnrecognized, true);
  assert.equal(parseSourceDate('04.11.2026'), null);
  assert.equal(sourceMeta('Date of Visit: 4. November 2026').visitDate, '2026-11-04');
  const germanVsWritingDate = sourceMeta(twoUpLetterhead('4. Nov. 2026', '1. Dezember 2026'));
  assert.equal(germanVsWritingDate.visitDate, '2026-11-04');
  assert.equal(germanVsWritingDate.visitDateUnrecognized, false);
  assert.notEqual(germanVsWritingDate.visitDate, '2026-12-01');
  const bareGermanDate = sourceMeta([
    '| Date | 1. Dezember 2026 |',
    '| --- | --- |',
    '| Company | Example Plant |',
  ].join('\n'));
  assert.equal(bareGermanDate.visitDate, null);
  assert.equal(bareGermanDate.visitDateUnrecognized, false);
  assert.equal(bareGermanDate.customerName, 'Example Plant');

  assert.equal(sourceMeta('拜访日期：2026年11月4日').visitDate, '2026-11-04');
  assert.equal(sourceMeta('visit date: 2026.11.4').visitDate, '2026-11-04');
  assert.equal(sourceMeta('日期：2026年11月04日').visitDate, '2026-11-04');
  const monthOnly = sourceMeta('Date of Visit: 2026年11月日');
  assert.equal(monthOnly.visitDate, null);
  assert.equal(monthOnly.visitDateUnrecognized, true);

  const blank = sourceMeta([
    '| Company | Example Plant |  | Date | 2026.11.04 |',
    '| --- | --- | --- | --- | --- |',
    '| Date of Visit |  |  | Quotation No. |  |',
  ].join('\n'));
  assert.equal(blank.visitDate, null);
  assert.equal(blank.visitDateUnrecognized, false);

  const bareDotted = [
    '| Date | 2026.11.04 |',
    '| --- | --- |',
    '| Company | Example Plant |',
  ].join('\n');
  const bare = sourceMeta(bareDotted);
  assert.equal(bare.visitDate, null);
  assert.equal(bare.visitDateUnrecognized, false);
  assert.equal(bare.customerName, 'Example Plant');

  const wrapped = [
    '+---------+----------+---+------+------------------+',
    '| Company | Example  |   | Date | 2026.11.05       |',
    '|         | Plant    |   |      |                  |',
    '+---------+----------+---+------+------------------+',
    '| Date of | 2026.    |   |      |                  |',
    '| Visit   | 11.04    |   |      |                  |',
    '+---------+----------+---+------+------------------+',
  ].join('\n');
  const wrappedMeta = sourceMeta(wrapped);
  assert.equal(wrappedMeta.visitDate, '2026-11-04');
  assert.equal(wrappedMeta.visitDateUnrecognized, false);
  assert.notEqual(wrappedMeta.visitDate, '2026-11-05');
  assert.equal(wrappedMeta.customerName, 'Example Plant');

  assert.equal(preservedDraft({
    originalBody: bareDotted,
    visitDate: null,
    visitDateUnrecognized: true,
  }).visitDateUnrecognized, true);
  assert.equal(preservedDraft({
    originalBody: bareDotted,
    visitDate: '2026-11-04',
    visitDateUnrecognized: true,
  }).visitDateUnrecognized, false);
  assert.equal(preservedDraft({
    originalBody: bareDotted,
    visitDateUnrecognized: true,
  }).content.originalBody, bareDotted);
});

test('a header logo that is only a drawing is not copied into originalBody', () => {
  // The Guangxi Jingui Word header is a JPEG (descr Herkules_Logo_RGB_2012_RZ-55)
  // and has no w:t text. Import reads paragraph text only, and does not
  // transcribe a drawing, so the logo word never reaches originalBody.
  const header = `<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:drawing><wp:inline>
    <wp:docPr id="2" name="Grafik 2" descr="Herkules_Logo_RGB_2012_RZ-55"/>
  </wp:inline></w:drawing></w:r></w:p>
</w:hdr>`;
  assert.deepEqual(piecesFromWordXml(header), []);
  const packed = assembleOriginalBody({
    markdown: '**Visit Report**\n\nThe visit covered the grinders.',
    headerXmls: [header],
  });
  assert.equal(packed.originalBody.includes('Herkules'), false);
  assert.equal(packed.originalBody.includes('Herkules_Logo'), false);
  assert.equal(packed.originalBody.includes('Text recovered from the header'), false);
  assert.equal(packed.warnings.some((warning) => warning.code === 'header'), false);
  assert.equal(packed.originalBody.startsWith('**Visit Report**'), true);
});

test('the Guangxi Jingui stored original yields visit date 2026-11-04', () => {
  const fixturePath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../shared/fixtures/guangxi-jingui-original.md',
  );
  const before = readFileSync(fixturePath, 'utf8');
  const fields = letterheadMetaFields(before);
  assert.equal(fields.find((field) => field.key === 'dateOfVisit')?.value, '2026.11.04');
  assert.equal(fields.find((field) => field.key === 'letterDate')?.value, '2026.11.04');
  const meta = sourceMeta(before);
  assert.equal(meta.visitDate, '2026-11-04');
  assert.equal(meta.visitDateUnrecognized, false);
  assert.equal(meta.customerName, 'APP Guangxi Jingui Pulp & Paper Co., Ltd.');
  assert.notEqual(meta.visitDate, '2026-11-27');
  assert.match(before, /\| Date of Visit\s+\|\s+2026\.11\.04/);
  assert.match(before, /\|\s+Date\s+\|\s+2026\.11\.04/);
  assert.equal(readFileSync(fixturePath, 'utf8'), before);
});

// The reported import: letterhead Date of Visit is blank, the writing-date
// cell and the filename token are not the visit, and the prose says the
// visit happened on July 16th, 2026. 2026-11-27 is the day the form would
// otherwise stamp into the title.
const XI_HUA_BODY = [
  'Please select type of report',
  '',
  '| To | Boldoo Bao |  | Fax |  |',
  '| --- | --- | --- | --- | --- |',
  '| Company | Jiangsu Xihua New Energy Inc. |  | Date | November 27, 2026 |',
  '| Date of Visit |  |  | Quotation No. |  |',
  '',
  'Boldoo Bao conducted a general visit and exchange with Jiangsu Xihua New Energy Inc. in Wuxi on July 16th, 2026 following the customer\'s plan to enter diesel engine manufacturing and their contact via an agent.',
  '',
  'The preliminary milling machine enquiry references the Hudson machine. Submit the updated proposal by August 30th, 2026.',
  '',
  'VR 20260716 Jiangsu Xihua',
].join('\n');

const TODAY = '2026-11-27';

test('a body date of July 16th, 2026 fills the visit date when Date of Visit is unrecognized', () => {
  const meta = sourceMeta(XI_HUA_BODY);
  assert.equal(meta.visitDate, '2026-07-16');
  assert.equal(meta.customerName, 'Jiangsu Xihua New Energy Inc.');
  assert.notEqual(meta.visitDate, TODAY);
  const modelTitle = 'Jiangsu Xihua new milling machine enquiry exchange (2026-11-27)';
  const title = alignGeneratedTitleDate(modelTitle, meta.visitDate);
  assert.equal(title, 'Jiangsu Xihua new milling machine enquiry exchange (2026-07-16)');
  assert.doesNotMatch(title, /2026-11-27/);
  assert.doesNotMatch(title, /November 27/);
  assert.doesNotMatch(title, /20260716/);
  assert.match(XI_HUA_BODY, /July 16th, 2026/);
});

test('a generated title drops today when the body has no recognizable visit date', () => {
  const body = [
    'Please select type of report',
    '',
    '| Company | Jiangsu Xihua New Energy Inc. |  | Date | November 27, 2026 |',
    '| --- | --- | --- | --- | --- |',
    '| Date of Visit |  |  | Quotation No. |  |',
    '',
    'The discussion covered a new milling machine enquiry. No calendar day was written down.',
    '',
    'VR 20260716 Jiangsu Xihua',
  ].join('\n');
  // Writing-date cell, blank Date of Visit, and a filename token. None of
  // those is a visit date, and the prose does not date the visit either.
  assert.equal(sourceMeta(body).visitDate, null);
  assert.equal(sourceMeta(body).visitDateUnrecognized, false);
  assert.equal(sourceMeta('VR 20260716 Jiangsu Xihua\n\nNo date was written.').visitDate, null);
  assert.equal(parseSourceDate('20260716'), null);
  assert.equal(sourceMeta('Boldoo Bao conducted a general visit on 07/16/2026.').visitDate, null);
  const title = alignGeneratedTitleDate(
    'Jiangsu Xihua new milling machine enquiry exchange (2026-11-27)',
    '',
  );
  assert.equal(title, 'Jiangsu Xihua new milling machine enquiry exchange');
  assert.doesNotMatch(title, /2026-11-27|November 27|20260716/);
  assert.equal(
    alignGeneratedTitleDate('Jiangsu Xihua exchange (November 27, 2026)', ''),
    'Jiangsu Xihua exchange',
  );
  assert.equal(
    alignGeneratedTitleDate('Jiangsu Xihua exchange (20260716)', ''),
    'Jiangsu Xihua exchange',
  );
});

test('a narrative visit date ignores the writing date, a later deadline, and a second conflicting visit', () => {
  assert.equal(
    sourceMeta('The quotation was issued on June 2nd, 2026.\n\nNo visit was dated.').visitDate,
    null,
  );
  assert.equal(
    sourceMeta('During the visit, the customer said the order was placed on March 3rd, 2024.').visitDate,
    null,
  );
  assert.equal(
    sourceMeta('We visited the plant and the order was placed on March 3rd, 2024.').visitDate,
    null,
  );
  assert.equal(
    sourceMeta('On July 16th, 2026, Boldoo Bao conducted a general visit with Jiangsu Xihua in Wuxi.').visitDate,
    '2026-07-16',
  );
  assert.equal(
    sourceMeta('We visited the Wuxi plant on July 16th, 2026.\n\nWe visited the Nanjing workshop on August 2nd, 2026.').visitDate,
    null,
  );
  const labeled = [
    'Date of Visit: August 18, 2022',
    '',
    'Boldoo Bao conducted a general visit on July 16th, 2026.',
  ].join('\n');
  assert.equal(sourceMeta(labeled).visitDate, '2022-08-18');
  assert.equal(
    sourceMeta('Boldoo Bao 于2026年7月16日拜访了江苏锡华新能源。').visitDate,
    '2026-07-16',
  );
  assert.equal(
    sourceMeta('Boldoo Bao conducted a general visit on **July 16th, 2026**.').visitDate,
    '2026-07-16',
  );
  assert.equal(
    sourceMeta('Boldoo Bao conducted a general visit with Jiangsu Xihua New Energy Inc.\nin Wuxi on July\n16th, 2026 following the enquiry.').visitDate,
    '2026-07-16',
  );
  const grid = LETTERHEAD_GRID.replace('August 18, 2022', '               ');
  const gridBody = `${grid}\n\nBoldoo Bao conducted a general visit and exchange with Jiangsu Xihua New Energy Inc. in Wuxi on July 16th, 2026 following the customer's plan.`;
  assert.equal(sourceMeta(gridBody).visitDate, '2026-07-16');
  assert.notEqual(sourceMeta(gridBody).visitDate, '2022-08-19');
});

test('an ordinal Date of Visit fills the visit date and a bare ordinal Date does not', () => {
  const withVisit = [
    '+----------------+------------------+---+------+------------------+',
    '| Company        | Example Plant    |   | Date | Nov. 12th, 2026  |',
    '+----------------+------------------+---+------+------------------+',
    '| Date of Visit  | Nov. 14th, 2026  |   |      |                  |',
    '+----------------+------------------+---+------+------------------+',
  ].join('\n');
  const meta = sourceMeta(withVisit);
  assert.equal(meta.visitDate, '2026-11-14');
  assert.equal(meta.customerName, 'Example Plant');

  const wrapped = [
    '+---------+----------+---+------+------------------+',
    '| Company | Example  |   | Date | Nov. 12th, 2026  |',
    '|         | Plant    |   |      |                  |',
    '+---------+----------+---+------+------------------+',
    '| Date of | Nov.     |   |      |                  |',
    '| Visit   | 14th,    |   |      |                  |',
    '|         | 2026     |   |      |                  |',
    '+---------+----------+---+------+------------------+',
  ].join('\n');
  assert.equal(sourceMeta(wrapped).visitDate, '2026-11-14');
  assert.equal(sourceMeta(wrapped).customerName, 'Example Plant');

  const onlyLetterDate = [
    '+---------+------------------+',
    '| Date    | Nov. 12th, 2026  |',
    '+---------+------------------+',
    '| Company | Example Plant    |',
    '+---------+------------------+',
  ].join('\n');
  assert.equal(sourceMeta(onlyLetterDate).visitDate, null);
  assert.equal(sourceMeta(onlyLetterDate).customerName, 'Example Plant');
});

const HEADER_GRID = [
  'Telephone Call Report',
  '',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| To                 | A. Example           |     | Fax                | C. Example         |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| CC                 | B. Example           |     | Date               | August 19, 2022    |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Company            | Example Plant        |     | Phone              | 555-0100           |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Place / Country    | Baoji                |     | Industry           | Engines            |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Date of Visit      | August 18, 2022      |     | Quotation No.      |                    |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '| Machine / Type     | KC 130               |     |                    |                    |',
  '+--------------------+----------------------+-----+--------------------+--------------------+',
  '',
  'The call covered the project briefing.',
].join('\n');

test('import copies letterhead Report Header fields into content.meta', () => {
  const content = preservedContent({ originalBody: HEADER_GRID });
  assert.deepEqual(content.meta, {
    recipients: 'A. Example',
    cc: 'B. Example',
    location: 'Baoji',
    industry: 'Engines',
    machineType: 'KC 130',
    author: 'C. Example',
  });
  const draft = preservedDraft({ originalBody: HEADER_GRID, visitDate: '2022-08-18', customerName: 'Example Plant' });
  assert.deepEqual(draft.content.meta, content.meta);
  const dates = sourceMeta(HEADER_GRID);
  assert.equal(dates.visitDate, '2022-08-18');
  assert.equal(dates.customerName, 'Example Plant');
  assert.equal(content.meta.location, 'Baoji');
  assert.doesNotMatch(JSON.stringify(content.meta), /August 18, 2022|August 19, 2022|555-0100/);
});

test('import copies letterhead From into content.meta.author', () => {
  const body = [
    'Telephone Call Report',
    '',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| To                 | A. Example           |     | From               | Ada North          |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| CC                 | B. Example           |     | Date               | August 19, 2022    |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| Company            | Example Plant        |     | Phone              | 555-0100           |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| Place / Country    | Baoji                |     | Industry           | Engines            |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| Date of Visit      | August 18, 2022      |     | Quotation No.      |                    |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '| Machine / Type     | KC 130               |     | Fax                | 555-0199           |',
    '+--------------------+----------------------+-----+--------------------+--------------------+',
    '',
    'The call covered the project briefing.',
  ].join('\n');
  const content = preservedContent({ originalBody: body });
  assert.equal(content.meta.author, 'Ada North');
  assert.equal(content.meta.recipients, 'A. Example');
  assert.doesNotMatch(JSON.stringify(content.meta), /555-0199|555-0100|August 18, 2022|August 19, 2022/);
  const saved = preservedContent({ originalBody: body, meta: { author: 'Saved Author' } });
  assert.equal(saved.meta.author, 'Saved Author');
});

test('import leaves Report Header fields empty when the letterhead has none', () => {
  const content = preservedContent({ originalBody: 'The call covered the project briefing.' });
  assert.equal(content.meta, undefined);
});

test('a saved Report Header value is not replaced by the letterhead copy', () => {
  const content = preservedContent({
    originalBody: HEADER_GRID,
    meta: { recipients: 'Saved Name', industry: 'Already filed' },
  });
  assert.equal(content.meta.recipients, 'Saved Name');
  assert.equal(content.meta.industry, 'Already filed');
  assert.equal(content.meta.machineType, 'KC 130');
  assert.equal(content.meta.author, 'C. Example');
});

test('reprocess does not replace a preserved body the user has edited', () => {
  const edited = 'Edited body that must stay. X axis driven system is with problem';
  const update = reprocessPreservedFromRawNotes({
    rawNotes: 'Older import source',
    content: {
      bodySource: 'original',
      originalBody: edited,
      targets: [{ title: 'Follow the L/C terms', date: '2026-11-30' }],
    },
  });
  assert.equal(update.applied, false);
  assert.equal(update.reason, 'already-preserved');
  assert.equal(update.content.originalBody, edited);
  assert.equal(update.rawNotes, undefined);
});

test('caption and photo failures do not drop the body or invent a caption', async () => {
  const body = 'X axis driven system is with problem';
  const absent = await enrichPreservedPhotos(
    [{ name: 'a.jpg', buffer: Buffer.from('img') }],
    { geminiConfigured: false, captionImage: async () => 'should not run', writePhoto: async (photo) => ({ storedName: 'a.jpg', caption: photo.caption, kind: 'image' }) },
  );
  assert.equal(absent.photos[0].caption, '');
  assert.equal(absent.warnings[0].code, 'caption-unavailable');

  const rejected = await enrichPreservedPhotos(
    [{ name: 'a.jpg' }],
    { geminiConfigured: true, captionImage: async () => { throw new Error('timeout'); }, writePhoto: async (photo) => ({ storedName: 'a.jpg', caption: photo.caption }) },
  );
  assert.equal(rejected.photos[0].caption, '');
  assert.equal(rejected.warnings[0].code, 'caption-failed');

  const stored = await enrichPreservedPhotos(
    [{ name: 'a.jpg' }],
    { geminiConfigured: true, captionImage: async () => { throw new Error('rejected'); }, writePhoto: async () => { throw new Error('disk'); } },
  );
  assert.equal(stored.photos.length, 0);
  assert.ok(stored.warnings.some((warning) => warning.code === 'photo-not-stored'));
  assert.equal(preservedDraft({ originalBody: body, warnings: stored.warnings, summaryError: 'down', targetsError: 'down' }).content.originalBody, body);
});

test('another report cannot claim this report\'s original Word file', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vr-own-'));
  const storedName = '11111111-1111-4111-8111-111111111111.docx';
  try {
    await writeFile(path.join(root, storedName), 'docx-bytes');
    const owner = { id: 1, attachments: [{ name: 'visit.docx', kind: 'document', storedName }] };
    const taken = storedNamesOwnedByOthers([owner], 2);
    assert.equal(taken.has(storedName), true);
    assert.equal(retainSavableAttachments(
      [{ name: 'visit.docx', kind: 'document', storedName }],
      { storageRoot: root, takenNames: taken, ownedNames: [] },
    ), null);
    const kept = retainSavableAttachments(
      [{ name: 'visit.docx', kind: 'document', storedName }],
      { storageRoot: root, takenNames: taken, ownedNames: [storedName] },
    );
    assert.equal(kept[0].kind, 'document');
    assert.equal(kept[0].storedName, storedName);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  const route = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/routes/visitReports.js'), 'utf8');
  const save = route.slice(route.indexOf('router.put'), route.indexOf('router.get(\'/:id/attachments'));
  assert.match(save, /storedAttachmentNames\(existing\.attachments\)/);
  assert.doesNotMatch(save, /imageAttachments\(existing\.attachments\)\.map/);
  const importer = route.slice(route.indexOf('async function respondPreservedImport'), route.indexOf('router.post(\'/generate\''));
  assert.doesNotMatch(importer, /status\(503\)/);
  assert.match(importer, /applyOriginalCaptions\(gathered\.fresh, packed\.originalBody\)/);
  assert.match(importer, /enrichPreservedPhotos\(captionedFresh/);
  assert.match(importer, /sourceMeta\(packed\.originalBody\)/);
  assert.match(importer, /visitDate: recognizedVisitDate/);
  assert.match(importer, /visitDateUnrecognized: meta\.visitDateUnrecognized/);
  assert.doesNotMatch(importer, /meta\.visitDate\s*\|\|\s*visitDate/);
});

test('a stored Word file stays a document, not a photo', () => {
  const doc = sanitizeAttachment({
    name: 'visit.docx',
    kind: 'document',
    storedName: '11111111-1111-1111-1111-111111111111.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  assert.equal(doc.kind, 'document');
  assert.match(doc.storedName, /\.docx$/);
});

test('pandoc keeps paragraphs, and a text box the converter drops is still retained', async (t) => {
  try {
    await execFileAsync('pandoc', ['-v']);
  } catch {
    t.skip('pandoc is not installed');
    return;
  }
  const buffer = sourceDocx();
  const dir = await mkdtemp(path.join(tmpdir(), 'vr-src-'));
  try {
    const inPath = path.join(dir, 'in.docx');
    const outPath = path.join(dir, 'out.md');
    await writeFile(inPath, buffer);
    await execFileAsync('pandoc', [inPath, '-f', 'docx', '-t', 'markdown-raw_html-native_divs-native_spans', '--wrap=none', '-o', outPath]);
    const markdown = await readFile(outPath, 'utf8');
    const packed = assembleFromDocx(buffer, markdown);
    for (const phrase of PHRASES) {
      assert.match(packed.originalBody, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    assert.match(packed.originalBody, /客户对非关键工件的安排保持原文/);
    assert.ok(packed.originalBody.length > 8000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('titleFromSource strips pandoc emphasis from the first substantial line', () => {
  assert.equal(titleFromSource('**Telephone Call Report**\n\nThe call covered the project briefing.'), 'Telephone Call Report');
  assert.equal(titleFromSource('# **Telephone Call Report**\n\nBody of the note'), 'Telephone Call Report');
  assert.equal(titleFromSource('Northline visit\n\nShop floor notes'), 'Northline visit');
});

test('titleFromSource skips Word-template leftovers and does not use a body paragraph as the title', () => {
  assert.equal(titleFromSource('Please select type of report\n\nThe plant is adding two grinders and wants a single supplier.'), null);
  assert.equal(titleFromSource('# Please select type of report\n\nThe plant is adding two grinders.'), null);
  assert.equal(titleFromSource('# Please select type of report.\n\nThe plant is adding two grinders.'), null);
  assert.equal(titleFromSource('**Please select type of report:**\n\nThe plant is adding two grinders.'), null);
  assert.equal(titleFromSource('Visit Report\n\nShop floor notes from the walk-through.'), null);
  assert.equal(titleFromSource('拜访报告\n\n客户计划增加两台磨床。'), null);
  assert.equal(
    titleFromSource('Please select type of report\n\n# Northline grinders reference visit\n\nThe plant is adding two grinders.'),
    'Northline grinders reference visit',
  );
  assert.equal(
    titleFromSource('**Please select type of report**\n\n# Trip Report\n\nThe shop reported a drive problem.'),
    'Trip Report',
  );
  assert.equal(
    titleFromSource('Please select type of report:\n\nService Report\n\nNotes from the call.'),
    'Service Report',
  );
});

test('assembleOriginalBody drops the unselected report-type line and does not recover it', () => {
  const markdown = [
    '**Please select type of report**',
    '',
    'PLEASE SELECT TYPE OF REPORT:',
    '',
    'Trip Report',
    '',
    'The shop reported a drive problem.',
    '',
    'Service Report',
    '',
    'They left the dropdown on Please select type of report.',
    '',
    '**Visit Report**',
  ].join('\n');
  const documentXml = [
    '<w:document><w:body>',
    '<w:p><w:r><w:t>Please select type of report</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>The shop reported a drive problem.</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>A text box note that pandoc missed entirely.</w:t></w:r></w:p>',
    '</w:body></w:document>',
  ].join('');
  const packed = assembleOriginalBody({ markdown, documentXml });
  assert.equal((packed.originalBody.match(/Please select type of report/gi) || []).length, 1);
  assert.match(packed.originalBody, /They left the dropdown on Please select type of report\./);
  assert.ok(packed.originalBody.indexOf('Trip Report') < packed.originalBody.indexOf('Please select type of report'));
  assert.match(packed.originalBody, /^Trip Report$/m);
  assert.match(packed.originalBody, /^Service Report$/m);
  assert.match(packed.originalBody, /^\*\*Visit Report\*\*$/m);
  assert.match(packed.originalBody, /The shop reported a drive problem/);
  assert.match(packed.originalBody, /A text box note that pandoc missed entirely/);
  assert.equal(packed.warnings.filter((warning) => warning.code === 'body-gap').length, 1);

  const fromXmlOnly = assembleOriginalBody({
    markdown: 'The shop reported a drive problem.',
    documentXml: '<w:document><w:body><w:p><w:r><w:t>Please select type of report:</w:t></w:r></w:p></w:body></w:document>',
  });
  assert.equal(fromXmlOnly.originalBody, 'The shop reported a drive problem.');
  assert.equal(fromXmlOnly.warnings.length, 0);

  const visit = assembleOriginalBody({ markdown: '**Visit Report**\n\nThe shop reported a drive problem.' });
  assert.match(visit.originalBody, /\*\*Visit Report\*\*/);
  assert.doesNotMatch(visit.originalBody, /Please select type of report/i);
});

test('Word export omits the unselected report-type line and keeps real headings', () => {
  const md = reportToMarkdown({
    title: 'Please select type of report',
    content: {
      bodySource: 'original',
      originalBody: [
        '**Please select type of report**',
        '',
        'Trip Report',
        '',
        'The shop reported a drive problem.',
        '',
        'Service Report',
      ].join('\n'),
    },
  });
  assert.doesNotMatch(md, /Please select type of report/i);
  assert.match(md, /^# Visit Report$/m);
  assert.match(md, /Trip Report/);
  assert.match(md, /Service Report/);
  assert.match(md, /The shop reported a drive problem/);
});

test('export keeps body emphasis marks and writes a clean title heading', () => {
  const body = [
    '**[Project briefing:]{.underline}**',
    '',
    'The parent company is ***Example Power Research Institute Co., Ltd.***, a research unit.',
    '',
    '[]',
    '',
    '[] []',
  ].join('\n');
  const md = reportToMarkdown({
    title: '**Telephone Call Report**',
    content: { bodySource: 'original', originalBody: body },
  });
  assert.match(md, /^# Telephone Call Report/m);
  assert.doesNotMatch(md, /^# \*\*Telephone Call Report\*\*/m);
  assert.match(md, /\*\*\[Project briefing:\]\{\.underline\}\*\*/);
  assert.match(md, /\*\*\*Example Power Research Institute Co\., Ltd\.\*\*\*/);
});

const MILLING = 'milling carriage recently painted with orange, as a standard request of Dongfang';
const GANTRY = 'One gantry type milling machine with 5x18m table, from Wuhan Heavy';

test('Word import uses the caption under a photo and still drafts one when there is none', async () => {
  const body = [
    'This is refernce visit on our machine requested by COSCO Yangzhou project team. (11.0396).',
    '',
    '![](media/image1.png){width="6.495833333333334in" height="3.934722222222222in"}',
    '',
    `*(${MILLING})*`,
    '',
    'Visits of several other machines in the shop.',
    '',
    '![](media/image2.png){width="6.2in" height="4.1in"}',
    '',
    `(${GANTRY})`,
    '',
    '![](media/image3.png){width="6in" height="4in"}',
    '',
    'The bed was open for inspection.',
  ].join('\n');
  const snapshot = body;
  const photos = [
    { name: 'image1.png', originalCaption: 'XML caption that must not replace the body line' },
    { name: 'image2.png', originalCaption: 'XML caption for the gantry' },
    { name: 'image3.png' },
    { name: 'media/image9.png', originalCaption: '主轴箱待检' },
  ];
  const applied = applyOriginalCaptions(photos, body);
  assert.equal(body, snapshot);
  assert.equal(applied[0].originalCaption, MILLING);
  assert.equal(applied[1].originalCaption, GANTRY);
  assert.equal(applied[2].originalCaption, undefined);
  assert.equal(applied[3].originalCaption, '主轴箱待检');
  assert.equal(applied[0].name, 'image1.png');

  const calls = [];
  const drafted = await enrichPreservedPhotos(applied, {
    geminiConfigured: true,
    captionImage: async (photo) => {
      calls.push(photo.name);
      return `AI draft for ${photo.name}`;
    },
    writePhoto: async (photo) => ({
      name: photo.name,
      storedName: photo.name,
      kind: 'image',
      caption: photo.caption,
      originalCaption: photo.originalCaption,
    }),
  });
  assert.deepEqual(calls, ['image3.png']);
  assert.equal(drafted.photos[0].caption, MILLING);
  assert.equal(drafted.photos[1].caption, GANTRY);
  assert.equal(drafted.photos[1].caption.includes('5×'), false);
  assert.equal(drafted.photos[2].caption, 'AI draft for image3.png');
  assert.equal(drafted.photos[3].caption, '主轴箱待检');
  assert.equal(drafted.warnings.length, 0);
  assert.equal(body, snapshot);

  let blocked = false;
  const offline = await enrichPreservedPhotos(applied, {
    geminiConfigured: false,
    captionImage: async () => { blocked = true; return 'should not run'; },
    writePhoto: async (photo) => ({ storedName: photo.name, caption: photo.caption }),
  });
  assert.equal(blocked, false);
  assert.equal(offline.photos[0].caption, MILLING);
  assert.equal(offline.photos[2].caption, '');
  assert.equal(offline.warnings.length, 1);
  assert.equal(offline.warnings[0].code, 'caption-unavailable');
  assert.equal(offline.warnings[0].count, 1);

  const failed = await enrichPreservedPhotos(
    [{ name: 'image1.png', originalCaption: MILLING }, { name: 'image3.png' }],
    {
      geminiConfigured: true,
      captionImage: async () => { throw new Error('timeout'); },
      writePhoto: async (photo) => ({ storedName: photo.name, caption: photo.caption }),
    },
  );
  assert.equal(failed.photos[0].caption, MILLING);
  assert.equal(failed.photos[1].caption, '');
  assert.equal(failed.warnings.length, 1);
  assert.equal(failed.warnings[0].code, 'caption-failed');
});
