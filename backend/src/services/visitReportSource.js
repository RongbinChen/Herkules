// Word import keeps the document text as the body. A model may write the
// summary and the separate target list. It does not get to replace the body.
import { originalCaptionsFromMarkdown } from '../../../shared/inlineBodyPhotos.js';
import { cleanCaption, unzipSync } from './visitReportPhotos.js';
import { SUMMARY_MODEL } from './visitReport.js';
import { stripEmphasis } from '../../../shared/markdownEmphasis.js';
import { isChromeParagraph, isUsableSourceTitle, letterheadMetaFields, mergeLetterheadHeaderMeta, parseOriginalBody } from '../../../shared/originalBodyBlocks.js';

export const BODY_SOURCE = 'original';
export const MAX_ORIGINAL_CHARS = 1_500_000;

const RECOVERY = {
  'body-gap': 'Text recovered from the document body',
  'text-box': 'Text recovered from text boxes',
  header: 'Text recovered from the header',
  footer: 'Text recovered from the footer',
};

export function isPreservedBody(content) {
  return Boolean(
    content
    && content.bodySource === BODY_SOURCE
    && typeof content.originalBody === 'string'
    && content.originalBody.trim(),
  );
}

// Null bytes only. Angle brackets such as "<X>" are technical text. The page
// renders them as text, and the Word export is asked not to treat them as HTML.
export function sanitizeOriginalBody(text) {
  if (typeof text !== 'string') {
    const err = new Error('Original report text must be text.');
    err.code = 'BODY_TYPE';
    throw err;
  }
  const s = text.replace(/\u0000/g, '');
  if (s.length > MAX_ORIGINAL_CHARS) {
    const err = new Error('The report text is too large to store.');
    err.code = 'BODY_TOO_LARGE';
    throw err;
  }
  return s;
}

// Legacy structured content passes through. A preserved body is checked on
// create and update so a huge or non-text body is rejected instead of cut.
export function assertPreservedContent(content) {
  if (content == null || typeof content !== 'object' || Array.isArray(content)) return content;
  if (content.bodySource !== BODY_SOURCE) return content;
  return { ...content, originalBody: sanitizeOriginalBody(content.originalBody) };
}

export function normalizeSpace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

