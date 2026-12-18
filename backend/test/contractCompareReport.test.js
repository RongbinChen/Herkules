import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { analyzeContract } from '../src/services/contractCompare/facts.js';
import { generateComparison, parseModelJson } from '../src/services/contractCompare/model.js';
import { quoteInSource, unknownNumbers, verifyModelReport } from '../src/services/contractCompare/verify.js';
import { REPORT_SECTION_ORDER, renderComparisonMarkdown } from '../src/services/contractCompare/markdown.js';
import { pairFromFiles, reportMarkdown } from '../src/services/contractCompare/report.js';
import { markdownToDocx, parseMarkdownBlocks } from '../src/services/contractCompare/docx.js';
import { readZipEntries } from '../src/services/contractCompare/extract.js';
import { getCompareJob, resetCompareJobs, startCompareJob } from '../src/services/contractCompare/jobs.js';

function file(filename, kind, text, comments = []) {
  return { filename, kind, text, comments, pageCount: kind === 'pdf' ? 4 : null };
}

const earlierText = [
  'Contract No. HT-YNZL-261012-013',
  '签订日期 2026年10月 日',
  '合同总价 EUR ***',
  '20% EUR xxx',
  'CIF 广州黄埔港',
  'clause 9.7 will not exceed 8% of the Total Contract Price.',
  'clause 9.10 shall be limited to a maximum 15% of the Total Contract Price.',
  'The expiration of the warranty period shall not longer than 18 months. 因卖方过错导致无法完成验收的，则前述18个月期限不适用。',
  'shall not apply in case of product liability. (5)设备性能不达标或存在重大质量缺陷',
  'The Seller shall submit a Warranty Bond equivalent to ___ percent of the Total Contract Price.',
].join('\n');

const laterText = [
  'Contract No. HT-YNZL-261211-025',
  '签订日期 2026年  月  日',
  'Total Contract Price EUR 2,020,000.--',
  '20% of the Total Contract Price, i.e., EUR 4,040,000.--',
  '70% of the Total Contract Price, i.e., EUR 1,414,000.--',
  '10% of the Total Contract Price, i.e., EUR 202,000.--',
  'CIF 广州南沙港',
  'clause 9.7 will not exceed 6% of the Total Contract Price.',
  'clause 9.10 shall be limited to a maximum 10% of the Total Contract Price.',
  'If delayed due to the Buyer\'s responsibility, the warranty shall not be later than 18 months from readiness for shipment.',
  'shall not apply in case of product liability.',
].join('\n');

function pair() {
  return pairFromFiles(
    file('draft.docx', 'docx', earlierText, [{ id: '1', author: 'Ann', date: '', text: '买方坚持违约金上限 15%' }]),
    file('later.pdf', 'pdf', laterText, []),
  );
}

test('the later contract number is ordered after the earlier one', () => {
  const ordered = pair();
  assert.equal(ordered.earlier.file.filename, 'draft.docx');
  assert.equal(ordered.later.file.filename, 'later.pdf');
  assert.equal(ordered.orderReason, 'contract number date');
  assert.equal(ordered.later.facts.totalAmount, 2020000);
  assert.equal(ordered.later.facts.arithmetic[0].expected, 404000);
  assert.equal(ordered.earlier.facts.liability.performanceException, true);
  assert.equal(ordered.later.facts.liability.performanceException, false);
  assert.equal(ordered.earlier.facts.bond.blank, true);
});

test('an invented amount and a quotation that is not in the file are dropped', () => {
  const ordered = pair();
  const verified = verifyModelReport({
    model: {
      summaryNarrative: 'The later price is EUR 2,020,000. The seller also offered EUR 9,999,999.',
      unchanged: ['Payment is 20% then 70% then 10% in both files.'],
      commercial: [{
        topic: 'Fantasy fee',
        earlier: 'EUR 1',
        later: 'EUR 9,999,999',
        assessment: 'This fee is EUR 9,999,999.',
      }],
      legal: [{
        title: 'Made up clause',
        lead: 'The later file says something new.',
        earlierQuotes: ['this sentence was never in the draft'],
        laterQuotes: ['CIF 广州南沙港'],
        assessment: ['Port wording differs.'],
      }],
      inconsistencies: [],
      commentNotes: ['The comment records 买方坚持违约金上限.'],
      noise: [],
      openQuestions: ['Is EUR 9,999,999 real?'],
      plain: { parties: '', eachFile: '', shifts: [], unchanged: '', beforeSigning: '' },
    },
    earlierText,
    laterText,
    earlierFacts: ordered.earlier.facts,
    laterFacts: ordered.later.facts,
    earlierComments: ordered.earlier.file.comments,
    laterComments: [],
    earlierRole: 'DOCX (Draft)',
    laterRole: 'PDF (Later Version)',
  });
  assert.equal(verified.narrative.includes('9,999,999'), false);
  assert.match(verified.narrative, /2,020,000/);
  assert.equal(verified.commercial.some((row) => row.assessment.includes('9,999,999')), false);
  assert.equal(verified.legal.some((s) => s.earlierQuotes.some((q) => q.includes('never in the draft'))), false);
  assert.equal(verified.legal.some((s) => s.laterQuotes.some((q) => q.includes('南沙港'))), true);
  assert.equal(verified.openQuestions.some((q) => q.includes('9,999,999')), false);
  assert.ok(verified.commentNotes.some((n) => n.includes('买方坚持违约金上限')));
  assert.ok(verified.commercial.some((row) => row.topic.includes('20%') || row.assessment.includes('404,000')));
  assert.ok(verified.executorNotes.some((n) => /Omitted/.test(n)));
  assert.equal(quoteInSource('CIF 广州南沙港', laterText), true);
  assert.equal(quoteInSource('not in the file at all', laterText), false);
  assert.deepEqual(unknownNumbers('The fee is EUR 9,999,999.', new Set(['2020000'])), ['9999999']);
});

