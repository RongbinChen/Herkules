// A model sentence is kept only when every significant figure in it appears in
// a contract body, or is the arithmetic result of figures that do. Quotations
// must occur in the source they are attributed to. Word comments can support
// section 6 only — never a body clause.

export function normalizeSpace(s) {
  return String(s || '').replace(/\s+/g, '').replace(/[“”«»„]/g, '"').replace(/[‘’]/g, "'");
}

export function significantNumbers(text) {
  const found = [];
  const src = String(text || '');
  const numRe = /(?:(EUR|€|欧元)\s*)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s*%)?/gi;
  let m;
  while ((m = numRe.exec(src))) {
    const raw = m[2].replace(/,/g, '');
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    const isMoney = Boolean(m[1]);
    const isPct = Boolean(m[3]);
    if (!isMoney && !isPct && n < 6) continue;
    found.push(raw.includes('.') ? String(n) : String(n));
  }
  return found;
}

export function numberSetFromText(text) {
  return new Set(significantNumbers(text));
}

export function computedAmountSet(earlierFacts, laterFacts) {
  const set = new Set();
  for (const facts of [earlierFacts, laterFacts]) {
    if (facts?.totalAmount == null) continue;
    for (const p of [6, 8, 10, 15, 20, 30, 70, 80, 100]) {
      set.add(String(Math.round(facts.totalAmount * p / 100)));
    }
    for (const issue of facts.arithmetic || []) {
      set.add(String(issue.expected));
      set.add(String(issue.printed));
      set.add(String(issue.total));
    }
  }
  return set;
}

export function allowedNumbers(earlierText, laterText, earlierFacts, laterFacts) {
  const set = numberSetFromText(`${earlierText}\n${laterText}`);
  for (const n of computedAmountSet(earlierFacts, laterFacts)) set.add(n);
  return set;
}

export function unknownNumbers(text, allowed) {
  return significantNumbers(text).filter((n) => !allowed.has(n));
}

export function keepKnownSentences(text, allowed) {
  const parts = String(text || '').split(/(?<=[.。；;])\s+/).map((s) => s.trim()).filter(Boolean);
  const kept = [];
  const dropped = [];
  for (const part of parts) {
    const bad = unknownNumbers(part, allowed);
    const foreign = foreignCjk(part, allowed.cjkSource || '');
    if (bad.length || foreign.length) dropped.push({ part, numbers: bad, foreign });
    else kept.push(part);
  }
  return { text: kept.join(' '), dropped };
}

function foreignCjk(sentence, source) {
  if (!source) return [];
  const src = normalizeSpace(source);
  const bad = [];
  for (const m of sentence.matchAll(/[\u4e00-\u9fff]{8,}/g)) {
    if (!src.includes(m[0])) bad.push(m[0]);
  }
  return bad;
}