// Paragraphs in document order, including paragraphs inside tables and text boxes.
export function piecesFromWordXml(xml) {
  const paras = String(xml || '').match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
  const pieces = [];
  for (const para of paras) {
    const texts = [...para.matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((match) => decodeXml(match[1]));
    const line = texts.join('').trim();
    if (normalizeSpace(line).length >= 2) pieces.push(line);
  }
  return pieces;
}

export function textBoxPieces(xml) {
  const boxes = String(xml || '').match(/<w:txbxContent\b[\s\S]*?<\/w:txbxContent>/g) || [];
  return boxes.flatMap((box) => piecesFromWordXml(box));
}

export function coverMissingPieces(markdown, pieces, { minLength = 8 } = {}) {
  const hay = normalizeSpace(markdown);
  const missing = [];
  for (const piece of pieces || []) {
    const norm = normalizeSpace(piece);
    if (norm.length < minLength) continue;
    if (!hay.includes(norm)) missing.push(String(piece).trim());
  }
  return missing;
}

function appendRecovered(body, pieces, code) {
  if (!pieces.length) return body;
  const title = RECOVERY[code] || 'Recovered text';
  return `${body}\n\n${title}\n\n${pieces.join('\n\n')}`.trim();
}

// markdown is pandoc's reading of the file. Pieces the XML still has, and
// pandoc did not keep, are appended and named in warnings. This is not a
// byte-for-byte copy of the Word file: drawings without text are not transcribed.
export function assembleOriginalBody({ markdown = '', documentXml = '', headerXmls = [], footerXmls = [] } = {}) {
  const warnings = [];
  let body = sanitizeOriginalBody(markdown);
  const missingParas = coverMissingPieces(body, piecesFromWordXml(documentXml));
  if (missingParas.length) {
    warnings.push({ code: 'body-gap', count: missingParas.length });
    body = appendRecovered(body, missingParas, 'body-gap');
  }
  const missingBoxes = coverMissingPieces(body, textBoxPieces(documentXml));
  if (missingBoxes.length) {
    warnings.push({ code: 'text-box', count: missingBoxes.length });
    body = appendRecovered(body, missingBoxes, 'text-box');
  }
  const headerPieces = headerXmls.flatMap((xml) => piecesFromWordXml(xml));
  const missingHeaders = coverMissingPieces(body, headerPieces, { minLength: 80 });
  if (missingHeaders.length) {
    warnings.push({ code: 'header', count: missingHeaders.length });
    body = appendRecovered(body, missingHeaders, 'header');
  }
  const footerPieces = footerXmls.flatMap((xml) => piecesFromWordXml(xml));
  const missingFooters = coverMissingPieces(body, footerPieces, { minLength: 80 });
  if (missingFooters.length) {
    warnings.push({ code: 'footer', count: missingFooters.length });
    body = appendRecovered(body, missingFooters, 'footer');
  }
  if (body.length > MAX_ORIGINAL_CHARS) {
    const err = new Error('The report text is too large to store.');
    err.code = 'BODY_TOO_LARGE';
    throw err;
  }
  if (!normalizeSpace(body)) {
    const err = new Error('No report text could be read from this Word file.');
    err.code = 'EMPTY_BODY';
    throw err;
  }
  return { originalBody: body, warnings };
}

export function docxXmlParts(buffer) {
  let entries = [];
  try { entries = unzipSync(buffer); } catch { entries = []; }
  const text = (name) => entries.find((entry) => entry.name === name)?.data?.toString('utf8') || '';
  return {
    documentXml: text('word/document.xml'),
    headerXmls: entries.filter((entry) => /^word\/header\d+\.xml$/.test(entry.name)).map((entry) => entry.data.toString('utf8')),
    footerXmls: entries.filter((entry) => /^word\/footer\d+\.xml$/.test(entry.name)).map((entry) => entry.data.toString('utf8')),
  };
}

export function assembleFromDocx(buffer, markdown) {
  const parts = buffer ? docxXmlParts(buffer) : { documentXml: '', headerXmls: [], footerXmls: [] };
  return assembleOriginalBody({ markdown, ...parts });
}

export function preservedContent({
  originalBody,
  targets = [],
  warnings = [],
  summaryModel = null,
  targetsModel = null,
  meta,
}) {
  const headerMeta = mergeLetterheadHeaderMeta(meta, originalBody);
  return {
    bodySource: BODY_SOURCE,
    originalBody,
    extractionWarnings: warnings,
    summaryModel,
    targets: Array.isArray(targets) ? targets : [],
    targetsModel,
    ...(Object.keys(headerMeta).length ? { meta: headerMeta } : {}),
  };
}

// Summary and targets are optional. A failure there must not drop the body.
const MONTHS = {
  january: 1, jan: 1, januar: 1,
  february: 2, feb: 2, februar: 2,
  march: 3, mar: 3, märz: 3, maerz: 3, marz: 3, mrz: 3,
  april: 4, apr: 4,
  may: 5, mai: 5,
  june: 6, jun: 6, juni: 6,
  july: 7, jul: 7, juli: 7,
  august: 8, aug: 8,
  september: 9, sept: 9, sep: 9,
  october: 10, oct: 10, oktober: 10, okt: 10,
  november: 11, nov: 11,
  december: 12, dec: 12, dezember: 12, dez: 12,
};

function monthNumber(name) {
  return MONTHS[String(name || '').toLowerCase()] || 0;
}

function isoDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

// A Date of Visit cell may carry markdown emphasis or a trailing period.
// Dots that separate a year-first date must survive; they are not noise.
function normalizeDateSource(raw) {
  return normalizeSpace(stripEmphasis(raw))
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[．]/g, '.')
    .replace(/[／]/g, '/')
    .replace(/[－–—−]/g, '-')
    .replace(/[，]/g, ',')
    .replace(/[.,]+$/g, '');
}

