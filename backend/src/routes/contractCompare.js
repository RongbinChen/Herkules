// Two uploaded contracts in, a Word report and a PDF out.
//
// The unlock token is the same gate as the rest of Contracts: the report
// quotes prices, so it is not readable without the team PIN (or an exempt
// session). Nothing is written to ContractFile and the schema is unchanged.
// The job id is unguessable and is checked against the user and the team.
import multer from 'multer';
import path from 'node:path';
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

function handlers({ authenticateToken, requireUnlock }) {
  return {
    start: [authenticateToken, requireUnlock, (req, res) => {
      upload.fields([{ name: 'fileA', maxCount: 1 }, { name: 'fileB', maxCount: 1 }])(req, res, async (err) => {
        if (err) {
          const tooBig = err.code === 'LIMIT_FILE_SIZE';
          return res.status(400).json({ error: tooBig ? 'Each contract must be 40 MB or smaller' : err.message });
        }
        const fileA = req.files?.fileA?.[0];
        const fileB = req.files?.fileB?.[0];
        if (!fileA || !fileB) return res.status(400).json({ error: 'Upload two contracts' });
        try {
          const job = await startCompareJob({
            userId: req.user.userId,
            team: req.contractTeam,
            fileA: { filename: decodeName(fileA.originalname), buffer: fileA.buffer },
            fileB: { filename: decodeName(fileB.originalname), buffer: fileB.buffer },
          });
          res.status(202).json(job);
        } catch (error) {
          const status = error.status || 500;
          if (status === 500) console.error('[contracts] compare start failed:', error.message);
          res.status(status).json({ error: status === 429 ? error.message : 'Failed to start comparison' });
        }
      });
    }],
    status: [authenticateToken, requireUnlock, async (req, res) => {
      if (!ID_RE.test(req.params.id || '')) return res.status(400).json({ error: 'invalid id' });
      const job = await getCompareJob({ id: req.params.id, userId: req.user.userId, team: req.contractTeam });
      if (!job) return res.status(404).json({ error: 'Comparison not found' });
      res.json(job);
    }],
    download: [authenticateToken, requireUnlock, async (req, res) => {
      if (!ID_RE.test(req.params.id || '')) return res.status(400).json({ error: 'invalid id' });
      const format = req.query.format === 'pdf' ? 'pdf' : 'docx';
      const file = await readCompareFile({
        id: req.params.id,
        userId: req.user.userId,
        team: req.contractTeam,
        format,
      });
      if (!file) return res.status(404).json({ error: 'Report not found' });
      const type = format === 'pdf'
        ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      res.setHeader('Content-Type', type);
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.send(file.buffer);
    }],
  };
}

export function mountCompareRoutes(router, deps) {
  const { start, status, download } = handlers(deps);
  router.post('/compare', ...start);
  router.get('/compare/:id/download', ...download);
  router.get('/compare/:id', ...status);
}
