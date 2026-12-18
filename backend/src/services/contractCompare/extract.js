// Pull the contract text out of a DOCX or PDF.
//
// Word comments live in word/comments.xml. They are negotiation notes, not
// clauses, so they are returned beside the body and never concatenated into it.
// Tracked deletions (w:del) are omitted: the comparison reads the text as it
// stands, not the words someone struck out.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { findSoffice, runSoffice } from './pdf.js';

const execFileAsync = promisify(execFile);

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;

export function decodeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

// Central-directory reader. DOCX parts are deflated; sizes come from the
// central directory so a data descriptor (flag bit 3) does not shift the start.
export function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === ZIP_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== ZIP_CENTRAL) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    if (buf.readUInt32LE(localOff) !== ZIP_LOCAL) throw new Error(`bad local header for ${name}`);
    const localNameLen = buf.readUInt16LE(localOff + 26);
    const localExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + localNameLen + localExtraLen;
    const comp = buf.slice(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = comp;
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error(`unsupported zip method ${method} for ${name}`);
    entries.set(name, data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// Paragraph breaks are kept. Field codes (page numbers, TOC) are not text.
export function xmlToText(xml) {
  let s = String(xml);
  s = s.replace(/<w:del\b[\s\S]*?<\/w:del>/g, '');
  s = s.replace(/<w:instrText\b[\s\S]*?<\/w:instrText>/g, '');
  const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>|<\/w:p>/g;
  let out = '';
  let m;
  while ((m = re.exec(s))) {
    if (m[1] != null) out += decodeXml(m[1]);
    else if (m[0].startsWith('<w:tab')) out += '\t';
    else if (m[0].startsWith('<w:br') || m[0].startsWith('<w:cr') || m[0].startsWith('</w:p')) out += '\n';
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function extractComments(xml) {
  const comments = [];
  const re = /<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g;
  let m;
  while ((m = re.exec(String(xml)))) {
    const attrs = m[1];
    const author = decodeXml((/w:author="([^"]*)"/.exec(attrs) || [])[1] || '');
    const date = (/w:date="([^"]*)"/.exec(attrs) || [])[1] || '';
    const id = (/w:id="([^"]*)"/.exec(attrs) || [])[1] || String(comments.length + 1);
    const text = xmlToText(m[2]).trim();
    if (!text) continue;
    comments.push({ id, author, date, text });
  }
  return comments;
}

function headerFooterText(entries) {
  const chunks = [];
  for (const [name, data] of entries) {
    if (/^word\/(header|footer)\d*\.xml$/.test(name)) {
      const text = xmlToText(data);
      if (text) chunks.push(text);
    }
  }
  return chunks.join('\n');
}

export function extractDocx(buffer) {
  const entries = readZipEntries(buffer);
  const doc = entries.get('word/document.xml');
  if (!doc) throw new Error('DOCX has no word/document.xml');
  const body = xmlToText(doc);
  const furniture = headerFooterText(entries);
  // Headers sit after the body so a contract number printed only in the header
  // is still findable. Comment parts are intentionally not read here.
  const text = furniture ? `${body}\n\n${furniture}` : body;
  const commentsXml = entries.get('word/comments.xml');
  const comments = commentsXml ? extractComments(commentsXml) : [];
  return { text, comments };
}

// Last-resort reader for a PDF whose text is stored as literal Tj strings.
// A CID / Identity-H file (the later sample contract) does not store Chinese
// that way. Production has LibreOffice and does not have pdftotext, so the
// real fallback is soffice, below. This reader is only for an uncompressed
// fixture and must not be treated as having read a CID contract.
export function extractSimplePdfText(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const chunks = [];
  const src = buf.toString('latin1');
  const streamRe = /stream\r?\n([\s\S]*?)endstream/g;
  let sm;
  while ((sm = streamRe.exec(src))) {
    let raw = Buffer.from(sm[1], 'latin1');
    if (raw[0] === 0x0a) raw = raw.subarray(1);
    const dictStart = src.lastIndexOf('<<', sm.index);
    const dict = dictStart >= 0 ? src.slice(dictStart, sm.index) : '';
    if (/FlateDecode/.test(dict)) {
      try { raw = zlib.inflateSync(raw); } catch { continue; }
    }
    chunks.push(raw.toString('latin1'));
  }
  const text = chunks.join('\n');
  const pieces = [];
  const tj = /\((?:\\.|[^\\)])*\)\s*Tj/g;
  let m;
  while ((m = tj.exec(text))) {
    pieces.push(unescapePdf(m[0].replace(/\)\s*Tj$/, '').slice(1)));
  }
  const tjArr = /\[(.*?)\]\s*TJ/gs;
  while ((m = tjArr.exec(text))) {
    const inner = m[1];
    const strs = /\((?:\\.|[^\\)])*\)/g;
    let s;
    while ((s = strs.exec(inner))) pieces.push(unescapePdf(s[0].slice(1, -1)));
  }
  return pieces.join(' ').replace(/[ \t]+\n/g, '\n').trim();
}

