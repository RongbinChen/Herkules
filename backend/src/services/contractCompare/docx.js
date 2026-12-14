// Word layout for the comparison report. The measurements follow
// comparison-report-build.py: A4, 20 mm margins, Calibri + Noto Sans CJK SC,
// the heading colours, the table widths, the quote bar, and a centered
// "Page X of Y" footer. PDF is produced by handing this file to LibreOffice,
// so there is one layout, not a second one.
import { crc32, deflateRawSync } from 'node:zlib';

const LATIN = 'Calibri';
const EA = 'Noto Sans CJK SC';
const MONO = 'Consolas';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const twip = (mm) => Math.round((mm * 1440) / 25.4);
const CONTENT_MM = 170;

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Same inline rules as the Python builder, including the "***" literal so a
// redacted price is not read as bold markers.
export function parseInline(s, bold = false, italic = false) {
  const out = [];
  let i = 0;
  let buf = '';
  const flush = () => {
    if (buf) { out.push({ text: buf, bold, italic, code: false }); buf = ''; }
  };
  while (i < s.length) {
    const c = s[i];
    if (c === '`') {
      const j = s.indexOf('`', i + 1);
      if (j > i) {
        flush();
        out.push({ text: s.slice(i + 1, j), bold, italic, code: true });
        i = j + 1;
        continue;
      }
    }
    if (s.startsWith('***', i)) { buf += '***'; i += 3; continue; }
    if (s.startsWith('**', i)) {
      const j = s.indexOf('**', i + 2);
      if (j > i + 1 && !bold) {
        flush();
        out.push(...parseInline(s.slice(i + 2, j), true, italic));
        i = j + 2;
        continue;
      }
    }
    if (c === '*' && i + 1 < s.length && s[i + 1] !== ' ' && !italic) {
      const rest = s.slice(i + 1);
      const m = /\*(?!\*)/.exec(rest);
      if (m) {
        const j = i + 1 + m.index;
        if (j > i + 1 && s[j - 1] !== ' ') {
          flush();
          out.push(...parseInline(s.slice(i + 1, j), bold, true));
          i = j + 1;
          continue;
        }
      }
    }
    buf += c;
    i += 1;
  }
  flush();
  return out;
}

function splitRow(line) {
  const s = line.trim();
  return s.slice(1, -1).split('|').map((c) => c.trim());
}

function isSeparator(line) {
  return /^\|[-| :]+$/.test(line.trim());
}

function isBlankRow(cells, width) {
  if (cells.length < width) return true;
  return cells.slice(1).every((c) => !String(c).trim());
}

function sameRow(a, b) {
  return a.join('|') === b.join('|');
}

// Drop a short leftover row ("| 3.4 |") and a header that shows up again after
// a blank line. Adjacent tables that share a header become one table.
export function parseMarkdownBlocks(markdown) {
  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  let firstH1 = true;
  while (i < lines.length) {
    const raw = lines[i];
    const s = raw.trim();
    if (!s) { i += 1; continue; }
    if (s === '---') { blocks.push({ type: 'hr' }); i += 1; continue; }
    const heading = /^(#{1,3}) (.*)$/.exec(s);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2];
      if (level === 1 && firstH1) {
        blocks.push({ type: 'title', text });
        firstH1 = false;
      } else {
        blocks.push({ type: `h${level}`, text });
      }
      i += 1;
      continue;
    }
    if (s.startsWith('|')) {
      const rows = [];
      while (i < lines.length && (lines[i].trim() === '' || lines[i].trim().startsWith('|'))) {
        if (lines[i].trim() === '') {
          let k = i + 1;
          while (k < lines.length && lines[k].trim() === '') k += 1;
          if (k < lines.length && lines[k].trim().startsWith('|')) { i = k; continue; }
          break;
        }
        if (!isSeparator(lines[i])) rows.push(splitRow(lines[i]));
        i += 1;
      }
      const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
      const header = rows[0] || [];
      const data = [];
      for (const row of rows) {
        if (isBlankRow(row, width)) continue;
        if (data.length && sameRow(row, header)) continue;
        if (!data.length && rows.indexOf(row) > 0 && sameRow(row, header)) continue;
        while (row.length < width) row.push('');
        data.push(row.slice(0, width));
      }
      // A second header can be the first row of a continuation table. If this
      // table's header equals the previous table's header, append data only.
      const prev = blocks[blocks.length - 1];
      if (prev?.type === 'table' && data.length > 1 && sameRow(data[0], prev.rows[0])) {
        for (const row of data.slice(1)) {
          if (!sameRow(row, prev.rows[0]) && !isBlankRow(row, prev.rows[0].length)) prev.rows.push(row);
        }
      } else if (data.length) {
        blocks.push({ type: 'table', rows: data });
      }
      continue;
    }
    const quote = /^(?:> ?|(?: {4})> ?)(.*)$/.exec(raw.trimEnd());
    if (quote && (raw.startsWith('>') || raw.startsWith('    >'))) {
      blocks.push({ type: 'quote', text: quote[1] });
      i += 1;
      continue;
    }
    const bullet = /^( *)([-*]) +(.*)$/.exec(raw.trimEnd());
    if (bullet) {
      blocks.push({ type: 'ul', level: Math.floor(bullet[1].length / 4), text: bullet[3] });
      i += 1;
      continue;
    }
    const ordered = /^(\d+)\. +(.*)$/.exec(s);
    if (ordered) {
      blocks.push({ type: 'ol', n: ordered[1], text: ordered[2] });
      i += 1;
      continue;
    }
    blocks.push({ type: 'p', text: s });
    i += 1;
  }
  return blocks;
}

