import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  extractContractFile, extractComments, extractDocx, extractPdf, extractSimplePdfText, pdfUsesCid, xmlToText,
} from '../src/services/contractCompare/extract.js';
import { analyzeContract, normalizeAmount, paymentArithmetic } from '../src/services/contractCompare/facts.js';

function zip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const data = Buffer.from(file.data);
    const comp = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localBuf = Buffer.concat([local, name, comp]);
    chunks.push(localBuf);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cen, name]));
    offset += localBuf.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function docxWithComment() {
  const document = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="${W}"><w:body>
  <w:p><w:r><w:t>Contract No. HT-TEST-260101-001</w:t></w:r></w:p>
  <w:p><w:r><w:t xml:space="preserve">body EUR 100 and 质保期</w:t></w:r></w:p>
  <w:del><w:r><w:delText>DELETED-SECRET</w:delText></w:r></w:del>
</w:body></w:document>`;
  const comments = `<?xml version="1.0" encoding="UTF-8"?>
<w:comments xmlns:w="${W}">
  <w:comment w:id="1" w:author="Ann" w:date="2026-01-01T00:00:00Z">
    <w:p><w:r><w:t>NEGOTIATION-NOTE-XYZ please cut the price</w:t></w:r></w:p>
  </w:comment>
  <w:comment w:id="2" w:author="Bo" w:date="2026-01-02T00:00:00Z">
    <w:p><w:r><w:t>批注只谈预付款保函，不是正文</w:t></w:r></w:p>
  </w:comment>
</w:comments>`;
  return zip([
    { name: 'word/document.xml', data: document },
    { name: 'word/comments.xml', data: comments },
  ]);
}

function minimalPdf(text) {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body));
    body += obj;
  }
  const xrefAt = Buffer.byteLength(body);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  body += `${xref}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  return Buffer.from(body, 'latin1');
}

test('Word comments stay out of the contract body', () => {
  const { text, comments } = extractDocx(docxWithComment());
  assert.match(text, /HT-TEST-260101-001/);
  assert.match(text, /质保期/);
  assert.equal(text.includes('NEGOTIATION-NOTE-XYZ'), false);
  assert.equal(text.includes('批注只谈预付款保函'), false);
  assert.equal(text.includes('DELETED-SECRET'), false);
  assert.equal(comments.length, 2);
  assert.equal(comments[0].author, 'Ann');
  assert.match(comments[0].text, /NEGOTIATION-NOTE-XYZ/);
  assert.match(comments[1].text, /预付款保函/);
});

test('comment text is not appended when the file is extracted by name', async () => {
  const file = await extractContractFile({ filename: 'draft.docx', buffer: docxWithComment() });
  assert.equal(file.kind, 'docx');
  assert.equal(file.comments.length, 2);
  assert.equal(file.text.includes('NEGOTIATION-NOTE-XYZ'), false);
  const facts = analyzeContract(file);
  assert.equal(facts.contractNo, 'HT-TEST-260101-001');
  assert.equal(facts.commentCount, 2);
});

test('xml text keeps paragraph breaks and skips deletions', () => {
  const xml = '<w:p><w:r><w:t>One</w:t></w:r></w:p><w:del><w:r><w:delText>Gone</w:delText></w:r></w:del><w:p><w:r><w:t>Two</w:t></w:r></w:p>';
  const text = xmlToText(xml);
  assert.match(text, /One\nTwo/);
  assert.equal(text.includes('Gone'), false);
});

test('comments parser returns an empty list when the part has no notes', () => {
  assert.deepEqual(extractComments('<w:comments></w:comments>'), []);
});