// Only unambiguous dates. Year-first numbers may use dots, dashes, or
// slashes, including mixed separators (`2026.11.04`, `2026-11-4`,
// `2026/11/04`, `2026.11-04`). A Chinese date is accepted only when the
// day is written (`2026年11月4日`); `2026年11月` and `2026年11月日` are not
// dates. English and German month names and abbreviations may include a
// dot, an ordinal, a comma, or "of". A dot after the day is the German
// ordinal (`4. November 2026`, `4. Nov. 2026`, `1. Dezember 2026`). A
// year-last dotted date is accepted only when one side is greater than
// 12 (`14.11.2026` is 14 November; `11.14.2026`
// is 14 November). Both sides at 12 or under (`04.11.2026`, `07.11.2026`)
// stay unset. A slash date that is not year-first (`07/14/2026`,
// `14/07/2026`) stays unset. Nothing here invents "today". A compact
// filename token such as 20260716 is not a date. A bare letterhead Date
// is not passed here.
export function parseSourceDate(raw) {
  const text = normalizeDateSource(raw);
  if (!text) return null;
  let match = text.match(/^(\d{4})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{1,2})$/);
  if (match) return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = text.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日$/);
  if (match) return isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = text.match(/^(\d{1,2})(?:st|nd|rd|th)?(?:\.\s*|\s+)(?:of\s+)?([A-Za-zÄÖÜäöü]+)\.?,?\s*(\d{4})$/i);
  if (match && monthNumber(match[2])) {
    return isoDate(Number(match[3]), monthNumber(match[2]), Number(match[1]));
  }
  match = text.match(/^([A-Za-zÄÖÜäöü]+)\.?\s*(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})$/i);
  if (match && monthNumber(match[1])) {
    return isoDate(Number(match[3]), monthNumber(match[1]), Number(match[2]));
  }
  match = text.match(/^(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})$/);
  if (match) {
    const left = Number(match[1]);
    const right = Number(match[2]);
    const year = Number(match[3]);
    if (left > 12 && right >= 1 && right <= 12) return isoDate(year, right, left);
    if (right > 12 && left >= 1 && left <= 12) return isoDate(year, left, right);
  }
  return null;
}

const NARRATIVE_MONTH = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December',
  'Jan', 'Feb', 'Mar', 'Apr', 'Jun', 'Jul', 'Aug', 'Sept', 'Sep', 'Oct', 'Nov', 'Dec',
].sort((a, b) => b.length - a.length).join('|');

// "on July 16th, 2026" / "on 16th July 2026" / "on 2026-07-16". Slash dates
// are intentionally absent.
const ON_VISIT_DATE = new RegExp(
  `\\bon\\s+((?:${NARRATIVE_MONTH})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${NARRATIVE_MONTH})\\.?,?\\s+\\d{4}|\\d{4}-\\d{1,2}-\\d{1,2})\\b`,
  'gi',
);

// The visit itself is dated by this clause, not a later "on <date>" that
// merely shares a paragraph with the word "visit".
const VISIT_ACTION = new RegExp([
  String.raw`\bconducted\s+(?:a\s+|an\s+|the\s+)?(?:[\w-]+\s+){0,4}visit\b`,
  String.raw`\b(?:paid|made|had)\s+(?:a\s+|an\s+)?(?:[\w-]+\s+){0,3}visit\b`,
  String.raw`\bvisited\b`,
  String.raw`\bvisiting\b`,
  String.raw`\bvisit\s+(?:was|took\s+place|happened|occurred)\b`,
  String.raw`\bheld\s+a\s+meeting\b`,
  String.raw`\bhad\s+a\s+meeting\b`,
  String.raw`\bmeeting\s+(?:was\s+held|took\s+place|occurred)\b`,
  String.raw`\bmet\s+with\b`,
  '拜访了?',
  '走访了?',
  '到访了?',
  '会见了?',
  '会面',
  '来访',
].join('|'), 'i');

// A different event in the same sentence ("the order was placed on …")
// is not the visit, even if the sentence also says someone visited.
const OTHER_EVENT = /\b(?:placed|issued|ordered|signed|delivered|submitted|scheduled|invoiced|shipped|dated)\b/i;

const ZH_VISIT_CUE = /拜访了?|走访了?|到访了?|会见了?|会面|来访/;
const ZH_FULL_DATE = /(\d{4})年(\d{1,2})月(\d{1,2})日/g;