function rPr({ sizePt, bold = false, italic = false, code = false, color = null }) {
  const font = code ? MONO : LATIN;
  const size = String(Math.round((code ? 9.5 : sizePt) * 2));
  const colorXml = color ? `<w:color w:val="${color}"/>` : '';
  return `<w:rPr>`
    + `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${EA}"/>`
    + (bold ? '<w:b/><w:bCs/>' : '')
    + (italic ? '<w:i/><w:iCs/>' : '')
    + colorXml
    + `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`
    + `</w:rPr>`;
}

function runsXml(text, sizePt, { bold = false, color = null } = {}) {
  const pieces = parseInline(text);
  if (!pieces.length) {
    return `<w:r>${rPr({ sizePt, bold, color })}<w:t></w:t></w:r>`;
  }
  return pieces.map((p) => (
    `<w:r>${rPr({ sizePt, bold: bold || p.bold, italic: p.italic, code: p.code, color })}`
    + `<w:t xml:space="preserve">${esc(p.text)}</w:t></w:r>`
  )).join('');
}

function paragraph({
  text = '', sizePt = 10.5, style = null, before = 0, after = 4, line = 264,
  bold = false, color = null, keepNext = false, align = null,
  leftMm = 0, hangingMm = 0, quote = false, bottom = false, marker = '',
}) {
  const pPr = [];
  if (style) pPr.push(`<w:pStyle w:val="${style}"/>`);
  if (keepNext) pPr.push('<w:keepNext/>');
  if (quote || bottom) {
    const borders = [];
    if (quote) borders.push('<w:left w:val="single" w:sz="12" w:space="14" w:color="8EAADB"/>');
    if (bottom) borders.push('<w:bottom w:val="single" w:sz="6" w:space="1" w:color="A6A6A6"/>');
    pPr.push(`<w:pBdr>${borders.join('')}</w:pBdr>`);
  }
  if (quote) pPr.push('<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>');
  if (hangingMm) {
    pPr.push(`<w:tabs><w:tab w:val="left" w:pos="${twip(leftMm)}"/></w:tabs>`);
  }
  const spacingBefore = quote ? 40 : Math.round(before * 20);
  const spacingAfter = quote ? 40 : Math.round(after * 20);
  pPr.push(`<w:spacing w:before="${spacingBefore}" w:after="${spacingAfter}" w:line="${quote ? 240 : line}" w:lineRule="auto"/>`);
  if (leftMm || hangingMm) {
    pPr.push(`<w:ind w:left="${twip(leftMm)}" w:hanging="${twip(hangingMm)}"/>`);
  } else if (quote) {
    // The bar sits on the indent. Extra left space keeps the first glyph off the bar.
    pPr.push(`<w:ind w:left="${twip(18)}" w:right="${twip(4)}"/>`);
  }
  if (align) pPr.push(`<w:jc w:val="${align}"/>`);
  const markerRun = marker
    ? `<w:r>${rPr({ sizePt })}${`<w:t xml:space="preserve">${esc(marker)}</w:t>`}</w:r>`
    : '';
  return `<w:p><w:pPr>${pPr.join('')}</w:pPr>${markerRun}${runsXml(text, sizePt, { bold, color })}</w:p>`;
}