// A one-page Identity-H CID font with a ToUnicode map and no literal Tj text.
// The simple extractor cannot see the Chinese. LibreOffice can.
function cidPdf() {
  const content = Buffer.from('BT /F1 18 Tf 72 700 Td <000100020003> Tj ET\n', 'latin1');
  const cmap = Buffer.from(`/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
3 beginbfchar
<0001> <8D28>
<0002> <4FDD>
<0003> <671F>
endbfchar
endcmap
CMapName currentdict /CMap defineresource pop
end
end
`, 'latin1');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${content.length} >> stream\n${content.toString('latin1')}endstream\nendobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type0 /BaseFont /SimSun /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >> endobj\n',
    '6 0 obj << /Type /Font /Subtype /CIDFontType2 /BaseFont /SimSun /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /DW 1000 /CIDToGIDMap /Identity >> endobj\n',
    `7 0 obj << /Length ${cmap.length} >> stream\n${cmap.toString('latin1')}endstream\nendobj\n`,
    '8 0 obj << /Type /FontDescriptor /FontName /SimSun /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 >> endobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body));
    body += obj;
  }
  const xrefAt = Buffer.byteLength(body);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  body += `${xref}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  return Buffer.from(body, 'latin1');
}

test('a CID Identity-H PDF is read by LibreOffice, not by the literal-string fallback', async () => {
  const buffer = cidPdf();
  assert.equal(pdfUsesCid(buffer), true);
  assert.equal(extractSimplePdfText(buffer).includes('质保期'), false);
  const realExec = promisify(execFile);
  const file = await extractPdf(buffer, {
    prefer: 'soffice',
    execFile: (cmd, args, opts) => {
      if (cmd === 'pdftotext' || cmd === 'pdfinfo') {
        const err = new Error('not found');
        err.code = 'ENOENT';
        throw err;
      }
      return realExec(cmd, args, opts);
    },
  });
  assert.equal(file.extractor, 'soffice');
  assert.match(file.text, /质保期/);
  assert.equal(file.pageCount, 1);
});

test('PDF text extraction reads the text layer', async () => {
  const file = await extractContractFile({
    filename: 'later.pdf',
    buffer: minimalPdf('Contract HT-TEST-260202-002 EUR 1000'),
  });
  assert.equal(file.kind, 'pdf');
  assert.deepEqual(file.comments, []);
  assert.match(file.text, /HT-TEST-260202-002/);
  assert.match(file.text, /EUR 1000/);
});

test('a final-acceptance deadline that disagrees with itself is flagged', () => {
  const facts = analyzeContract({
    filename: 'draft.docx',
    kind: 'docx',
    text: '因不可归责于卖方的原因，未能在提单日期后8个月内签署最终验收证书。 could not be signed within 12 months after date of B/L. Final Acceptance.',
    comments: [],
    pageCount: null,
  });
  assert.deepEqual(facts.fac.zhMonths, [8]);
  assert.deepEqual(facts.fac.enMonths, [12]);
  assert.equal(facts.fac.conflict, true);
  const agreed = analyzeContract({
    filename: 'later.pdf',
    kind: 'pdf',
    text: '未能在提单日期后12个月内签署最终验收证书。 within 12 months after date of B/L. Final Acceptance. 信用证有效期至提单日期后14个月。',
    comments: [],
    pageCount: 54,
  });
  assert.equal(agreed.fac.conflict, false);
});

test('grouped euro amounts keep their thousands', () => {
  assert.equal(normalizeAmount('2,020,000.--'), 2020000);
  assert.equal(normalizeAmount('30.000,00'), 30000);
  assert.equal(normalizeAmount('30.000'), 30000);
  assert.equal(normalizeAmount('EUR 30,000'.replace('EUR ', '')), 30000);
});

test('a mistyped installment is not treated as the contract total', () => {
  const text = [
    'Total Contract Price EUR 2,020,000.--',
    '20% of the Total Contract Price, i.e., EUR 4,040,000.--',
    '70% of the Total Contract Price, i.e., EUR 1,414,000.--',
    '10% of the Total Contract Price, i.e., EUR 202,000.--',
    'CIF 广州南沙港',
    'The total liquidated damages under clause 9.7 will not exceed 6% of the Total Contract Price.',
    'The total amount under clause 9.10 shall be limited to a maximum 10% of the Total Contract Price.',
  ].join('\n');
  const facts = analyzeContract({
    filename: 'later.pdf', kind: 'pdf', text, comments: [], pageCount: 54,
  });
  assert.equal(facts.contractNo, null);
  assert.equal(facts.totalAmount, 2020000);
  assert.equal(facts.arithmetic.length, 1);
  assert.equal(facts.arithmetic[0].percent, 20);
  assert.equal(facts.arithmetic[0].printed, 4040000);
  assert.equal(facts.arithmetic[0].expected, 404000);
  assert.deepEqual(paymentArithmetic(2020000, [{ percent: 70, amount: 1414000 }, { percent: 10, amount: 202000 }]), []);
  assert.deepEqual(facts.ports.zh, ['南沙']);
  assert.equal(facts.ld.clause97, 6);
  assert.equal(facts.ld.clause910, 10);
});
