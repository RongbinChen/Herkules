import { extractContractFile } from './extract.js';
import { generateComparison } from './model.js';
import { convertDocxToPdf } from './pdf.js';
import { markdownToDocx } from './docx.js';
import { pairFromFiles, reportMarkdown, sideView } from './report.js';

export async function runComparison({ fileA, fileB, onProgress = () => {}, env = process.env, fetchImpl } = {}) {
  onProgress({ phase: 'extract', percent: 8 });
  const extractedA = await extractContractFile(fileA);
  const extractedB = await extractContractFile(fileB);
  if (!extractedA.text && !extractedB.text) {
    throw new Error('No text could be read from either file.');
  }

  onProgress({ phase: 'facts', percent: 18 });
  const ordered = pairFromFiles(extractedA, extractedB);

  onProgress({ phase: 'model', percent: 30, run: 1 });
  const modelRun = await generateComparison({
    earlier: ordered.earlier,
    later: ordered.later,
    onRun: (run) => onProgress({ phase: 'model', percent: Math.min(68, 28 + run * 12), run }),
    env,
    fetchImpl,
  });

  onProgress({ phase: 'verify', percent: 76 });
  const markdown = reportMarkdown({ ...ordered, modelRun });

  onProgress({ phase: 'docx', percent: 88 });
  const docx = markdownToDocx(markdown);

  onProgress({ phase: 'pdf', percent: 94 });
  let pdf = null;
  let pdfError = null;
  try {
    pdf = await convertDocxToPdf(docx, { env });
  } catch (err) {
    pdfError = err.message || 'PDF export failed.';
  }

  const earlier = sideView(ordered.earlier, 'earlier', ordered.later);
  const later = sideView(ordered.later, 'later', ordered.earlier);
  return {
    markdown,
    docx,
    pdf,
    pdfError,
    files: {
      earlier: { filename: earlier.filename, contractNo: earlier.contractNo, kind: earlier.kind, role: earlier.role },
      later: { filename: later.filename, contractNo: later.contractNo, kind: later.kind, role: later.role },
    },
    commentCount: earlier.commentCount + later.commentCount,
  };
}
