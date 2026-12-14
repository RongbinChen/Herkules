// Comparison jobs stay out of the database. The result is a file under a
// private directory, named by a UUID, and it is served only to the same
// signed-in user that uploaded it. The contract team PIN is not a gate here.
// A restart drops a running job; the directory is removed after a few hours
// either way. Contract bytes are not written next to the stored contract library.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runComparison } from './run.js';

const memory = new Map();
const TTL_MS = 6 * 60 * 60 * 1000;
const MAX_RUNNING = 2;

export function compareDir(env = process.env) {
  return path.resolve(env.CONTRACT_COMPARE_DIR || path.join(os.tmpdir(), 'herkules-contract-compare'));
}

function jobPath(id, env) {
  return path.join(compareDir(env), id);
}

export function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    percent: job.percent,
    run: job.run || 1,
    startedAt: job.startedAt,
    error: job.error || null,
    offline: job.offline === true,
    pdfError: job.pdfError || null,
    downloads: job.downloads || { docx: false, pdf: false },
    files: job.files || null,
    commentCount: job.commentCount ?? null,
  };
}

async function writeMeta(job, env) {
  const dir = jobPath(job.id, env);
  await mkdir(dir, { recursive: true });
  const { userId, team, ...rest } = job;
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ ...rest, userId, team }));
}

export async function sweepExpired(env = process.env, now = Date.now()) {
  const root = compareDir(env);
  let names = [];
  try { names = await readdir(root); } catch { return; }
  await Promise.all(names.map(async (name) => {
    const dir = path.join(root, name);
    try {
      const info = await stat(dir);
      if (now - info.mtimeMs > TTL_MS) {
        memory.delete(name);
        await rm(dir, { recursive: true, force: true });
      }
    } catch { /* already gone */ }
  }));
}

export async function startCompareJob({ userId, team, fileA, fileB, env = process.env, run = runComparison }) {
  await sweepExpired(env);
  let running = 0;
  for (const job of memory.values()) {
    if (job.userId === userId && job.status === 'running') running += 1;
  }
  if (running >= MAX_RUNNING) {
    const err = new Error('A comparison is already running. Wait for it to finish.');
    err.status = 429;
    throw err;
  }
  const id = randomUUID();
  const job = {
    id,
    userId,
    team,
    status: 'running',
    phase: 'extract',
    percent: 5,
    run: 1,
    startedAt: new Date().toISOString(),
    error: null,
    offline: false,
    pdfError: null,
    downloads: { docx: false, pdf: false },
    files: null,
    commentCount: null,
  };
  memory.set(id, job);
  await writeMeta(job, env);

  const onProgress = (patch) => {
    Object.assign(job, patch);
    writeMeta(job, env).catch(() => {});
  };

  run({ fileA, fileB, onProgress, env }).then(async (result) => {
    const dir = jobPath(id, env);
    await writeFile(path.join(dir, 'report.docx'), result.docx);
    await writeFile(path.join(dir, 'report.md'), result.markdown);
    if (result.pdf) await writeFile(path.join(dir, 'report.pdf'), result.pdf);
    job.status = 'done';
    job.phase = 'done';
    job.percent = 100;
    job.downloads = { docx: true, pdf: Boolean(result.pdf) };
    job.pdfError = result.pdfError;
    job.files = result.files;
    job.commentCount = result.commentCount;
    await writeMeta(job, env);
  }).catch(async (err) => {
    job.status = 'error';
    job.phase = 'error';
    job.offline = err.offline === true;
    job.error = err.offline
      ? 'The local comparison model is offline.'
      : 'The comparison failed before a report could be written.';
    console.error(`[contract-compare] ${id} failed: ${err.message}`);
    await writeMeta(job, env).catch(() => {});
  });

  return publicJob(job);
}

async function loadJob(id, env) {
  if (memory.has(id)) return memory.get(id);
  try {
    const raw = await readFile(path.join(jobPath(id, env), 'meta.json'), 'utf8');
    const job = JSON.parse(raw);
    if (job.status === 'running') {
      job.status = 'error';
      job.error = 'The comparison was interrupted by a server restart.';
    }
    memory.set(id, job);
    return job;
  } catch {
    return null;
  }
}

function owns(job, userId) {
  return Boolean(job) && job.userId === userId;
}

export async function getCompareJob({ id, userId, env = process.env }) {
  const job = await loadJob(id, env);
  if (!owns(job, userId)) return null;
  return publicJob(job);
}

export async function readCompareFile({ id, userId, format, env = process.env }) {
  const job = await loadJob(id, env);
  if (!owns(job, userId)) return null;
  if (job.status !== 'done') return null;
  const name = format === 'pdf' ? 'report.pdf' : 'report.docx';
  if (format === 'pdf' && !job.downloads?.pdf) return null;
  const full = path.resolve(jobPath(id, env), name);
  const root = path.resolve(jobPath(id, env));
  if (!full.startsWith(`${root}${path.sep}`)) return null;
  try {
    const buffer = await readFile(full);
    return { buffer, filename: format === 'pdf' ? 'contract-comparison-report.pdf' : 'contract-comparison-report.docx' };
  } catch {
    return null;
  }
}

export function resetCompareJobs() {
  memory.clear();
}