test('report sections stay in the required order and the broken table is one table', () => {
  const ordered = pair();
  const markdown = reportMarkdown({
    ...ordered,
    modelRun: {
      ok: true,
      parsed: { summaryNarrative: 'Both files are for the same supply.' },
      runs: [{ index: 1, model: 'qwen3.8:27b', doneReason: 'stop', evalCount: 12, promptEvalCount: 40, think: false, continued: false }],
      packetMode: 'full',
      numCtx: 160000,
      endpoint: 'http://127.0.0.1:11434',
      modelName: 'qwen3.8:27b',
      confirmedModel: 'qwen3.8:27b',
    },
  });
  let at = -1;
  for (const heading of REPORT_SECTION_ORDER) {
    const next = markdown.indexOf(heading);
    assert.ok(next > at, heading);
    at = next;
  }
  assert.match(markdown, /HT-YNZL-261012-013/);
  assert.match(markdown, /HT-YNZL-261211-025/);
  assert.match(markdown, /404,000/);
  assert.match(markdown, /南沙/);
  assert.match(markdown, /黄埔/);
  assert.match(markdown, /word\/comments\.xml/);
  assert.match(markdown, /negotiation background/i);
  assert.doesNotMatch(markdown, /\| 3\.4 \|\s*$/m);

  const broken = `
| # | Topic | DOCX (draft) | PDF (later) | Assessment |
|---|---|---|---|---|
| 3.1 | **Total price** | redacted | EUR 2,020,000 | Price filled in. |
| 3.4 |

| # | Topic | DOCX (draft) | PDF (later) | Assessment |
|---|---|---|---|---|
| 3.4 | **Port** | 黄埔 | 南沙 | Port changed. |
`;
  const blocks = parseMarkdownBlocks(broken);
  const tables = blocks.filter((b) => b.type === 'table');
  assert.equal(tables.length, 1);
  const body = tables[0].rows.slice(1).map((r) => r.join(' | ')).join('\n');
  assert.match(body, /Total price/);
  assert.match(body, /Port/);
  assert.equal(tables[0].rows.filter((r) => r[0] === '#').length, 1);
  assert.equal(tables[0].rows.some((r) => r.length < 5 || r.slice(1).every((c) => !c)), false);
});

