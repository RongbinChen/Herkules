// Two uploaded contracts in, a Word report and a PDF out.
//
// This is its own module. A signed-in user can compare two files without the
// contract team PIN. The login token is the same gate as Calendar, Files, and
// the rest of the app: an anonymous request is rejected. Nothing is written
// to ContractFile and the schema is unchanged. The job id is unguessable and
// is checked against the user who uploaded the files.
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { authenticateToken as defaultAuth } from '../middleware/auth.js';
import { getCompareJob, readCompareFile, startCompareJob } from '../services/contractCompare/jobs.js';

const MAX_FILE_BYTES = 40 * 1024 * 1024;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 2 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext !== '.docx' && ext !== '.pdf') {
      return cb(new Error('Only .docx and .pdf contracts can be compared'));
    }
    cb(null, true);
  },
});

function decodeName(name) {
  return Buffer.from(String(name || 'contract'), 'latin1').toString('utf8');
}

export function createCompareRouter({
  authenticateToken = defaultAuth,
  startJob = startCompareJob,
  getJob = getCompareJob,
  readJobFile = readCompareFile,
} = {}) {
  const router = express.Router();

  router.post('/', authenticateToken, (req, res) => {
    upload.fields([{ name: 'fileA', maxCount: 1 }, { name: 'fileB', maxCount: 1 }])(req, res, async (err) => {
      if (err) {
        const tooBig = err.code === 'LIMIT_FILE_SIZE';
        return res.status(400).json({ error: tooBig ? 'Each contract must be 40 MB or smaller' : err.message });
      }
      const fileA = req.files?.fileA?.[0];
      const fileB = req.files?.fileB?.[0];
      if (!fileA || !fileB) return res.status(400).json({ error: 'Upload two contracts' });
      try {
        const job = await startJob({
          userId: req.user.userId,
          fileA: { filename: decodeName(fileA.originalname), buffer: fileA.buffer },
          fileB: { filename: decodeName(fileB.originalname), buffer: fileB.buffer },
        });
        res.status(202).json(job);
      } catch (error) {
        const status = error.status || 500;
        if (status === 500) console.error('[contract-compare] start failed:', error.message);
        res.status(status).json({ error: status === 429 ? error.message : 'Failed to start comparison' });
      }
    });
  });

  router.get('/:id/download', authenticateToken, async (req, res) => {
    if (!ID_RE.test(req.params.id || '')) return res.status(400).json({ error: 'invalid id' });
    const format = req.query.format === 'pdf' ? 'pdf' : 'docx';
    const file = await readJobFile({
      id: req.params.id,
      userId: req.user.userId,
      format,
    });
    if (!file) return res.status(404).json({ error: 'Report not found' });
    const type = format === 'pdf'
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.buffer);
  });

  router.get('/:id', authenticateToken, async (req, res) => {
    if (!ID_RE.test(req.params.id || '')) return res.status(400).json({ error: 'invalid id' });
    const job = await getJob({ id: req.params.id, userId: req.user.userId });
    if (!job) return res.status(404).json({ error: 'Comparison not found' });
    res.json(job);
  });

  return router;
}