function isAbbreviationPeriod(text, dotIndex) {
  const before = text.slice(Math.max(0, dotIndex - 16), dotIndex);
  return /(?:^|[^A-Za-z])(?:Inc|Ltd|Co|Corp|LLC|Mr|Mrs|Ms|Dr|Prof|No|St|Jr|Sr|vs|etc|Fig|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)$/i.test(before)
    || /(?:i\.e|e\.g|U\.S|U\.K)$/i.test(before)
    || /(?:^|[^A-Za-z])[A-Z]$/.test(before);
}

function sentenceStart(text, index) {
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === '\n' || ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?') return i + 1;
    if (ch === '.' && !isAbbreviationPeriod(text, i)) return i + 1;
  }
  return 0;
}

function sentenceEnd(text, index) {
  for (let i = index; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n' || ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?') return i;
    if (ch === '.' && !isAbbreviationPeriod(text, i)) return i;
  }
  return text.length;
}

function datesTheVisit(span) {
  const match = String(span || '').match(VISIT_ACTION);
  if (!match) return false;
  const after = span.slice(match.index + match[0].length);
  return !OTHER_EVENT.test(after);
}

function narrativeProse(text) {
  const parts = [];
  const plain = (value) => stripEmphasis(String(value || ''));
  for (const block of parseOriginalBody(text)) {
    if (block.type === 'paragraph' || block.type === 'heading') {
      const line = plain(block.text);
      if (line) parts.push(line);
    } else if (block.type === 'list') {
      for (const item of block.items || []) {
        const line = plain(typeof item === 'string' ? item : item?.text);
        if (line) parts.push(line);
      }
    }
  }
  return parts;
}

function englishNarrativeDates(text) {
  const found = [];
  const source = String(text || '');
  for (const match of source.matchAll(ON_VISIT_DATE)) {
    const iso = parseSourceDate(match[1]);
    if (!iso) continue;
    const start = sentenceStart(source, match.index);
    const prefix = source.slice(start, match.index).slice(-240);
    const suffix = source.slice(match.index + match[0].length, sentenceEnd(source, match.index + match[0].length)).slice(0, 240);
    // The visit action usually comes before "on <date>". It may also follow
    // ("On July 16th, 2026, … conducted a visit") when the words before
    // "on" are not some other event.
    const before = datesTheVisit(prefix);
    const after = !OTHER_EVENT.test(prefix) && datesTheVisit(suffix);
    if (before || after) found.push(iso);
  }
  return found;
}

function chineseNarrativeDates(text) {
  const found = [];
  for (const sentence of String(text || '').split(/[。！？!?\n]+/)) {
    const dates = [...sentence.matchAll(ZH_FULL_DATE)]
      .map((match) => isoDate(Number(match[1]), Number(match[2]), Number(match[3])))
      .filter(Boolean);
    const unique = [...new Set(dates)];
    if (unique.length === 1 && ZH_VISIT_CUE.test(sentence)) found.push(unique[0]);
  }
  return found;
}

// A visit date written in the body, such as "conducted a … visit … on
// July 16th, 2026". Letterhead tables are not prose, so a writing-date
// Date/DATE cell is not read here. One distinct date is kept; two
// disagreeing dates are left unset rather than guessed.
function narrativeVisitDate(text) {
  const found = [];
  for (const part of narrativeProse(text)) {
    found.push(...englishNarrativeDates(part));
    found.push(...chineseNarrativeDates(part));
  }
  const unique = [...new Set(found)];
  return unique.length === 1 ? unique[0] : null;
}

const VISIT_DATE_LABEL = /^(?:date of visit|visit date|日期|拜访日期)$/i;
const VISIT_DATE_LINE = /^\s*(?:date of visit|visit date|日期|拜访日期)\s*[:：]\s*(.+)$/i;
const COMPANY_LINE = /^\s*(?:company|customer|公司|客户)\s*[:：]\s*(.+)$/i;

function usableCompany(value) {
  const name = normalizeSpace(value);
  return name.length >= 2 && name.length <= 180 ? name : '';
}