const WIDTHS = {
  3: [0.22, 0.39, 0.39],
  5: [0.06, 0.15, 0.265, 0.265, 0.26],
};

function tableXml(rows) {
  const ncol = rows[0].length;
  const ratios = WIDTHS[ncol] || Array.from({ length: ncol }, () => 1 / ncol);
  const total = twip(CONTENT_MM);
  const widths = ratios.map((r) => Math.round(total * r));
  const drift = total - widths.reduce((a, b) => a + b, 0);
  widths[widths.length - 1] += drift;
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((edge) => `<w:${edge} w:val="single" w:sz="4" w:space="0" w:color="808080"/>`)
    .join('');
  const grid = widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');
  const body = rows.map((row, ri) => {
    const trPr = `<w:trPr><w:cantSplit/>${ri === 0 ? '<w:tblHeader/>' : ''}</w:trPr>`;
    const cells = row.map((txt, ci) => {
      const shd = ri === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/>' : '';
      const p = paragraph({ text: txt, sizePt: 9, before: 0, after: 0, line: 252, bold: ri === 0 });
      return `<w:tc><w:tcPr><w:tcW w:w="${widths[ci]}" w:type="dxa"/>${shd}<w:vAlign w:val="top"/></w:tcPr>${p}</w:tc>`;
    }).join('');
    return `<w:tr>${trPr}${cells}</w:tr>`;
  }).join('');
  const mar = ['top', 'left', 'bottom', 'right'].map((side, idx) => {
    const w = idx % 2 === 0 ? 40 : 80;
    return `<w:${side} w:w="${w}" w:type="dxa"/>`;
  }).join('');
  return `<w:tbl>`
    + `<w:tblPr>`
    + `<w:tblW w:w="${total}" w:type="dxa"/>`
    + `<w:jc w:val="center"/>`
    + `<w:tblBorders>${borders}</w:tblBorders>`
    + `<w:tblLayout w:type="fixed"/>`
    + `<w:tblCellMar>${mar}</w:tblCellMar>`
    + `</w:tblPr>`
    + `<w:tblGrid>${grid}</w:tblGrid>`
    + body
    + `</w:tbl>`
    + paragraph({ text: '', sizePt: 4, before: 0, after: 0, line: 240 });
}

const HEADING_LOOK = {
  title: { size: 20, color: '1F3864', before: 0, style: 'Title' },
  h1: { size: 16, color: '1F3864', before: 14, style: 'Heading1' },
  h2: { size: 13, color: '2E5496', before: 12, style: 'Heading2' },
  h3: { size: 11.5, color: '2E5496', before: 10, style: 'Heading3' },
};

function blocksToDocument(blocks) {
  const parts = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type === 'hr') continue;
    const bottom = blocks[i + 1]?.type === 'hr';
    if (block.type === 'table') {
      parts.push(tableXml(block.rows));
      continue;
    }
    if (block.type === 'quote') {
      parts.push(paragraph({ text: block.text, sizePt: 10.5, quote: true, bottom }));
      continue;
    }
    if (block.type === 'ul' || block.type === 'ol') {
      const level = block.type === 'ul' ? block.level : 0;
      const hang = block.type === 'ol' ? 7 : 6;
      const left = 6 + 8 * level + hang;
      const marker = block.type === 'ul' ? `${level === 0 ? '•' : '◦'}\t` : `${block.n}.\t`;
      const keepNext = block.text.trim().endsWith(':');
      parts.push(paragraph({
        text: block.text, sizePt: 10.5, leftMm: left, hangingMm: hang, marker, after: 3, keepNext, bottom,
      }));
      continue;
    }
    const look = HEADING_LOOK[block.type];
    if (look) {
      parts.push(paragraph({
        text: block.text,
        sizePt: look.size,
        style: look.style,
        before: look.before,
        after: 6,
        bold: true,
        color: look.color,
        keepNext: true,
        bottom,
      }));
      continue;
    }
    parts.push(paragraph({ text: block.text, sizePt: 10.5, bottom }));
  }
  const sect = `<w:sectPr>`
    + `<w:footerReference w:type="default" r:id="rIdFooter"/>`
    + `<w:pgSz w:w="${twip(210)}" w:h="${twip(297)}"/>`
    + `<w:pgMar w:top="${twip(20)}" w:right="${twip(20)}" w:bottom="${twip(20)}" w:left="${twip(20)}" w:header="${twip(12)}" w:footer="${twip(10)}" w:gutter="0"/>`
    + `</w:sectPr>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<w:body>${parts.join('')}${sect}</w:body></w:document>`;
}