test('a truncated model run is continued and the pieces are parsed together', async () => {
  const ordered = pair();
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    const body = JSON.parse(init.body);
    assert.equal(body.think, false);
    assert.equal(body.model, 'qwen3.8:27b');
    assert.match(url, /\/api\/generate$/);
    assert.match(url, /^http:\/\/127\.0\.0\.1:11434\//);
    if (calls === 1) {
      return {
        ok: true,
        json: async () => ({
          response: '{"summaryNarrative":"Both files ',
          done_reason: 'length',
          model: 'qwen3.8:27b',
          eval_count: 100,
          prompt_eval_count: 200,
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        response: 'cover one machine."}',
        done_reason: 'stop',
        done: true,
        model: 'qwen3.8:27b',
        eval_count: 20,
        prompt_eval_count: 30,
      }),
    };
  };
  const result = await generateComparison({
    earlier: ordered.earlier,
    later: ordered.later,
    env: { CONTRACT_COMPARE_OLLAMA_URL: 'http://127.0.0.1:11434', CONTRACT_COMPARE_MODEL: 'qwen3.8:27b' },
    fetchImpl,
  });
  assert.equal(calls, 2);
  assert.equal(result.runs[0].doneReason, 'length');
  assert.equal(result.runs[1].continued, true);
  assert.equal(result.runs[1].doneReason, 'stop');
  assert.equal(result.confirmedModel, 'qwen3.8:27b');
  assert.equal(result.parsed.summaryNarrative, 'Both files cover one machine.');
  assert.equal(parseModelJson('```json\n{"a":1}\n```').a, 1);
});

test('a job stays with the user who started it and does not reveal amounts', async () => {
  resetCompareJobs();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'compare-job-'));
  const env = { CONTRACT_COMPARE_DIR: dir };
  const started = await startCompareJob({
    userId: 7,
    team: 'WRC',
    fileA: { filename: 'a.docx', buffer: Buffer.from('a') },
    fileB: { filename: 'b.pdf', buffer: Buffer.from('b') },
    env,
    run: async ({ onProgress }) => {
      onProgress({ phase: 'model', percent: 40, run: 1 });
      return {
        markdown: '# Contract Comparison Report\n',
        docx: Buffer.from('PK'),
        pdf: Buffer.from('%PDF'),
        pdfError: null,
        files: {
          earlier: { filename: 'a.docx', contractNo: 'HT-A-260101-001', kind: 'docx', role: 'DOCX (Draft)' },
          later: { filename: 'b.pdf', contractNo: 'HT-B-260201-001', kind: 'pdf', role: 'PDF (Later Version)' },
        },
        commentCount: 3,
      };
    },
  });
  assert.equal(started.status, 'running');
  assert.equal(JSON.stringify(started).includes('EUR'), false);
  let job;
  for (let i = 0; i < 20; i++) {
    job = await getCompareJob({ id: started.id, userId: 7, team: 'WRC', env });
    if (job?.status === 'done') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(job.status, 'done');
  assert.equal(job.downloads.docx, true);
  assert.equal(job.files.earlier.contractNo, 'HT-A-260101-001');
  assert.equal(JSON.stringify(job).includes('EUR'), false);
  assert.equal(await getCompareJob({ id: started.id, userId: 8, env }), null);
  // Team is not a second gate. The person who uploaded the files can read the
  // report without a contract PIN, including when an old caller still passes one.
  const sameUser = await getCompareJob({ id: started.id, userId: 7, team: 'HRC', env });
  assert.equal(sameUser.status, 'done');
});

