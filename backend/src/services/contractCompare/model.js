// Comparison runs on the DGX local model through Ollama's generate API.
//
// This process is the Herkules API. In production that process is on the
// Lightsail VPS in Tokyo, which is not the DGX. The DGX (spark-4474) has no
// public address — it sits behind a Mihomo TUN — and Ollama there listens on
// 127.0.0.1:11434 of the DGX itself. Nothing in this module opens that port
// on a public interface, and the default URL is loopback only.
//
// What production needs, and what this change does not configure:
//   1. On the DGX, keep Ollama bound to 127.0.0.1 (not 0.0.0.0).
//   2. From the DGX, publish it onto the VPS loopback with a reverse SSH
//      tunnel, the same pattern as DGX_WAKE_URL (port 9099) and the file
//      library (port 9101). Example, choosing 11435 so it does not collide
//      with anything else on the VPS:
//        ssh -N -R 127.0.0.1:11435:127.0.0.1:11434 ubuntu@<vps>
//   3. On the VPS .env only (not in deploy scripts, nginx, or this repo):
//        CONTRACT_COMPARE_OLLAMA_URL=http://127.0.0.1:11435
//      CONTRACT_COMPARE_MODEL defaults to qwen3.8:27b.
//   4. LibreOffice (`soffice`) on the VPS. It exports the PDF and, when
//      pdftotext is not installed, it also reads PDF contracts. Carlito is
//      bundled with this app and aliased to Calibri for that export only.
//      Chinese still uses the system's Noto Sans CJK SC.
// A tunnel that is down fails the comparison. It does not fall back to a
// cloud model, and it does not copy an unchecked draft into the report.

const DEFAULT_BASE = 'http://127.0.0.1:11434';
const DEFAULT_MODEL = 'qwen3.8:27b';
const DEFAULT_CTX = 160000;
const DEFAULT_PREDICT = 8192;
const MAX_RUNS = 4;

export class ModelUnreachableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModelUnreachableError';
    this.offline = true;
  }
}

export function ollamaBaseUrl(env = process.env) {
  return String(env.CONTRACT_COMPARE_OLLAMA_URL || env.OLLAMA_URL || DEFAULT_BASE).replace(/\/$/, '');
}

export function compareModelName(env = process.env) {
  return env.CONTRACT_COMPARE_MODEL || DEFAULT_MODEL;
}

export function endpointLabel(url) {
  try {
    const host = new URL(url).hostname;
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return url;
  } catch { /* fall through */ }
  return 'the configured loopback Ollama URL';
}

