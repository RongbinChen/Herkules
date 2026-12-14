// Turns extractor facts and a checked model reply into the Markdown report.
// Section order and the Word/PDF layout live in markdown.js and docx.js.
import { analyzeContract, orderPair, roleLabel, shortKind } from './facts.js';
import { executiveRows, verifyModelReport } from './verify.js';
import { renderComparisonMarkdown } from './markdown.js';
import { endpointLabel, formatRuns } from './model.js';

export function sideView(entry, side, other) {
  const kindShort = shortKind(entry.file, other.file);
  return {
    filename: entry.file.filename,
    kind: entry.file.kind,
    role: roleLabel(entry.file, side),
    short: kindShort || (side === 'earlier' ? 'Earlier' : 'Later'),
    contractNo: entry.facts.contractNo,
    pageCount: entry.facts.pageCount,
    charCount: entry.facts.charCount,
    commentCount: entry.facts.commentCount,
  };
}

export function buildReport({ earlier, later, orderReason, modelRun }) {
  const verified = verifyModelReport({
    model: modelRun?.parsed || null,
    earlierText: earlier.file.text,
    laterText: later.file.text,
    earlierFacts: earlier.facts,
    laterFacts: later.facts,
    earlierComments: earlier.file.comments || [],
    laterComments: later.file.comments || [],
    earlierRole: roleLabel(earlier.file, 'earlier'),
    laterRole: roleLabel(later.file, 'later'),
  });
  const notes = [...verified.executorNotes];
  if (modelRun && !modelRun.ok) {
    notes.unshift('The model reply was not valid JSON. Narrative claims from that reply were not copied. The sections below use only the source check.');
  }
  const endpoint = modelRun?.endpoint || '';
  return {
    earlier: sideView(earlier, 'earlier', later),
    later: sideView(later, 'later', earlier),
    orderReason,
    executiveRows: executiveRows(earlier.facts, later.facts),
    narrative: verified.narrative,
    unchanged: verified.unchanged,
    commercial: verified.commercial,
    legal: verified.legal,
    inconsistencies: verified.inconsistencies,
    commentNotes: verified.commentNotes,
    noise: verified.noise,
    openQuestions: verified.openQuestions,
    plain: verified.plain,
    executorNotes: notes,
    modelName: modelRun?.modelName || 'qwen3.8:27b',
    confirmedModel: modelRun?.confirmedModel ? `\`${modelRun.confirmedModel}\`` : 'not returned',
    endpointLabel: endpoint ? endpointLabel(endpoint) : 'not called',
    runsLabel: formatRuns(modelRun?.runs),
    packetMode: modelRun?.packetMode || 'full',
    numCtx: modelRun?.numCtx || Number(process.env.CONTRACT_COMPARE_NUM_CTX || 160000),
  };
}

export function reportMarkdown(input) {
  return renderComparisonMarkdown(buildReport(input));
}

export function pairFromFiles(fileA, fileB) {
  const a = { file: fileA, facts: analyzeContract(fileA) };
  const b = { file: fileB, facts: analyzeContract(fileB) };
  return orderPair(a, b);
}
