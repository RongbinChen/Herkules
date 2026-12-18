// PDF is a LibreOffice export of the Word file, so the page size, footer, and
// tables are the Word layout rather than a second renderer.
//
// The docx asks for Calibri. Calibri is not licensed for us to embed, and on
// the production VPS `fc-match Calibri` is DejaVu Sans, which reflows the
// report. Carlito is the metric-compatible substitute the delivered sample
// actually embeds. The four Carlito files are shipped under
// backend/assets/fonts/carlito (SIL OFL). This process points fontconfig at
// that directory only for the soffice export, and aliases Calibri to Carlito.
// No system font package has to be installed on the VPS.
//
// Chinese still comes from Noto Sans CJK SC when that family is already on
// the machine (it is the face in the delivered PDF). This module does not
// bundle that font; it is large, and installing it is a system package.
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

export function carlitoDir() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../assets/fonts/carlito');
}

// A private fontconfig so this soffice sees the bundled Carlito and prefers it
// for Calibri, without changing the machine's font configuration.
export function fontconfigXml(fontDir) {
  return `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>${fontDir}</dir>
  <alias binding="strong">
    <family>Calibri</family>
    <prefer><family>Carlito</family></prefer>
  </alias>
</fontconfig>
`;
}

export async function runSoffice(bin, args, { execFile: run = execFileAsync, timeout = 120000, dir }) {
  const profile = path.join(dir, 'lo-profile');
  await mkdir(profile, { recursive: true });
  const confPath = path.join(dir, 'fonts.conf');
  await writeFile(confPath, fontconfigXml(carlitoDir()));
  await run(bin, [
    '--headless', '--norestore', '--nolockcheck', '--nologo',
    `-env:UserInstallation=file://${profile}`,
    ...args,
  ], {
    timeout,
    env: { ...process.env, FONTCONFIG_FILE: confPath },
  });
}

export async function convertDocxToPdf(docxBuffer, deps = {}) {
  const bin = deps.soffice || findSoffice(deps.env);
  if (!bin) {
    throw new PdfExportError('LibreOffice (soffice) is not installed, so the PDF could not be exported from the Word file.', 'NO_SOFFICE');
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'contract-report-'));
  const docxPath = path.join(dir, 'report.docx');
  try {
    await writeFile(docxPath, docxBuffer);
    await runSoffice(bin, ['--convert-to', 'pdf', '--outdir', dir, docxPath], {
      execFile: deps.execFile,
      dir,
    });
    return await readFile(path.join(dir, 'report.pdf'));
  } catch (err) {
    if (err instanceof PdfExportError) throw err;
    throw new PdfExportError(`LibreOffice could not export the PDF (${err.message}).`, 'EXPORT_FAILED');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
