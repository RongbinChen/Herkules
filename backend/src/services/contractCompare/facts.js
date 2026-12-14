// Figures and clauses read from the contract text itself, before any model
// output is trusted. The report may state one of these only when it was found
// here, or when it is the arithmetic result of figures found here.

const CONTRACT_NO = /\b([A-Z]{2,}-[A-Z0-9]{2,}-\d{6}-\d{2,})\b/g;

// 2,020,000.-- and 30,000 are grouped with commas. 30.000,00 is grouped with
// dots and a decimal comma. A bare 30.000 is a thousand, not thirty.
export function normalizeAmount(raw) {
  if (raw == null) return null;
  let s = String(raw).trim().replace(/\.--$/, '').replace(/\.-$/, '').replace(/\.$/, '').replace(/\s/g, '');
  if (!s) return null;
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    s = comma > dot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (comma >= 0) {
    if (!/^\d{1,3}(,\d{3})+$/.test(s)) return null;
    s = s.replace(/,/g, '');
  } else if (dot >= 0) {
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    else if (!/^\d+\.\d{1,2}$/.test(s)) return null;
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(n);
}

export function contractNumbers(text) {
  const counts = new Map();
  for (const m of String(text).matchAll(CONTRACT_NO)) {
    counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([no]) => no);
}

// HT-YNZL-261012-013 → 2026-10-12. Used only to decide which file is earlier.
export function contractNumberDate(no) {
  const m = /-(\d{2})(\d{2})(\d{2})-/.exec(String(no || ''));
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return (2000 + Number(m[1])) * 10000 + month * 100 + day;
}

export function signatureDate(text) {
  const m = /(\d{4})[ \t\u3000]*年[ \t\u3000]*(\d{1,2})?[ \t\u3000]*月[ \t\u3000]*(\d{1,2})?[ \t\u3000]*日/.exec(String(text));
  if (!m) return null;
  const year = Number(m[1]);
  const month = m[2] ? Number(m[2]) : null;
  const day = m[3] ? Number(m[3]) : null;
  const monthText = month ? String(month) : 'blank';
  const dayText = day ? String(day) : 'blank';
  return {
    year,
    month,
    day,
    label: `${year} (month ${monthText}, day ${dayText})`,
  };
}

function excerptAround(text, index, radius = 220) {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

export function findPayments(text) {
  const src = String(text);
  const payments = [];
  // Installments in these contracts are written "20%, i.e. EUR …" / "20%，即…".
  // A nearby guarantee ("20% of the price" next to "EUR 30,000") is not one.
  const re = /(\d{1,2}(?:\.\d+)?)\s*%([^%]{0,90}?)(?:即|i\.e\.?,?)\s*(?:(?:EUR|€|欧元)\s*)?([0-9][0-9,.\s]*\d|[xX*]{2,}|—{2,})/gi;
  let m;
  while ((m = re.exec(src))) {
    const percent = Number(m[1]);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) continue;
    const rawAmount = m[3];
    const placeholder = /[xX*]{2,}|—{2,}/.test(rawAmount);
    const amount = placeholder ? null : normalizeAmount(rawAmount);
    if (!placeholder && (amount == null || amount < 1000)) continue;
    payments.push({
      percent,
      amount,
      placeholder,
      excerpt: excerptAround(src, m.index, 180),
    });
  }
  // One row per percent: keep the first concrete amount, else the placeholder.
  const byPercent = new Map();
  for (const p of payments) {
    const prev = byPercent.get(p.percent);
    if (!prev) byPercent.set(p.percent, p);
    else if (prev.amount == null && p.amount != null) byPercent.set(p.percent, p);
  }
  return [...byPercent.values()].sort((a, b) => b.percent - a.percent);
}

export function findTotalAmount(text) {
  const src = String(text);
  const labeled = [];
  // "合同总价" is sometimes broken by a line wrap ("合同总 价"). The figure has
  // to be large: a clause number beside the words is not a price.
  const re = /(?:Total Contract Price|合同总\s*价|合同价格)([\s\S]{0,180}?)(?:EUR|€|欧元)\s*([0-9][0-9,.\s]*\d)/gi;
  let m;
  while ((m = re.exec(src))) {
    const amount = normalizeAmount(m[2]);
    if (amount != null && amount >= 10000) labeled.push({ amount, excerpt: excerptAround(src, m.index, 120) });
  }
  const cover = /(?:EUR|€|欧元)\s*([0-9][0-9,.\s]*\d\s*(?:\.--)?)/gi;
  while ((m = cover.exec(src))) {
    const amount = normalizeAmount(m[1]);
    const near = src.slice(Math.max(0, m.index - 80), m.index + 40);
    if (amount != null && amount >= 100000 && /总\s*价|Total Contract Price|amounts to|进口设备|大写/i.test(near)) {
      labeled.push({ amount, excerpt: excerptAround(src, m.index, 80) });
    }
  }
  return labeled;
}

export function paymentArithmetic(totalAmount, payments) {
  if (totalAmount == null) return [];
  const issues = [];
  for (const p of payments) {
    if (p.amount == null || p.placeholder) continue;
    const expected = Math.round(totalAmount * p.percent / 100);
    if (Math.abs(expected - p.amount) > 1) {
      issues.push({
        percent: p.percent,
        printed: p.amount,
        expected,
        total: totalAmount,
        excerpt: p.excerpt,
      });
    }
  }
  return issues;
}

// Prefer a labeled total. If two installments imply the same total and a
// labeled figure agrees, use it. A single mistyped installment must not become
// the total: 20% printed as 4,040,000 would imply 20,200,000, while 70% and 10%
// both imply 2,020,000.
export function resolveTotal(labeled, payments) {
  const votes = new Map();
  for (const p of payments) {
    if (p.amount == null || p.placeholder || p.amount < 1000 || !p.percent) continue;
    if (p.percent < 5 || p.percent > 90) continue;
    const implied = Math.round(p.amount / (p.percent / 100));
    votes.set(implied, (votes.get(implied) || 0) + 1);
  }
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  // Two installments that imply the same total beat a mistyped third figure,
  // even when the cover line was missed or the typo was labeled "total".
  if (ranked.length && ranked[0][1] >= 2) return ranked[0][0];
  const labeledSet = new Set(labeled.map((x) => x.amount));
  for (const [amount, count] of ranked) {
    if (count >= 1 && labeledSet.has(amount)) return amount;
  }
  const big = labeled.filter((x) => x.amount >= 100000);
  return big.length ? big[0].amount : null;
}

export function destinationPorts(text) {
  const src = String(text);
  const zh = [];
  const en = [];
  if (src.includes('黄埔')) zh.push('黄埔');
  if (src.includes('南沙')) zh.push('南沙');
  if (/Huangpu/i.test(src)) en.push('Huangpu');
  if (/Nansha/i.test(src)) en.push('Nansha');
  return { zh, en };
}

function firstCap(text, clauseRe) {
  const re = new RegExp(clauseRe, 'gi');
  let m;
  while ((m = re.exec(text))) {
    const window = text.slice(m.index, Math.min(text.length, m.index + 700));
    const cap = /(?:not exceed|limited to(?: a maximum)?|maximum of|不得超过|不超过|最高不超过|最高)[\s\S]{0,60}?(\d{1,2}(?:\.\d+)?)\s*%/i.exec(window);
    if (cap) return Number(cap[1]);
  }
  return null;
}

export function ldCaps(text) {
  return {
    clause97: firstCap(text, '9\\.7'),
    // Some drafts never print "9.10". The aggregate cap is the sentence that
    // names clauses 9.7 and 9.8 together.
    clause910: firstCap(text, '9\\.10|9\\.7\\s*and\\s*9\\.8|9\\.7\\s*和\\s*9\\.8'),
  };
}

function sentenceExcerpt(src, index, before, after) {
  let start = Math.max(0, index - before);
  const period = src.lastIndexOf('。', index - 1);
  const line = src.lastIndexOf('\n', index - 1);
  const boundary = Math.max(period, line);
  if (boundary >= start) start = boundary + 1;
  return src.slice(start, Math.min(src.length, index + after)).replace(/\s+/g, ' ').trim();
}

export function warrantySignals(text) {
  const src = String(text);
  const re = /9\.4|质保期|expiration of the warranty|warranty period|买方的原因|Buyer['’]s responsibility/gi;
  let excerpt = '';
  let best = -1;
  let m;
  while ((m = re.exec(src))) {
    const slice = sentenceExcerpt(src, m.index, 40, 320);
    const score = (/18|十八/.test(slice) ? 2 : 0)
      + (/过错|不适用|不适应|shall not apply|买方的原因|Buyer['’]s responsibility/i.test(slice) ? 2 : 0);
    if (score > best) { best = score; excerpt = slice; }
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  const sellerFaultWaiver = /卖方[^。]{0,40}过错|因卖方/.test(excerpt)
    && /不适用|不适应|shall not apply/i.test(excerpt);
  const buyerDelayCap = /买方的原因|Buyer['’]s responsibility/i.test(excerpt);
  return { excerpt, sellerFaultWaiver, buyerDelayCap };
}

export function liabilitySignals(text) {
  const src = String(text);
  const idx = src.search(/shall not apply|责任限制|第\s*16\s*章|Chapter 16/i);
  const excerpt = idx < 0 ? '' : src.slice(idx, idx + 800).replace(/\s+/g, ' ').trim();
  return {
    excerpt,
    performanceException: src.includes('设备性能不达标'),
  };
}

export function bondSignals(text) {
  const src = String(text);
  const re = /Warranty Bond|质保保函|质保金|质量保证金/gi;
  let best = null;
  let m;
  while ((m = re.exec(src))) {
    const excerpt = src.slice(Math.max(0, m.index - 60), m.index + 520).replace(/\s+/g, ' ').trim();
    const blank = /\*{1,3}\s*%|_{2,}\s*percent|%\s*\*{1,3}/.test(excerpt);
    const pct = /(\d{1,2}(?:\.\d+)?)\s*(?:%|percent\b)/i.exec(excerpt);
    const percent = pct ? Number(pct[1]) : null;
    // The table of contents names the chapter and has no figure. Prefer the
    // clause that actually states a percentage or a blank.
    const score = (blank ? 4 : 0) + (percent != null ? 3 : 0) + (/equivalent to|金额为合同总价|14\.1/.test(excerpt) ? 2 : 0);
    if (!best || score > best.score) best = { excerpt, blank, percent: blank ? null : percent, score };
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  if (!best || best.score < 2) return { present: Boolean(best), blank: false, percent: null, excerpt: '' };
  return { present: true, blank: best.blank, percent: best.percent, excerpt: best.excerpt };
}

export function facMonths(text) {
  const src = String(text);
  const zh = new Set();
  const en = new Set();
  // The final-acceptance alternative only. The L/C validity and the warranty
  // cap also count months from the bill of lading, and they are not this clause.
  for (const m of src.matchAll(/提单日期后\s*(\d+)\s*个\s*月内签署最终验收/g)) zh.add(Number(m[1]));
  for (const m of src.matchAll(/within\s+(\d+)\s+months?\s+after\s+date\s+of\s+B\/L/gi)) {
    const window = src.slice(Math.max(0, m.index - 220), m.index + 80);
    if (/Final Acceptance|最终验收|验收证书/.test(window)) en.add(Number(m[1]));
  }
  const zhMonths = [...zh];
  const enMonths = [...en];
  const conflict = zhMonths.length > 0 && enMonths.length > 0
    && (zhMonths.some((n) => !enMonths.includes(n)) || enMonths.some((n) => !zhMonths.includes(n)));
  return { zhMonths, enMonths, conflict };
}

export function priceIsRedacted(text) {
  return /(?:EUR|€|欧元)\s*[*xX]{2,}|[*xX]{2,}\s*(?:欧元|万元)|即\s*xxx/i.test(String(text));
}

export function analyzeContract(file) {
  const text = file.text || '';
  const numbers = contractNumbers(text);
  const labeled = findTotalAmount(text);
  const payments = findPayments(text);
  const totalAmount = resolveTotal(labeled, payments);
  const signature = signatureDate(text);
  return {
    filename: file.filename,
    kind: file.kind,
    pageCount: file.pageCount,
    charCount: text.length,
    commentCount: (file.comments || []).length,
    contractNo: numbers[0] || null,
    contractNoDate: contractNumberDate(numbers[0]),
    signature,
    totalAmount,
    redacted: totalAmount == null && priceIsRedacted(text),
    payments,
    arithmetic: paymentArithmetic(totalAmount, payments),
    ports: destinationPorts(text),
    ld: ldCaps(text),
    warranty: warrantySignals(text),
    liability: liabilitySignals(text),
    bond: bondSignals(text),
    fac: facMonths(text),
  };
}

export function orderPair(a, b) {
  const da = a.facts.contractNoDate;
  const db = b.facts.contractNoDate;
  if (da && db && da !== db) {
    return da < db
      ? { earlier: a, later: b, orderReason: 'contract number date' }
      : { earlier: b, later: a, orderReason: 'contract number date' };
  }
  return { earlier: a, later: b, orderReason: 'upload order' };
}

export function roleLabel(file, side) {
  const kind = file.kind === 'pdf' ? 'PDF' : 'DOCX';
  const role = side === 'earlier' ? 'Draft' : 'Later Version';
  return `${kind} (${role})`;
}

export function shortKind(file, other) {
  const kind = file.kind === 'pdf' ? 'PDF' : 'DOCX';
  if (file.kind === other.kind) return null;
  return kind;
}

export function eur(n) {
  if (n == null || !Number.isFinite(n)) return null;
  return `EUR ${n.toLocaleString('en-US')}`;
}