export function cleanQuote(quote) {
  return String(quote || '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\s*\[\.\.\.\]\s*/g, '')
    .replace(/\s*…\s*/g, '')
    .trim();
}

export function quoteInSource(quote, source) {
  const q = normalizeSpace(cleanQuote(quote)).replace(/^["']|["']$/g, '');
  if (q.length < 8) return false;
  return normalizeSpace(source).includes(q);
}

function withCjk(allowed, ...texts) {
  const set = new Set(allowed);
  set.cjkSource = texts.join('\n');
  return set;
}

function sanitizeField(text, allowed, notes, where) {
  const { text: kept, dropped } = keepKnownSentences(text, allowed);
  for (const d of dropped) {
    const why = d.numbers.length
      ? `cited ${d.numbers.join(', ')}, which is not in either contract body and is not the checked arithmetic`
      : 'included Chinese that is not in the extracted text';
    notes.push(`Omitted a ${where} sentence that ${why}.`);
  }
  return kept;
}

function themeOf(text) {
  const s = String(text || '').toLowerCase();
  if (/port|黄埔|南沙|nansha|huangpu|destination/.test(s)) return 'port';
  if (/advance|20\s*%|预付|arithmetic|4,040,000|404,000/.test(s)) return 'advance';
  if (/total price|合同总价|redact|\*\*\*/.test(s)) return 'price';
  if (/9\.7|9\.10|liquidated|违约金|\bld\b/.test(s)) return 'ld';
  if (/9\.4|warranty period|质保期/.test(s)) return 'warranty';
  if (/chapter 16|liability|责任|设备性能/.test(s)) return 'liability';
  if (/bond|质保金|质量保证金/.test(s)) return 'bond';
  if (/fac|最终验收|验收/.test(s)) return 'fac';
  if (/sanction|信用证|l\/c/.test(s)) return 'lc';
  return '';
}

function fmtEur(n) {
  return `EUR ${Number(n).toLocaleString('en-US')}`;
}

function priceCell(facts) {
  if (facts.totalAmount != null) return fmtEur(facts.totalAmount);
  if (facts.redacted) return 'Redacted (placeholder, not a figure)';
  return 'Not stated as a single total in the extracted text';
}

function signatureCell(facts) {
  if (!facts.signature) return 'Not found in the extracted text';
  const { year, month, day } = facts.signature;
  const monthPart = month ? `${month}` : 'blank';
  const dayPart = day ? `${day}` : 'blank';
  return `${year}, month ${monthPart}, day ${dayPart}`;
}

function statusCell(facts, side) {
  if (side === 'earlier') {
    const bits = ['Earlier file'];
    if (facts.commentCount) bits.push(`${facts.commentCount} Word comment(s), not contract text`);
    if (facts.redacted) bits.push('amounts still placeholders');
    if (facts.arithmetic.length) bits.push('an internal amount does not match the total');
    return bits.join('; ');
  }
  const bits = ['Later file'];
  if (facts.totalAmount != null) bits.push(`total ${fmtEur(facts.totalAmount)} as printed`);
  if (facts.arithmetic.length) bits.push('an installment does not match that total');
  return bits.join('; ');
}

export function executiveRows(earlier, later) {
  const page = (facts) => (facts.pageCount ? `${facts.pageCount} pages` : 'Not stated in the file');
  return [
    { label: 'Contract No.', earlier: earlier.contractNo || 'Not found', later: later.contractNo || 'Not found' },
    { label: 'Signature date', earlier: signatureCell(earlier), later: signatureCell(later) },
    { label: 'Price', earlier: priceCell(earlier), later: priceCell(later) },
    { label: 'Page count', earlier: page(earlier), later: page(later) },
    { label: 'Status', earlier: statusCell(earlier, 'earlier'), later: statusCell(later, 'later') },
  ];
}

function rowCovered(rows, theme) {
  return rows.some((r) => themeOf(`${r.topic} ${r.earlier} ${r.later} ${r.assessment}`) === theme);
}

function deterministicCommercial(earlier, later) {
  const rows = [];
  if (earlier.totalAmount !== later.totalAmount || earlier.redacted !== later.redacted) {
    rows.push({
      topic: 'Total price',
      earlier: priceCell(earlier),
      later: priceCell(later),
      assessment: 'Taken from the extracted text, not from the model.',
      theme: 'price',
    });
  }
  const ports = (facts) => [...facts.ports.zh, ...facts.ports.en].join(', ') || 'Not found';
  const pe = ports(earlier);
  const pl = ports(later);
  if (pe !== pl) {
    rows.push({
      topic: 'Destination port',
      earlier: pe,
      later: pl,
      assessment: 'The place names above are the ones that appear in each file.',
      theme: 'port',
    });
  }
  for (const issue of [...earlier.arithmetic.map((x) => ({ ...x, side: 'earlier' })), ...later.arithmetic.map((x) => ({ ...x, side: 'later' }))]) {
    const where = issue.side === 'earlier' ? 'earlier file' : 'later file';
    rows.push({
      topic: `${issue.percent}% installment`,
      earlier: issue.side === 'earlier' ? `${fmtEur(issue.printed)} printed` : '—',
      later: issue.side === 'later' ? `${fmtEur(issue.printed)} printed` : '—',
      assessment: `In the ${where}, ${issue.percent}% of ${fmtEur(issue.total)} is ${fmtEur(issue.expected)}, not the printed ${fmtEur(issue.printed)}.`,
      theme: 'advance',
    });
  }
  if (earlier.ld.clause97 != null && later.ld.clause97 != null && earlier.ld.clause97 !== later.ld.clause97) {
    rows.push({
      topic: 'LD cap, clause 9.7',
      earlier: `${earlier.ld.clause97}%`,
      later: `${later.ld.clause97}%`,
      assessment: 'Both percentages are the "not exceed" figures next to clause 9.7 in that file.',
      theme: 'ld',
    });
  }
  if (earlier.ld.clause910 != null && later.ld.clause910 != null && earlier.ld.clause910 !== later.ld.clause910) {
    rows.push({
      topic: 'LD aggregate cap, clause 9.10',
      earlier: `${earlier.ld.clause910}%`,
      later: `${later.ld.clause910}%`,
      assessment: 'Both percentages are the aggregate cap next to clause 9.10 in that file.',
      theme: 'ld',
    });
  }
  return rows;
}

function quoteOrExcerpt(quotes, source, notes, where) {
  const kept = [];
  for (const q of quotes || []) {
    if (quoteInSource(q, source)) kept.push(cleanQuote(q));
    else notes.push(`Omitted a ${where} quotation that is not in that file's extracted text.`);
  }
  return kept;
}

function deterministicLegal(earlier, later, earlierText, laterText) {
  const sections = [];
  if (earlier.warranty.sellerFaultWaiver !== later.warranty.sellerFaultWaiver || earlier.warranty.buyerDelayCap !== later.warranty.buyerDelayCap) {
    sections.push({
      title: 'Warranty Period Cap & Exception (Clause 9.4)',
      lead: 'The warranty-cap wording is not the same in the two files. The quotations below are taken from the extracted text.',
      earlierQuotes: earlier.warranty.excerpt ? [earlier.warranty.excerpt] : [],
      laterQuotes: later.warranty.excerpt ? [later.warranty.excerpt] : [],
      assessment: [
        earlier.warranty.sellerFaultWaiver
          ? 'The earlier file\'s warranty passage contains a seller-fault passage and says the cap shall not apply.'
          : 'The earlier file\'s warranty passage does not contain that seller-fault waiver.',
        later.warranty.buyerDelayCap
          ? 'The later file\'s warranty passage ties the cap to delay caused by the buyer.'
          : 'The later file\'s warranty passage does not use the buyer-delay wording.',
      ].filter(Boolean),
      theme: 'warranty',
    });
  }
  if ((earlier.ld.clause97 != null && later.ld.clause97 != null && earlier.ld.clause97 !== later.ld.clause97)
    || (earlier.ld.clause910 != null && later.ld.clause910 != null && earlier.ld.clause910 !== later.ld.clause910)) {
    sections.push({
      title: 'Liquidated Damages (LD) Caps (Clauses 9.7 & 9.10)',
      lead: 'The cap percentages next to these clauses differ. Only percentages found beside the clause are stated.',
      earlierQuotes: [],
      laterQuotes: [],
      assessment: [
        `Clause 9.7 cap: earlier ${earlier.ld.clause97 == null ? 'not found' : `${earlier.ld.clause97}%`}, later ${later.ld.clause97 == null ? 'not found' : `${later.ld.clause97}%`}.`,
        `Clause 9.10 aggregate cap: earlier ${earlier.ld.clause910 == null ? 'not found' : `${earlier.ld.clause910}%`}, later ${later.ld.clause910 == null ? 'not found' : `${later.ld.clause910}%`}.`,
      ],
      theme: 'ld',
    });
  }
  if (earlier.liability.performanceException !== later.liability.performanceException) {
    const who = earlier.liability.performanceException ? 'earlier' : 'later';
    sections.push({
      title: 'Limitation of Liability Exceptions (Chapter 16)',
      lead: 'One file contains the Chinese exception for equipment that misses the performance standard or has a major quality defect. The other file\'s extracted text does not.',
      earlierQuotes: earlier.liability.excerpt ? [earlier.liability.excerpt] : [],
      laterQuotes: later.liability.excerpt ? [later.liability.excerpt] : [],
      assessment: [`The phrase 设备性能不达标 appears in the ${who} file and not in the other.`],
      theme: 'liability',
    });
  }
  return sections.map((s) => ({
    ...s,
    earlierQuotes: s.earlierQuotes.filter((q) => quoteInSource(q, earlierText)),
    laterQuotes: s.laterQuotes.filter((q) => quoteInSource(q, laterText)),
  }));
}

function deterministicInconsistencies(earlier, later, earlierSide, laterSide) {
  const items = [];
  for (const [facts, label] of [[earlier, earlierSide], [later, laterSide]]) {
    for (const issue of facts.arithmetic) {
      items.push({
        title: `${label}: ${issue.percent}% amount does not match the total`,
        lead: `The file prints ${fmtEur(issue.printed)} as ${issue.percent}% of ${fmtEur(issue.total)}.`,
        quotes: issue.excerpt ? [issue.excerpt] : [],
        impact: `${issue.percent}% of ${fmtEur(issue.total)} is ${fmtEur(issue.expected)}. The other installments should be checked against the same total before signing.`,
        theme: 'advance',
      });
    }
    if (facts.fac.conflict) {
      items.push({
        title: `${label}: FAC deadline differs between the Chinese and English text`,
        lead: `The Chinese text gives ${facts.fac.zhMonths.join(' and ')} months after the bill of lading for signing the final acceptance certificate. The English text gives ${facts.fac.enMonths.join(' and ')} months.`,
        quotes: [],
        impact: 'The two languages of this file do not state the same number of months.',
        theme: 'fac',
      });
    }
    if (facts.bond.present && facts.bond.blank) {
      items.push({
        title: `${label}: warranty bond percentage is still a placeholder`,
        lead: 'The warranty-bond passage does not contain a number, only a blank or asterisk.',
        quotes: facts.bond.excerpt ? [facts.bond.excerpt] : [],
        impact: 'The percentage is not fixed in this file.',
        theme: 'bond',
      });
    }
  }
  return items;
}

function commentSupports(point, comments) {
  const p = String(point || '');
  for (const c of comments) {
    const tokens = String(c.text).match(/[A-Za-z]{5,}|[\u4e00-\u9fff]{4,}/g) || [];
    if (tokens.some((t) => p.includes(t))) return true;
  }
  return false;
}

function fallbackCommentNotes(comments) {
  return comments.slice(0, 8).map((c, i) => {
    const who = c.author ? `${c.author}: ` : '';
    const text = c.text.replace(/\s+/g, ' ').trim();
    const clip = text.length > 280 ? `${text.slice(0, 280)}…` : text;
    return `${i + 1}. ${who}${clip}`;
  });
}

function mapCommercial(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((row) => ({
    topic: String(row.topic || row.Topic || ''),
    earlier: String(row.earlier || row.docx || row.a || ''),
    later: String(row.later || row.pdf || row.b || ''),
    assessment: String(row.assessment || row.Assessment || ''),
  })).filter((row) => row.topic || row.earlier || row.later);
}

function mapLegal(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((s) => ({
    title: String(s.title || ''),
    lead: String(s.lead || s.summary || ''),
    earlierQuotes: [].concat(s.earlierQuotes || s.docxQuotes || []),
    laterQuotes: [].concat(s.laterQuotes || s.pdfQuotes || []),
    assessment: [].concat(s.assessment || []),
  })).filter((s) => s.title);
}

function mapInconsistencies(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((s) => ({
    title: String(s.title || ''),
    lead: String(s.lead || s.issue || ''),
    quotes: [].concat(s.quotes || []),
    impact: String(s.impact || ''),
  })).filter((s) => s.title);
}

// A list field is sometimes one paragraph. Keep a list as a list, keep a
// paragraph as one item, and treat an empty value as no item.
function asTextList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    const text = value.replace(/\s+/g, ' ').trim();
    return text ? [text] : [];
  }
  return [];
}

export function verifyModelReport({
  model,
  earlierText,
  laterText,
  earlierFacts,
  laterFacts,
  earlierComments,
  laterComments,
  earlierRole,
  laterRole,
}) {
  const notes = [];
  const bodyAllowed = withCjk(allowedNumbers(earlierText, laterText, earlierFacts, laterFacts), earlierText, laterText);
  const commentText = [...earlierComments, ...laterComments].map((c) => c.text).join('\n');
  const commentAllowed = withCjk(new Set([...bodyAllowed, ...numberSetFromText(commentText)]), commentText, earlierText, laterText);

  const narrative = sanitizeField(model?.summaryNarrative || '', bodyAllowed, notes, 'executive-summary');
  const unchanged = [];
  for (const bullet of asTextList(model?.unchanged)) {
    const kept = sanitizeField(String(bullet), bodyAllowed, notes, 'unchanged-clause');
    if (!kept) continue;
    const nums = significantNumbers(kept);
    const both = numberSetFromText(earlierText);
    const laterSet = numberSetFromText(laterText);
    if (nums.some((n) => !both.has(n) || !laterSet.has(n))) {
      notes.push('Omitted an "unchanged" point whose figure is not in both files.');
      continue;
    }
    const cjk = kept.match(/[\u4e00-\u9fff]{2,}/g) || [];
    if (cjk.some((tok) => !earlierText.includes(tok) || !laterText.includes(tok))) {
      notes.push('Omitted an "unchanged" point whose Chinese is not in both files.');
      continue;
    }
    unchanged.push(kept);
  }

  const commercial = [];
  for (const row of mapCommercial(model?.commercial)) {
    const topic = sanitizeField(row.topic, bodyAllowed, notes, 'commercial topic') || row.topic.replace(/\d[\d,]*/g, '').trim();
    const earlier = sanitizeField(row.earlier, bodyAllowed, notes, 'commercial cell');
    const later = sanitizeField(row.later, bodyAllowed, notes, 'commercial cell');
    const assessment = sanitizeField(row.assessment, bodyAllowed, notes, 'commercial assessment');
    if (!earlier && !later) continue;
    commercial.push({ topic: topic || 'Difference', earlier, later, assessment });
  }
  for (const row of deterministicCommercial(earlierFacts, laterFacts)) {
    if (rowCovered(commercial, row.theme)) continue;
    commercial.push(row);
  }

  const legal = [];
  for (const section of mapLegal(model?.legal)) {
    const lead = sanitizeField(section.lead, bodyAllowed, notes, 'clause introduction');
    const earlierQuotes = quoteOrExcerpt(section.earlierQuotes, earlierText, notes, 'earlier-file');
    const laterQuotes = quoteOrExcerpt(section.laterQuotes, laterText, notes, 'later-file');
    const assessment = section.assessment
      .map((a) => sanitizeField(String(a), bodyAllowed, notes, 'clause assessment'))
      .filter(Boolean);
    if (!lead && !earlierQuotes.length && !laterQuotes.length && !assessment.length) continue;
    legal.push({ title: section.title, lead, earlierQuotes, laterQuotes, assessment });
  }
  for (const section of deterministicLegal(earlierFacts, laterFacts, earlierText, laterText)) {
    if (legal.some((s) => themeOf(s.title) === section.theme)) continue;
    legal.push(section);
  }

  const inconsistencies = [];
  for (const item of mapInconsistencies(model?.inconsistencies)) {
    const lead = sanitizeField(item.lead, bodyAllowed, notes, 'inconsistency');
    const impact = sanitizeField(item.impact, bodyAllowed, notes, 'inconsistency');
    const quotes = [...item.quotes].filter((q) => quoteInSource(q, earlierText) || quoteInSource(q, laterText));
    const dropped = item.quotes.length - quotes.length;
    if (dropped > 0) notes.push('Omitted an inconsistency quotation that is not in either contract body.');
    if (!lead && !impact && !quotes.length) continue;
    inconsistencies.push({ title: item.title, lead, quotes: quotes.map(cleanQuote), impact });
  }
  for (const item of deterministicInconsistencies(earlierFacts, laterFacts, earlierRole, laterRole)) {
    if (inconsistencies.some((s) => themeOf(`${s.title} ${s.lead}`) === item.theme)) continue;
    const quotes = item.quotes.filter((q) => quoteInSource(q, earlierText) || quoteInSource(q, laterText));
    inconsistencies.push({ ...item, quotes });
  }

  const commentNotes = [];
  let droppedComments = 0;
  for (const point of asTextList(model?.commentNotes)) {
    const text = sanitizeField(String(point), commentAllowed, notes, 'comment note');
    if (!text) continue;
    if (!commentSupports(text, [...earlierComments, ...laterComments])) {
      droppedComments += 1;
      continue;
    }
    commentNotes.push(text);
  }
  if (droppedComments) {
    notes.push(`Omitted ${droppedComments} comment summary line(s) that did not quote a Word comment.`);
  }
  const commentsUsed = commentNotes.length ? commentNotes : fallbackCommentNotes([...earlierComments, ...laterComments]);

  const noise = asTextList(model?.noise)
    .map((n) => sanitizeField(String(n), bodyAllowed, notes, 'non-substantive note'))
    .filter(Boolean);
  const openQuestions = asTextList(model?.openQuestions)
    .map((n) => sanitizeField(String(n), bodyAllowed, notes, 'open question'))
    .filter(Boolean);
  for (const issue of [...earlierFacts.arithmetic, ...laterFacts.arithmetic]) {
    const q = `Confirm the printed ${issue.percent}% figure ${fmtEur(issue.printed)}. ${issue.percent}% of the total ${fmtEur(issue.total)} is ${fmtEur(issue.expected)}.`;
    if (!openQuestions.some((line) => line.includes(fmtEur(issue.expected)))) openQuestions.push(q);
  }

  const plainIn = model?.plain || {};
  const plain = {
    parties: sanitizeField(plainIn.parties || '', bodyAllowed, notes, 'summary'),
    eachFile: sanitizeField(plainIn.eachFile || '', bodyAllowed, notes, 'summary'),
    shifts: asTextList(plainIn.shifts).map((s) => sanitizeField(String(s), bodyAllowed, notes, 'summary')).filter(Boolean),
    unchanged: sanitizeField(plainIn.unchanged || '', bodyAllowed, notes, 'summary'),
    beforeSigning: sanitizeField(plainIn.beforeSigning || '', bodyAllowed, notes, 'summary'),
  };

  if (!notes.length) {
    notes.push('Key figures in this report were checked against the extracted source text (price arithmetic, payment percentages, LD caps, warranty wording, liability exceptions, destination port). No unverified figure was left in.');
  }

  return {
    narrative,
    unchanged,
    commercial,
    legal,
    inconsistencies,
    commentNotes: commentsUsed,
    noise,
    openQuestions,
    plain,
    executorNotes: notes,
  };
}
