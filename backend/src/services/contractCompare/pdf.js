// PDF is a LibreOffice export of the Word file, so the page size, footer, and
// tables are the Word layout rather than a second renderer.
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export class PdfExportError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'PdfExportError';
    this.code = code;
  }
}

export function findSoffice(env = process.env) {
  if (env.SOFFICE_PATH) return env.SOFFICE_PATH;
  for (const candidate of ['/usr/bin/soffice', '/usr/bin/libreoffice', '/usr/lib/libreoffice/program/soffice']) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* next */ }
  }
  return null;
}

export async function convertDocxToPdf(docxBuffer, deps = {}) {
  const bin = deps.soffice || findSoffice(deps.env);
  if (!bin) {
    throw new PdfExportError('LibreOffice (soffice) is not installed, so the PDF could not be exported from the Word file.', 'NO_SOFFICE');
  }
  const run = deps.execFile || execFileAsync;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'contract-report-'));
  const docxPath = path.join(dir, 'report.docx');
  try {
    await writeFile(docxPath, docxBuffer);
    await run(bin, [
      '--headless', '--norestore', '--nolockcheck', '--nologo',
      '--convert-to', 'pdf', '--outdir', dir, docxPath,
    ], { timeout: 120000 });
    return await readFile(path.join(dir, 'report.pdf'));
  } catch (err) {
    if (err instanceof PdfExportError) throw err;
    throw new PdfExportError(`LibreOffice could not export the PDF (${err.message}).`, 'EXPORT_FAILED');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