function clip(text, max) {
  const s = String(text || '');
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n\n[truncated for the model packet, ${s.length - max} characters not sent]`;
}

const ANCHORS = [
  '合同总价', 'Total Contract Price', '合同价格', 'EUR', '欧元',
  '预付款', 'advance', '信用证', 'L/C', '黄埔', '南沙', 'Nansha', 'Huangpu',
  '质保', 'warranty', '9.4', '9.7', '9.10',
  '违约金', 'liquidated', '责任', 'shall not apply', '设备性能不达标',
  '质保金', 'Warranty Bond', '目的港', 'CIF', '验收', 'FAC', '提单',
];

export function buildPacket(file, { full }) {
  const text = file.text || '';
  if (full || text.length <= 100000) return { mode: 'full', body: text };
  const ranges = [[0, Math.min(text.length, 12000)]];
  for (const anchor of ANCHORS) {
    let from = 0;
    while (from < text.length) {
      const at = text.indexOf(anchor, from);
      if (at < 0) break;
      ranges.push([Math.max(0, at - 1500), Math.min(text.length, at + 1500)]);
      from = at + anchor.length;
      if (ranges.length > 80) break;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const range of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && range[0] <= prev[1]) prev[1] = Math.max(prev[1], range[1]);
    else merged.push([...range]);
  }
  const body = clip(merged.map(([a, b]) => text.slice(a, b)).join('\n\n----\n\n'), 90000);
  return { mode: 'excerpts', body };
}

function commentBlock(comments) {
  if (!comments?.length) return '(none)';
  return comments.map((c, i) => `${i + 1}. ${c.author ? `[${c.author}] ` : ''}${c.text}`).join('\n');
}

function factsBrief(facts) {
  return JSON.stringify({
    contractNo: facts.contractNo,
    signature: facts.signature,
    totalAmount: facts.totalAmount,
    redacted: facts.redacted,
    payments: facts.payments.map((p) => ({ percent: p.percent, amount: p.amount, placeholder: p.placeholder })),
    arithmetic: facts.arithmetic,
    ports: facts.ports,
    ld: facts.ld,
    warrantyFlags: {
      sellerFaultWaiver: facts.warranty.sellerFaultWaiver,
      buyerDelayCap: facts.warranty.buyerDelayCap,
    },
    liabilityPerformanceException: facts.liability.performanceException,
    bond: { blank: facts.bond.blank, percent: facts.bond.percent },
    fac: facts.fac,
    pageCount: facts.pageCount,
    commentCount: facts.commentCount,
  });
}

export function buildPrompt({ earlier, later, packetMode }) {
  return `You compare two versions of one supply contract for a report. Write English. Copy Chinese from the source exactly; do not translate a quotation.

The earlier file is ${earlier.file.filename} (${earlier.facts.kind}). The later file is ${later.file.filename} (${later.facts.kind}).
Extractor findings below were computed from the text. If they disagree with your reading, trust them for numbers. Do not invent a price, percentage, port, date, or clause that is not in the packet.

EARLIER EXTRACTOR FINDINGS
${factsBrief(earlier.facts)}

LATER EXTRACTOR FINDINGS
${factsBrief(later.facts)}

EARLIER CONTRACT TEXT (${packetMode})
${earlier.packet}

LATER CONTRACT TEXT (${packetMode})
${later.packet}

EARLIER WORD COMMENTS (negotiation notes only — not contract terms)
${commentBlock(earlier.file.comments)}

LATER WORD COMMENTS (negotiation notes only — not contract terms)
${commentBlock(later.file.comments)}

Return one JSON object and nothing else. Strings may contain Markdown bold. Quotations must be verbatim substrings of the file you attribute them to.
{
  "summaryNarrative": "one English paragraph on the parties, the equipment, whether the chapter structure matches, and the direction of change",
  "unchanged": ["bullet: a clause that is substantively the same, with any Chinese names copied from both texts"],
  "commercial": [{"topic": "", "earlier": "", "later": "", "assessment": ""}],
  "legal": [{"title": "", "lead": "", "earlierQuotes": ["verbatim"], "laterQuotes": ["verbatim"], "assessment": [""]}],
  "inconsistencies": [{"title": "which file", "lead": "", "quotes": ["verbatim"], "impact": ""}],
  "commentNotes": ["a note that quotes words from a Word comment; never present a comment as a signed term"],
  "noise": ["formatting or typo that does not change rights"],
  "openQuestions": ["a question to settle before signing"],
  "plain": {"parties": "", "eachFile": "", "shifts": [""], "unchanged": "", "beforeSigning": ""}
}`;
}

export function continuationPrompt(soFar) {
  const tail = soFar.slice(-2500);
  return `The previous JSON answer was cut off by the token limit. Continue it exactly, starting at the cutoff. Do not repeat earlier text. Do not open a new JSON object. Do not add a preamble.\n\nThe answer so far ends with:\n${tail}`;
}

export function parseModelJson(raw) {
  let s = String(raw || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function callGenerate({ baseUrl, model, prompt, numCtx, numPredict, timeoutMs, fetchImpl, signal }) {
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        stream: false,
        think: false,
        options: { temperature: 0, num_ctx: numCtx, num_predict: numPredict },
      }),
      signal: signal || AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ModelUnreachableError(`The local comparison model is offline (${err.name || 'fetch failed'}).`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const snippet = body.slice(0, 180);
    if (res.status === 404 || /model/.test(snippet) && /not found/i.test(snippet)) {
      throw new ModelUnreachableError(`The local comparison model is offline (HTTP ${res.status}).`);
    }
    const error = new Error(`Ollama returned HTTP ${res.status}`);
    error.status = res.status;
    error.body = snippet;
    throw error;
  }
  return res.json();
}

export async function generateComparison({ earlier, later, onRun = () => {}, env = process.env, fetchImpl = globalThis.fetch }) {
  const baseUrl = ollamaBaseUrl(env);
  const model = compareModelName(env);
  let numCtx = Number(env.CONTRACT_COMPARE_NUM_CTX || DEFAULT_CTX);
  const numPredict = Number(env.CONTRACT_COMPARE_NUM_PREDICT || DEFAULT_PREDICT);
  const timeoutMs = Number(env.CONTRACT_COMPARE_TIMEOUT_MS || 15 * 60 * 1000);
  const full = earlier.file.text.length <= 100000 && later.file.text.length <= 100000;
  let earlierPacket = buildPacket(earlier.file, { full });
  let laterPacket = buildPacket(later.file, { full });
  let packetMode = earlierPacket.mode === 'full' && laterPacket.mode === 'full' ? 'full' : 'excerpts';

  const runs = [];
  let assembled = '';
  let prompt = buildPrompt({
    earlier: { ...earlier, packet: earlierPacket.body },
    later: { ...later, packet: laterPacket.body },
    packetMode,
  });

  for (let i = 0; i < MAX_RUNS; i++) {
    onRun(i + 1);
    let data;
    try {
      data = await callGenerate({ baseUrl, model, prompt, numCtx, numPredict, timeoutMs, fetchImpl });
    } catch (err) {
      const tooBig = err.status === 400 && /context|num_ctx|truncate/i.test(err.body || '');
      if (!tooBig || i > 0) throw err;
      numCtx = Math.min(numCtx, 32768);
      earlierPacket = buildPacket(earlier.file, { full: false });
      laterPacket = buildPacket(later.file, { full: false });
      packetMode = 'excerpts';
      prompt = buildPrompt({
        earlier: { ...earlier, packet: earlierPacket.body },
        later: { ...later, packet: laterPacket.body },
        packetMode,
      });
      data = await callGenerate({ baseUrl, model, prompt, numCtx, numPredict, timeoutMs, fetchImpl });
    }
    const doneReason = data.done_reason || (data.done === false ? 'length' : 'stop');
    runs.push({
      index: runs.length + 1,
      model: data.model || model,
      doneReason,
      evalCount: data.eval_count ?? null,
      promptEvalCount: data.prompt_eval_count ?? null,
      think: false,
      continued: runs.length > 0,
    });
    assembled += String(data.response || '');
    if (doneReason !== 'length') break;
    prompt = continuationPrompt(assembled);
  }

  const parsed = parseModelJson(assembled);
  return {
    parsed,
    ok: Boolean(parsed),
    runs,
    packetMode,
    numCtx,
    endpoint: baseUrl,
    modelName: model,
    confirmedModel: runs[0]?.model || model,
  };
}

export function formatRuns(runs) {
  if (!runs?.length) return 'The model was not called.';
  return runs.map((run) => {
    const head = run.continued ? `(${run.index}) continuation with \`think:false\`` : `(${run.index}) \`think:false\``;
    const counts = [
      run.evalCount != null ? `eval_count=${run.evalCount}` : null,
      run.promptEvalCount != null ? `prompt_eval_count=${run.promptEvalCount}` : null,
    ].filter(Boolean).join(', ');
    return `${head}, done_reason=${run.doneReason}${counts ? `, ${counts}` : ''}`;
  }).join('; ');
}