function footerXml() {
  const run = (inner, extra = '') => `<w:r>${rPr({ sizePt: 9 })}${extra}${inner}</w:r>`;
  const field = (instr) => [
    run('<w:fldChar w:fldCharType="begin"/>'),
    run(`<w:instrText xml:space="preserve">${instr}</w:instrText>`),
    run('<w:fldChar w:fldCharType="end"/>'),
  ].join('');
  const p = `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>`
    + `${run('<w:t xml:space="preserve">Page </w:t>')}${field(' PAGE ')}`
    + `${run('<w:t xml:space="preserve"> of </w:t>')}${field(' NUMPAGES ')}`
    + `</w:p>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:ftr xmlns:w="${W}">${p}</w:ftr>`;
}

function stylesXml() {
  const style = (id, name, sizePt, color, before) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>`
    + `<w:rPr><w:rFonts w:ascii="${LATIN}" w:hAnsi="${LATIN}" w:cs="${LATIN}" w:eastAsia="${EA}"/>`
    + `<w:b/><w:color w:val="${color}"/><w:sz w:val="${Math.round(sizePt * 2)}"/><w:szCs w:val="${Math.round(sizePt * 2)}"/></w:rPr>`
    + `<w:pPr><w:keepNext/><w:spacing w:before="${Math.round(before * 20)}" w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:style>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:styles xmlns:w="${W}">`
    + `<w:docDefaults><w:rPrDefault><w:rPr>`
    + `<w:rFonts w:ascii="${LATIN}" w:hAnsi="${LATIN}" w:cs="${LATIN}" w:eastAsia="${EA}"/>`
    + `<w:sz w:val="21"/><w:szCs w:val="21"/>`
    + `</w:rPr></w:rPrDefault>`
    + `<w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>`
    + `<w:rPr><w:rFonts w:ascii="${LATIN}" w:hAnsi="${LATIN}" w:cs="${LATIN}" w:eastAsia="${EA}"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>`
    + `<w:pPr><w:spacing w:after="80" w:line="264" w:lineRule="auto"/></w:pPr></w:style>`
    + style('Title', 'Title', 20, '1F3864', 0)
    + style('Heading1', 'heading 1', 16, '1F3864', 14)
    + style('Heading2', 'heading 2', 13, '2E5496', 12)
    + style('Heading3', 'heading 3', 11.5, '2E5496', 10)
    + `</w:styles>`;
}

function contentTypes() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`
    + `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`
    + `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`
    + `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>`
    + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`
    + `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`
    + `</Types>`;
}

function rels() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>`
    + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
    + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>`
    + `</Relationships>`;
}

function documentRels() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + `<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`
    + `<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>`
    + `</Relationships>`;
}

function coreXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">`
    + `<dc:title>Contract Comparison Report</dc:title>`
    + `<dc:creator>Herkules</dc:creator>`
    + `</cp:coreProperties>`;
}

function appXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">`
    + `<Application>Herkules</Application>`
    + `</Properties>`;
}

function settingsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<w:settings xmlns:w="${W}"><w:compat>`
    + `<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>`
    + `</w:compat></w:settings>`;
}

function zipFiles(files) {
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
    local.writeUInt16LE(0, 6);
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

export function markdownToDocx(markdown) {
  const blocks = parseMarkdownBlocks(markdown);
  const files = [
    { name: '[Content_Types].xml', data: contentTypes() },
    { name: '_rels/.rels', data: rels() },
    { name: 'word/document.xml', data: blocksToDocument(blocks) },
    { name: 'word/styles.xml', data: stylesXml() },
    { name: 'word/footer1.xml', data: footerXml() },
    { name: 'word/settings.xml', data: settingsXml() },
    { name: 'word/_rels/document.xml.rels', data: documentRels() },
    { name: 'docProps/core.xml', data: coreXml() },
    { name: 'docProps/app.xml', data: appXml() },
  ];
  return zipFiles(files);
}