function nextNonEmptyLine(lines, start) {
  for (let i = start; i < lines.length; i += 1) {
    const text = String(lines[i] || '').trim();
    if (text) return text;
  }
  return '';
}

function metaFromHeaderLines(text) {
  const lines = String(text || '').split(/\n/).slice(0, 80);
  let visitDateRaw = null;
  let customerName = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!visitDateRaw) {
      const dated = line.match(VISIT_DATE_LINE);
      if (dated) {
        visitDateRaw = dated[1];
      } else if (VISIT_DATE_LABEL.test(normalizeSpace(line).replace(/[:：]\s*$/, ''))) {
        const next = nextNonEmptyLine(lines, i + 1);
        if (next) visitDateRaw = next;
      }
    }
    if (!customerName) {
      const company = line.match(COMPANY_LINE);
      const name = company ? usableCompany(company[1]) : '';
      if (name) customerName = name;
    }
  }
  return { visitDateRaw, customerName };
}

function metaFromLetterhead(text) {
  const fields = letterheadMetaFields(text);
  const dateOfVisit = fields.find((field) => field.key === 'dateOfVisit')?.value || null;
  const company = fields.find((field) => field.key === 'company')?.value || '';
  return {
    visitDateRaw: dateOfVisit,
    customerName: usableCompany(company) || null,
  };
}

// Header lines and letterhead tables, then a visit dated in the prose.
// The body text is not rewritten. Prefer Date of Visit (or visit date /
// 拜访日期 / 日期) over a bare letterhead Date, which is the writing date
// on these templates. A narrative date is used only when that field is
// missing or not a real calendar day. Today and filename tokens are not
// consulted. visitDateUnrecognized is true only when a Date of Visit value
// was present and still produced no visit date. A blank or absent field
// is not "unrecognized".
export function sourceMeta(text) {
  const fromLines = metaFromHeaderLines(text);
  const fromLetterhead = metaFromLetterhead(text);
  const labeled = parseSourceDate(fromLines.visitDateRaw)
    || parseSourceDate(fromLetterhead.visitDateRaw);
  const visitDate = labeled || narrativeVisitDate(text);
  const labeledValue = normalizeSpace(fromLines.visitDateRaw) || normalizeSpace(fromLetterhead.visitDateRaw);
  const visitDateUnrecognized = Boolean(labeledValue) && !labeled && !visitDate;
  const customerName = fromLines.customerName || fromLetterhead.customerName;
  return { visitDate, customerName, visitDateUnrecognized };
}

export function preservedDraft({
  originalBody,
  warnings = [],
  summary = null,
  summaryError = null,
  targets = [],
  targetsError = null,
  title = null,
  visitDate = null,
  visitDateUnrecognized = false,
  customerName = null,
}) {
  const targetsOk = !targetsError;
  const recognizedVisitDate = visitDate || null;
  return {
    preserved: true,
    title: title || null,
    summary: summary || null,
    summaryError: summaryError || null,
    targetsError: targetsError || null,
    visitDate: recognizedVisitDate,
    visitDateUnrecognized: Boolean(visitDateUnrecognized) && !recognizedVisitDate,
    customerName: customerName || null,
    aiModel: null,
    content: preservedContent({
      originalBody,
      warnings,
      targets: targetsOk ? targets : [],
      summaryModel: summary ? SUMMARY_MODEL : null,
      targetsModel: targetsOk ? SUMMARY_MODEL : null,
    }),
  };
}