function unescapePdf(s) {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

// The page tree is `/Count N /Kids`. An outline dictionary also has `/Count`
// but it is followed by `/First`, not `/Kids`. The largest Kids count is the
// document page count (child nodes are smaller).
export function pageCountFromPdf(buffer) {
  const src = Buffer.isBuffer(buffer) ? buffer.toString('latin1') : String(buffer);
  let best = null;
  for (const m of src.matchAll(/\/Count\s+(\d+)\s*\/Kids\b/g)) {
    const n = Number(m[1]);
    if (best == null || n > best) best = n;
  }
  return best;
}

export function pdfUsesCid(buffer) {
  const src = Buffer.isBuffer(buffer) ? buffer.toString('latin1') : String(buffer);
  return src.includes('/Identity-H') || src.includes('/CIDFontType');
}

export function odtXmlToText(xml) {
  let s = String(xml);
  const body = s.match(/<office:body[\s\S]*<\/office:body>/);
  s = body ? body[0] : s;
  s = s.replace(/<text:s\b[^>]*text:c="(\d+)"[^>]*\/>/g, (_, n) => ' '.repeat(Math.min(Number(n) || 1, 40)));
  s = s.replace(/<text:s\b[^>]*\/>/g, ' ');
  s = s.replace(/<text:tab\b[^>]*\/>/g, '\t');
  s = s.replace(/<text:line-break\b[^>]*\/>/g, '\n');
  s = s.replace(/<\/text:[ph]>/g, '\n');
  s = s.replace(/<[^>]+>/g, '');
  return decodeXml(s).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Writer's PDF import keeps a CID / Identity-H text layer. Converting straight
// to txt drops it (the filter emits blank lines). ODT keeps the characters.
export async function extractPdfViaSoffice(buffer, deps = {}) {
  const bin = deps.soffice || findSoffice(deps.env);
  if (!bin) {
    const err = new Error('soffice not found');
    err.code = 'ENOENT';
    throw err;
  }
  const run = deps.execFile || execFileAsync;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'contract-pdf-'));
  const file = path.join(dir, 'in.pdf');
  try {
    await writeFile(file, buffer);
    await runSoffice(bin, [
      '--infilter=writer_pdf_import',
      '--convert-to', 'odt',
      '--outdir', dir,
      file,
    ], { execFile: run, timeout: 180000, dir });
    const odt = await readFile(path.join(dir, 'in.odt'));
    const content = readZipEntries(odt).get('content.xml');
    if (!content) throw new Error('LibreOffice did not produce ODT content');
    return {
      text: odtXmlToText(content.toString('utf8')),
      pageCount: pageCountFromPdf(buffer),
      extractor: 'soffice',
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function extractPdf(buffer, deps = {}) {
  const run = deps.execFile || execFileAsync;
  const preferSoffice = deps.prefer === 'soffice';
  if (!preferSoffice) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'contract-pdf-'));
    const file = path.join(dir, 'in.pdf');
    try {
      await writeFile(file, buffer);
      try {
        const { stdout } = await run('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-'], {
          maxBuffer: 64 * 1024 * 1024,
        });
        let pageCount = pageCountFromPdf(buffer);
        try {
          const info = await run('pdfinfo', [file], { maxBuffer: 1024 * 1024 });
          const n = /Pages:\s+(\d+)/.exec(info.stdout || '');
          if (n) pageCount = Number(n[1]);
        } catch (err) {
          if (err.code !== 'ENOENT') { /* pdfinfo is optional when the page tree was readable */ }
        }
        return { text: String(stdout || '').trim(), pageCount, extractor: 'pdftotext' };
      } catch (err) {
        if (err.code !== 'ENOENT') throw new Error(`PDF text extraction failed: ${err.message}`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  try {
    return await extractPdfViaSoffice(buffer, deps);
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`PDF text extraction failed: ${err.message}`);
  }
  const text = extractSimplePdfText(buffer);
  if (pdfUsesCid(buffer)) {
    throw new Error('This PDF uses CID fonts. LibreOffice (soffice) is required to read it, and pdftotext is not installed.');
  }
  return { text, pageCount: pageCountFromPdf(buffer), extractor: 'simple' };
}

export async function extractContractFile({ filename, buffer }) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (ext === '.docx') {
    const { text, comments } = extractDocx(buffer);
    return {
      filename: path.basename(filename),
      kind: 'docx',
      text,
      comments,
      pageCount: null,
      extractor: 'docx',
    };
  }
  if (ext === '.pdf') {
    const { text, pageCount, extractor } = await extractPdf(buffer);
    return {
      filename: path.basename(filename),
      kind: 'pdf',
      text,
      comments: [],
      pageCount,
      extractor,
    };
  }
  throw new Error('Only .docx and .pdf contracts can be compared');
}

// Used by the docx writer tests to read back what we packed.
export async function readFileBuffer(p) {
  return readFile(p);
}