test('markdown renderer keeps a Chinese quotation', () => {
  const md = renderComparisonMarkdown({
    earlier: { role: 'DOCX (Draft)', short: 'DOCX', filename: 'a.docx', contractNo: 'HT-A', pageCount: null, charCount: 10, commentCount: 1 },
    later: { role: 'PDF (Later Version)', short: 'PDF', filename: 'b.pdf', contractNo: 'HT-B', pageCount: 2, charCount: 12, commentCount: 0 },
    orderReason: 'contract number date',
    executiveRows: [{ label: 'Contract No.', earlier: 'HT-A', later: 'HT-B' }],
    narrative: 'Same machine.',
    unchanged: [],
    commercial: [],
    legal: [{
      title: 'Warranty',
      lead: 'The Chinese text differs.',
      earlierQuotes: ['因卖方过错导致无法完成验收'],
      laterQuotes: ['买方的原因'],
      assessment: ['The seller-fault sentence is only in the earlier file.'],
    }],
    inconsistencies: [],
    commentNotes: [],
    noise: [],
    openQuestions: [],
    plain: {},
    executorNotes: ['Checked.'],
    modelName: 'qwen3.8:27b',
    confirmedModel: '`qwen3.8:27b`',
    endpointLabel: 'http://127.0.0.1:11434',
    runsLabel: '(1) think:false, done_reason=stop',
    packetMode: 'full',
    numCtx: 160000,
  });
  assert.match(md, /因卖方过错导致无法完成验收/);
  assert.match(md, /## 4\. Material Legal/);
  assert.match(md, /## Appendix A — Method/);
  assert.match(md, /## Appendix B — Short plain summary/);
  assert.doesNotMatch(md, /Executor note/);
});

test('plain.shifts as a list, a paragraph, or empty still writes a report without the executor note', () => {
  const ordered = pair();
  const shiftSentence = 'Price finalized, port clarified to Nansha, liability exceptions expanded to include performance failures, and liquidated damages cap adjusted.';
  const listShifts = ['The later price is EUR 2,020,000.', 'The port is 广州南沙港.'];
  const run = (parsed) => reportMarkdown({
    ...ordered,
    modelRun: {
      ok: true,
      parsed,
      runs: [{ index: 1, model: 'qwen3.8:27b', doneReason: 'stop', evalCount: 12, promptEvalCount: 40, think: false, continued: false }],
      packetMode: 'full',
      numCtx: 160000,
      endpoint: 'http://127.0.0.1:11434',
      modelName: 'qwen3.8:27b',
      confirmedModel: 'qwen3.8:27b',
    },
  });
  const parsed = (shifts, listsAsText) => ({
    summaryNarrative: 'Both files cover the same supply. The later price is EUR 2,020,000.',
    unchanged: listsAsText ? 'The warranty period is 18 months in both files.' : ['The warranty period is 18 months in both files.'],
    commercial: [],
    legal: [],
    inconsistencies: [],
    commentNotes: listsAsText ? 'The comment records 买方坚持违约金上限.' : ['The comment records 买方坚持违约金上限.'],
    noise: listsAsText ? 'Only the header spacing differs.' : ['Only the header spacing differs.'],
    openQuestions: listsAsText ? 'Confirm the destination port wording before signing.' : ['Confirm the destination port wording before signing.'],
    plain: {
      parties: 'The parties are the same in both files.',
      eachFile: 'Earlier contract HT-YNZL-261012-013. Later contract HT-YNZL-261211-025.',
      shifts,
      unchanged: 'Warranty length is unchanged.',
      beforeSigning: 'Check the installment arithmetic.',
    },
  });

  const listMd = run(parsed(listShifts, false));
  const textMd = run(parsed(shiftSentence, true));
  const emptyMd = run(parsed('', false));
  for (const markdown of [listMd, textMd, emptyMd, run(parsed(null, false)), run(parsed(undefined, false)), run(parsed([], false)), run(parsed('   ', false))]) {
    assert.match(markdown, /# Contract Comparison Report/);
    assert.match(markdown, /## 1\. Executive Summary/);
    assert.match(markdown, /## Appendix B — Short plain summary/);
    assert.doesNotMatch(markdown, /Executor note/);
    assert.doesNotMatch(markdown, /verification against source text/);
    assert.match(markdown, /Order: contract number date\.\n\n---\n\n# Contract Comparison Report: DOCX \(Draft\) vs\. PDF \(Later Version\)/);
    const doc = readZipEntries(markdownToDocx(markdown)).get('word/document.xml').toString('utf8');
    assert.equal(doc.includes('Executor note'), false);
  }

  assert.match(listMd, /^- The later price is EUR 2,020,000\.$/m);
  assert.match(listMd, /^- The port is 广州南沙港\.$/m);
  assert.match(textMd, new RegExp(`^- ${shiftSentence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.equal(textMd.split('Price finalized').length - 1, 1);
  assert.doesNotMatch(textMd, /^- P$/m);
  assert.match(textMd, /The warranty period is 18 months in both files\./);
  assert.match(textMd, /Only the header spacing differs\./);
  assert.match(textMd, /Confirm the destination port wording before signing\./);
  assert.match(textMd, /买方坚持违约金上限/);
  assert.doesNotMatch(emptyMd, /Price finalized/);
  assert.match(emptyMd, /\*\*Main substantive shifts\*\*\n- /);

  const verified = verifyModelReport({
    model: parsed(shiftSentence, true),
    earlierText,
    laterText,
    earlierFacts: ordered.earlier.facts,
    laterFacts: ordered.later.facts,
    earlierComments: ordered.earlier.file.comments,
    laterComments: [],
    earlierRole: 'DOCX (Draft)',
    laterRole: 'PDF (Later Version)',
  });
  assert.deepEqual(verified.plain.shifts, [shiftSentence]);
  assert.deepEqual(verified.unchanged, ['The warranty period is 18 months in both files.']);
  assert.deepEqual(verified.noise, ['Only the header spacing differs.']);
  assert.ok(verified.openQuestions.some((q) => q.includes('destination port')));
  assert.deepEqual(verified.commentNotes, ['The comment records 买方坚持违约金上限.']);

  const emptyVerified = verifyModelReport({
    model: parsed(null, false),
    earlierText,
    laterText,
    earlierFacts: ordered.earlier.facts,
    laterFacts: ordered.later.facts,
    earlierComments: ordered.earlier.file.comments,
    laterComments: [],
    earlierRole: 'DOCX (Draft)',
    laterRole: 'PDF (Later Version)',
  });
  assert.deepEqual(emptyVerified.plain.shifts, []);
  const listed = verifyModelReport({
    model: parsed(listShifts, false),
    earlierText,
    laterText,
    earlierFacts: ordered.earlier.facts,
    laterFacts: ordered.later.facts,
    earlierComments: ordered.earlier.file.comments,
    laterComments: [],
    earlierRole: 'DOCX (Draft)',
    laterRole: 'PDF (Later Version)',
  });
  assert.deepEqual(listed.plain.shifts, listShifts);
});
