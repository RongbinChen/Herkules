// Shared file library. Signed-in users can list and change it. A share link
// downloads one file and nothing else.
//
// Bytes are not stored here. Multer holds the upload in a temp file only for
// the length of the request, then the DGX store takes it and the temp file is
// removed. This router does not touch the contract upload directory.
import express from 'express';
import multer from 'multer';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';
import { authenticateToken } from '../middleware/auth.js';
import { fileLibraryStoreFromEnv } from '../services/fileLibraryStore.js';
import {
  LibraryError,
  copyNode,
  createFolder,
  createShare,
  deleteNode,
  listChildren,
  listShares,
  moveNode,
  expiredSharePage,
  openDownload,
  openShared,
  parseNodeId,
  readNode,
  renameNode,
  revokeShare,
  saveUpload,
  storageStatus,
  toggleStar,
} from '../services/fileLibrary.js';
import {
  MAX_LIBRARY_BYTES,
  isAllowedLibraryFile,
  sanitizeLibraryName,
} from '../../../shared/fileLibrary.js';

const parentIdSchema = z.union([z.number().int().positive(), z.null()]);

function decodeOriginalName(name) {
  const raw = String(name || '');
  const decoded = Buffer.from(raw, 'latin1').toString('utf8');
  if (decoded.includes('\uFFFD') && !raw.includes('\uFFFD')) return raw;
  return decoded;
}

function sendError(res, err) {
  if (err instanceof LibraryError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  if (err instanceof z.ZodError) {
    return res.status(400).json({ error: 'Invalid request', code: 'BAD_REQUEST' });
  }
  console.error('[library]', err);
  return res.status(500).json({ error: 'Something went wrong', code: 'ERROR' });
}

function pipeDownload(res, opened) {
  res.status(200);
  res.setHeader('Content-Type', opened.mimeType || 'application/octet-stream');
  res.setHeader('Content-Length', String(opened.size));
  res.setHeader('Content-Disposition', opened.disposition);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  opened.stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
    else res.destroy();
  });
  opened.stream.pipe(res);
}

function readParentId(value) {
  if (value == null || value === '' || value === 'null') return null;
  const id = parseNodeId(value);
  if (id === undefined) return undefined;
  return id;
}

export function createLibraryRouter({ prisma, store = fileLibraryStoreFromEnv(), tmpDir } = {}) {
  if (!prisma) throw new Error('library router needs prisma');
  const uploadDir = tmpDir || path.join(os.tmpdir(), 'herkules-library-upload');
  fs.mkdirSync(uploadDir, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, uploadDir),
      // Generated name. The original name is metadata, never a path.
      filename: (_req, _file, cb) => cb(null, randomUUID()),
    }),
    // Busboy emits "limit" when the count reaches this ceiling, so a file of
    // exactly that many bytes is refused. One extra byte lets a 60 MiB file
    // through. The service still rejects anything larger than 60 MiB, and a
    // file of 60 MiB + 1 byte hits this ceiling and is refused here.
    limits: { fileSize: MAX_LIBRARY_BYTES + 1, files: 1 },
    fileFilter: (_req, file, cb) => {
      const name = decodeOriginalName(file.originalname);
      const clean = sanitizeLibraryName(name);
      if (!clean.ok || !isAllowedLibraryFile(clean.name)) {
        cb(new Error('This file type is not accepted'));
        return;
      }
      cb(null, true);
    },
  });

  function acceptUpload(req, res, next) {
    upload.single('file')(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'File is larger than 60 MB', code: 'TOO_LARGE' });
      }
      return res.status(400).json({ error: err.message || 'Upload rejected', code: 'BAD_TYPE' });
    });
  }

  const router = express.Router();

  // Public download. Registered before the authenticated routes so a token is
  // never interpreted as something else. No list, no metadata of other files.
  router.get('/shared/:token', async (req, res) => {
    try {
      const opened = await openShared(prisma, store, req.params.token);
      if (!opened) return res.status(404).json({ error: 'Not found' });
      if (opened.expired) {
        res.status(410);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.send(expiredSharePage(opened.expiresAt));
      }
      return pipeDownload(res, opened);
    } catch (err) {
      return sendError(res, err);
    }
  });

  router.use(authenticateToken);

  router.get('/status', async (_req, res) => {
    try {
      res.json(await storageStatus(store));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/nodes', async (req, res) => {
    try {
      const parentId = readParentId(req.query.parentId);
      if (parentId === undefined) return res.status(400).json({ error: 'Invalid folder', code: 'BAD_PARENT' });
      res.json(await listChildren(prisma, { parentId, userId: req.user.userId }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/folders', async (req, res) => {
    try {
      const body = z.object({
        name: z.string().min(1).max(200),
        parentId: parentIdSchema.optional(),
      }).parse(req.body || {});
      const node = await createFolder(prisma, {
        parentId: body.parentId ?? null,
        name: body.name,
        userId: req.user.userId,
      });
      res.status(201).json(node);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/files', acceptUpload, async (req, res) => {
    const temp = req.file?.path;
    try {
      if (!req.file) return res.status(400).json({ error: 'Choose a file', code: 'BAD_TYPE' });
      const parentId = readParentId(req.body?.parentId);
      if (parentId === undefined) return res.status(400).json({ error: 'Invalid folder', code: 'BAD_PARENT' });
      const node = await saveUpload(prisma, store, {
        parentId,
        originalName: decodeOriginalName(req.file.originalname),
        tempPath: req.file.path,
        byteSize: req.file.size,
        userId: req.user.userId,
      });
      res.status(201).json(node);
    } catch (err) {
      sendError(res, err);
    } finally {
      if (temp) await fs.promises.unlink(temp).catch(() => {});
    }
  });

  router.get('/nodes/:id', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      res.json(await readNode(prisma, { id, userId: req.user.userId }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/nodes/:id/download', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      pipeDownload(res, await openDownload(prisma, store, { id }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.patch('/nodes/:id', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      const body = z.object({ name: z.string().min(1).max(200) }).parse(req.body || {});
      res.json(await renameNode(prisma, { id, name: body.name, userId: req.user.userId }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/nodes/:id/move', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      const body = z.object({ parentId: parentIdSchema }).parse(req.body || {});
      res.json(await moveNode(prisma, { id, parentId: body.parentId, userId: req.user.userId }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/nodes/:id/copy', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      const body = z.object({ parentId: parentIdSchema.optional() }).parse(req.body || {});
      res.status(201).json(await copyNode(prisma, store, {
        id,
        parentId: body.parentId,
        userId: req.user.userId,
      }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/nodes/:id/star', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      res.json(await toggleStar(prisma, { id, userId: req.user.userId }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.delete('/nodes/:id', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      res.json(await deleteNode(prisma, store, { id }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/nodes/:id/shares', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      res.json(await listShares(prisma, { id }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/nodes/:id/shares', async (req, res) => {
    try {
      const id = parseNodeId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      const body = z.object({ days: z.number().int() }).parse(req.body || {});
      res.status(201).json(await createShare(prisma, { id, userId: req.user.userId, days: body.days }));
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/shares/:id/revoke', async (req, res) => {
    try {
      const shareId = parseNodeId(req.params.id);
      if (!shareId) return res.status(404).json({ error: 'Not found', code: 'NOT_FOUND' });
      res.json(await revokeShare(prisma, { shareId }));
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