// First real heading, else the first title-like line. Template leftovers such
// as "Please select type of report" or a bare "Visit Report" are skipped, and
// a following body paragraph is not used as the title (the generate path
// asks the model for one instead). Not itself a model title.
export function titleFromSource(markdown) {
  const lines = String(markdown || '').split(/\n/);
  const visible = (value) => normalizeSpace(stripEmphasis(value));
  for (const line of lines) {
    const heading = line.match(/^#{1,4}\s+(.+)$/);
    if (!heading) continue;
    const plain = visible(heading[1]);
    if (plain && !isChromeParagraph(plain)) return plain.slice(0, 180);
  }
  for (const line of lines) {
    const raw = line.replace(/^#{1,4}\s+/, '').replace(/^[-*]\s+/, '').replace(/^\d+[.)]\s+/, '');
    const plain = visible(raw);
    if (!plain || plain.startsWith('|') || isChromeParagraph(plain)) continue;
    if (isUsableSourceTitle(raw)) return plain.slice(0, 180);
    if (plain.length >= 8) return null;
  }
  return null;
}

// First conversion copies rawNotes into the body and keeps the targets already
// saved. rawNotes stays the import evidence. Once a report is preserved, this
// does not replace originalBody, including when someone has edited it.
// It does not return customer, date, title, status, summary, rawNotes, or
// attachments, and it does not create or delete reminders. Not run automatically.
export function reprocessPreservedFromRawNotes(report) {
  const prev = report?.content && typeof report.content === 'object' ? report.content : {};
  const targets = Array.isArray(prev.targets) ? prev.targets : [];
  if (isPreservedBody(prev)) {
    return { applied: false, reason: 'already-preserved', content: prev };
  }
  const originalBody = sanitizeOriginalBody(typeof report?.rawNotes === 'string' ? report.rawNotes : '');
  if (!normalizeSpace(originalBody)) {
    const err = new Error('Stored source text is empty.');
    err.code = 'NO_SOURCE';
    throw err;
  }
  return {
    applied: true,
    reason: 'restored-from-source',
    content: preservedContent({
      originalBody,
      targets,
      warnings: [{
        code: 'reprocess',
        count: 0,
        detail: 'Body restored from the stored source text. Existing targets were kept.',
      }],
      summaryModel: prev.summaryModel || null,
      targetsModel: prev.targetsModel || null,
      meta: prev.meta,
    }),
  };
}

// Prefer the caption already written under the picture in the converted
// body. The document XML caption is the fallback when the converter did not
// keep that line next to the image. Neither path rewrites originalBody.
export function applyOriginalCaptions(photos, markdown) {
  const byFile = originalCaptionsFromMarkdown(markdown);
  return (Array.isArray(photos) ? photos : []).map((photo) => {
    if (!photo || typeof photo !== 'object') return photo;
    const base = String(photo.name || '').split(/[/\\]/).pop().toLowerCase();
    const fromBody = base ? (byFile.get(base) || '') : '';
    const fromDocument = cleanCaption(photo.originalCaption);
    const caption = fromBody || fromDocument;
    const next = { ...photo };
    delete next.originalCaption;
    if (caption) next.originalCaption = caption;
    return next;
  });
}

// Captions are optional. A line already written under the photo is kept as
// the gallery caption and is not sent to the model. A photo with no such
// line is still drafted. A missing key, a rejection, or a timeout must not
// drop the body. Empty caption means none was written. Nothing is invented.
export async function enrichPreservedPhotos(fresh, { captionImage, writePhoto, geminiConfigured }) {
  const warnings = [];
  const saved = [];
  const list = Array.isArray(fresh) ? fresh : [];
  const needsDraft = list.filter((photo) => !cleanCaption(photo?.originalCaption));
  if (needsDraft.length && !geminiConfigured) {
    warnings.push({ code: 'caption-unavailable', count: needsDraft.length });
  }
  for (const photo of list) {
    let caption = cleanCaption(photo?.originalCaption);
    if (!caption && geminiConfigured) {
      try {
        caption = String(await captionImage(photo) || '').trim();
      } catch {
        warnings.push({ code: 'caption-failed', count: 1 });
      }
    }
    try {
      const meta = await writePhoto({ ...photo, caption });
      if (meta) saved.push(meta);
    } catch {
      warnings.push({ code: 'photo-not-stored', count: 1 });
    }
  }
  return { photos: saved, warnings };
}

// Dated targets become calendar reminders on create. Updates do not call this.
export function reminderTargets(content) {
  const list = Array.isArray(content?.targets) ? content.targets : [];
  return list.filter((tg) => tg?.title && /^\d{4}-\d{2}-\d{2}$/.test(String(tg?.date || '')));
}

// Stamp the summary model without touching the body or the target list.
export function withSummaryModel(content, summaryModel) {
  if (!content || typeof content !== 'object') return content;
  return { ...content, summaryModel: summaryModel || content.summaryModel || null };
}
