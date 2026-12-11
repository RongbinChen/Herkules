// Library rules: folders, names, stars, share links. Byte movement goes through
// the store passed in (the DGX client in production). This module does not know
// a filesystem path and does not import the contract storage root.
import { randomBytes, randomUUID } from 'crypto';
import {
  MAX_LIBRARY_BYTES,
  compareLibraryNodes,
  conflictName,
  contentDispositionAttachment,
  copyDisplayName,
  fileTypeLabel,
  folderKeyFor,
  isAllowedLibraryFile,
  isSafeStoredName,
  parseNodeId,
  proposedLibraryName,
  sanitizeLibraryName,
  shareDownloadPath,
  SHARE_DAY_CHOICES,
  storedNameFor,
  wouldCycle,
} from '../../../shared/fileLibrary.js';
import { LibraryOfflineError } from './fileLibraryStore.js';

const MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

export class LibraryError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function libraryMime(filename) {
  const dot = filename.includes('.') ? filename.slice(filename.lastIndexOf('.')).toLowerCase() : '';
  return MIME_BY_EXT[dot] || 'application/octet-stream';
}

function failOffline(err) {
  if (err instanceof LibraryOfflineError || err?.name === 'LibraryOfflineError') {
    throw new LibraryError(503, 'OFFLINE', 'File storage is offline');
  }
  throw err;
}

function requireStore(store) {
  if (!store) throw new LibraryError(503, 'NOT_CONFIGURED', 'File storage is not configured');
}

function nodeInclude(userId) {
  return {
    uploadedBy: { select: { id: true, name: true } },
    stars: { where: { userId }, select: { userId: true } },
    shares: { where: { revokedAt: null }, select: { id: true } },
  };
}

// What the browser is allowed to see. The DGX object name stays on the server.
export function presentNode(node) {
  return {
    id: node.id,
    kind: node.kind,
    name: node.name,
    size: node.kind === 'FILE' ? node.size ?? 0 : null,
    mimeType: node.mimeType ?? null,
    typeLabel: node.kind === 'FILE' ? fileTypeLabel(node.name) : 'FOLDER',
    parentId: node.parentId ?? null,
    starred: Array.isArray(node.stars) && node.stars.length > 0,
    shareCount: Array.isArray(node.shares) ? node.shares.length : 0,
    uploadedBy: node.uploadedBy ? { id: node.uploadedBy.id, name: node.uploadedBy.name } : null,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
  };
}

async function getNode(db, id) {
  if (!id) throw new LibraryError(404, 'NOT_FOUND', 'Not found');
  const node = await db.libraryNode.findUnique({ where: { id } });
  if (!node) throw new LibraryError(404, 'NOT_FOUND', 'Not found');
  return node;
}

async function resolveParent(db, parentId) {
  if (parentId == null) return null;
  const folder = await db.libraryNode.findUnique({ where: { id: parentId } });
  if (!folder || folder.kind !== 'FOLDER') {
    throw new LibraryError(400, 'BAD_PARENT', 'Destination folder not found');
  }
  return folder;
}

async function nameTaken(db, folderKey, name, exceptId) {
  const row = await db.libraryNode.findFirst({ where: { folderKey, name } });
  return Boolean(row && row.id !== exceptId);
}

async function allocateName(db, folderKey, desired) {
  if (!(await nameTaken(db, folderKey, desired))) return desired;
  for (let n = 2; n <= 100; n += 1) {
    const candidate = conflictName(desired, n);
    if (!(await nameTaken(db, folderKey, candidate))) return candidate;
  }
  throw new LibraryError(409, 'CONFLICT', 'An item with that name is already here');
}

async function allocateCopyName(db, folderKey, name) {
  let candidate = copyDisplayName(name);
  if (!(await nameTaken(db, folderKey, candidate))) return candidate;
  for (let i = 0; i < 50; i += 1) {
    candidate = copyDisplayName(candidate);
    if (!(await nameTaken(db, folderKey, candidate))) return candidate;
  }
  throw new LibraryError(409, 'CONFLICT', 'An item with that name is already here');
}

async function breadcrumbOf(db, parent) {
  const chain = [];
  let cursor = parent;
  const seen = new Set();
  while (cursor) {
    if (seen.has(cursor.id)) break;
    seen.add(cursor.id);
    chain.push({ id: cursor.id, name: cursor.name });
    if (cursor.parentId == null) break;
    cursor = await db.libraryNode.findUnique({ where: { id: cursor.parentId } });
  }
  return chain.reverse();
}

async function parentOfChain(db, startId) {
  const map = new Map();
  let cursor = startId;
  const seen = new Set();
  while (cursor != null) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const row = await db.libraryNode.findUnique({
      where: { id: cursor },
      select: { id: true, parentId: true },
    });
    if (!row) break;
    map.set(row.id, row.parentId ?? null);
    cursor = row.parentId ?? null;
  }
  return map;
}

async function collectSubtree(db, id) {
  const node = await db.libraryNode.findUnique({ where: { id } });
  if (!node) return [];
  const out = [node];
  const kids = await db.libraryNode.findMany({ where: { parentId: id } });
  for (const kid of kids) out.push(...await collectSubtree(db, kid.id));
  return out;
}

function sortLeavesFirst(nodes) {
  const ids = new Set(nodes.map((n) => n.id));
  const depth = new Map();
  const depthOf = (node) => {
    if (depth.has(node.id)) return depth.get(node.id);
    if (node.parentId == null || !ids.has(node.parentId)) {
      depth.set(node.id, 0);
      return 0;
    }
    const parent = nodes.find((n) => n.id === node.parentId);
    const d = parent ? depthOf(parent) + 1 : 0;
    depth.set(node.id, d);
    return d;
  };
  return [...nodes].sort((a, b) => depthOf(b) - depthOf(a));
}

export async function storageStatus(store) {
  if (!store) return { configured: false, reachable: false };
  let reachable = false;
  try { reachable = await store.health(); } catch { reachable = false; }
  return { configured: true, reachable };
}

export async function listChildren(db, { parentId, userId }) {
  const parent = await resolveParent(db, parentId);
  const nodes = await db.libraryNode.findMany({
    where: { parentId: parent ? parent.id : null },
    include: nodeInclude(userId),
  });
  nodes.sort(compareLibraryNodes);
  return {
    parent: parent ? { id: parent.id, name: parent.name } : { id: null, name: null },
    breadcrumb: await breadcrumbOf(db, parent),
    nodes: nodes.map(presentNode),
  };
}

export async function readNode(db, { id, userId }) {
  const node = await db.libraryNode.findUnique({ where: { id }, include: nodeInclude(userId) });
  if (!node) throw new LibraryError(404, 'NOT_FOUND', 'Not found');
  return presentNode(node);
}

export async function createFolder(db, { parentId, name, userId }) {
  const clean = sanitizeLibraryName(name);
  if (!clean.ok) throw new LibraryError(400, 'BAD_NAME', clean.error);
  const parent = await resolveParent(db, parentId ?? null);
  const folderKey = folderKeyFor(parent?.id ?? null);
  if (await nameTaken(db, folderKey, clean.name)) {
    throw new LibraryError(409, 'CONFLICT', 'An item with that name is already here');
  }
  const row = await db.libraryNode.create({
    data: {
      kind: 'FOLDER',
      name: clean.name,
      folderKey,
      parentId: parent?.id ?? null,
      uploadedById: userId,
    },
    include: nodeInclude(userId),
  });
  return presentNode(row);
}

export async function saveUpload(db, store, { parentId, originalName, tempPath, byteSize, userId }) {
  requireStore(store);
  if (!isAllowedLibraryFile(originalName)) {
    throw new LibraryError(400, 'BAD_TYPE', 'This file type is not accepted');
  }
  const clean = sanitizeLibraryName(originalName);
  if (!clean.ok) throw new LibraryError(400, 'BAD_NAME', clean.error);
  if (!isAllowedLibraryFile(clean.name)) {
    throw new LibraryError(400, 'BAD_TYPE', 'This file type is not accepted');
  }
  if (byteSize > MAX_LIBRARY_BYTES) {
    throw new LibraryError(413, 'TOO_LARGE', 'File is larger than 60 MB');
  }
  const parent = await resolveParent(db, parentId ?? null);
  const folderKey = folderKeyFor(parent?.id ?? null);
  const name = await allocateName(db, folderKey, clean.name);
  const storedName = storedNameFor(clean.name, randomUUID());
  if (!storedName || !isSafeStoredName(storedName)) {
    throw new LibraryError(400, 'BAD_TYPE', 'This file type is not accepted');
  }
  try {
    await store.put(storedName, tempPath);
  } catch (err) {
    failOffline(err);
  }
  try {
    const row = await db.libraryNode.create({
      data: {
        kind: 'FILE',
        name,
        folderKey,
        parentId: parent?.id ?? null,
        storedName,
        mimeType: libraryMime(clean.name),
        size: byteSize,
        uploadedById: userId,
      },
      include: nodeInclude(userId),
    });
    return presentNode(row);
  } catch (err) {
    await store.delete(storedName).catch(() => {});
    if (err?.code === 'P2002') throw new LibraryError(409, 'CONFLICT', 'An item with that name is already here');
    throw err;
  }
}

export async function renameNode(db, { id, name, userId }) {
  const node = await getNode(db, id);
  // Display name only. storedName, the DGX object, and share tokens stay put.
  const clean = proposedLibraryName(node, name);
  if (!clean.ok) throw new LibraryError(400, 'BAD_NAME', 'That name is not allowed');
  if (node.kind === 'FILE' && !isAllowedLibraryFile(clean.name)) {
    throw new LibraryError(400, 'BAD_TYPE', 'This file type is not accepted');
  }
  if (node.name === clean.name) {
    const full = await db.libraryNode.findUnique({ where: { id }, include: nodeInclude(userId) });
    return presentNode(full);
  }
  if (await nameTaken(db, node.folderKey, clean.name, id)) {
    throw new LibraryError(409, 'CONFLICT', 'An item with that name is already here');
  }
  const row = await db.libraryNode.update({
    where: { id },
    data: {
      name: clean.name,
      ...(node.kind === 'FILE' ? { mimeType: libraryMime(clean.name) } : {}),
    },
    include: nodeInclude(userId),
  });
  return presentNode(row);
}

export async function moveNode(db, { id, parentId, userId }) {
  const node = await getNode(db, id);
  const parent = await resolveParent(db, parentId ?? null);
  const destId = parent?.id ?? null;
  if ((node.parentId ?? null) === destId) {
    const full = await db.libraryNode.findUnique({ where: { id }, include: nodeInclude(userId) });
    return presentNode(full);
  }
  if (node.kind === 'FOLDER') {
    const map = await parentOfChain(db, destId);
    if (wouldCycle(node.id, destId, (cursor) => (map.has(cursor) ? map.get(cursor) : null))) {
      throw new LibraryError(400, 'CYCLE', 'A folder cannot be moved into itself');
    }
  }
  const folderKey = folderKeyFor(destId);
  if (await nameTaken(db, folderKey, node.name, id)) {
    throw new LibraryError(409, 'CONFLICT', 'An item with that name is already here');
  }
  const row = await db.libraryNode.update({
    where: { id },
    data: { parentId: destId, folderKey },
    include: nodeInclude(userId),
  });
  return presentNode(row);
}

async function copyFileNode(db, store, node, destParentId, userId) {
  requireStore(store);
  const storedName = storedNameFor(node.name, randomUUID());
  try {
    await store.copy(node.storedName, storedName);
  } catch (err) {
    failOffline(err);
  }
  const folderKey = folderKeyFor(destParentId);
  const name = await allocateCopyName(db, folderKey, node.name);
  try {
    return await db.libraryNode.create({
      data: {
        kind: 'FILE',
        name,
        folderKey,
        parentId: destParentId,
        storedName,
        mimeType: node.mimeType,
        size: node.size,
        uploadedById: userId,
      },
      include: nodeInclude(userId),
    });
  } catch (err) {
    await store.delete(storedName).catch(() => {});
    throw err;
  }
}

async function copyFolderNode(db, store, node, destParentId, userId) {
  const folderKey = folderKeyFor(destParentId);
  const name = await allocateCopyName(db, folderKey, node.name);
  const created = await db.libraryNode.create({
    data: {
      kind: 'FOLDER',
      name,
      folderKey,
      parentId: destParentId,
      uploadedById: userId,
    },
    include: nodeInclude(userId),
  });
  const kids = await db.libraryNode.findMany({ where: { parentId: node.id } });
  kids.sort(compareLibraryNodes);
  for (const kid of kids) {
    if (kid.kind === 'FOLDER') await copyFolderNode(db, store, kid, created.id, userId);
    else await copyFileNode(db, store, kid, created.id, userId);
  }
  return created;
}

export async function copyNode(db, store, { id, parentId, userId }) {
  const node = await getNode(db, id);
  const parent = parentId === undefined ? { id: node.parentId } : await resolveParent(db, parentId ?? null);
  const destId = parentId === undefined ? (node.parentId ?? null) : (parent?.id ?? null);
  if (node.kind === 'FILE') {
    const row = await copyFileNode(db, store, node, destId, userId);
    return presentNode(row);
  }
  if (node.kind === 'FOLDER' && destId != null) {
    const map = await parentOfChain(db, destId);
    if (wouldCycle(node.id, destId, (cursor) => (map.has(cursor) ? map.get(cursor) : null))) {
      throw new LibraryError(400, 'CYCLE', 'A folder cannot be copied into itself');
    }
  }
  const row = await copyFolderNode(db, store, node, destId, userId);
  return presentNode(row);
}

export async function toggleStar(db, { id, userId }) {
  await getNode(db, id);
  const where = { userId_nodeId: { userId, nodeId: id } };
  const existing = await db.libraryStar.findUnique({ where });
  if (existing) {
    await db.libraryStar.delete({ where });
    return { starred: false };
  }
  await db.libraryStar.create({ data: { userId, nodeId: id } });
  return { starred: true };
}

export async function deleteNode(db, store, { id }) {
  const nodes = await collectSubtree(db, id);
  if (!nodes.length) throw new LibraryError(404, 'NOT_FOUND', 'Not found');
  const files = nodes.filter((n) => n.kind === 'FILE' && n.storedName);
  if (files.length) requireStore(store);
  for (const file of files) {
    try {
      await store.delete(file.storedName);
    } catch (err) {
      failOffline(err);
    }
  }
  for (const node of sortLeavesFirst(nodes)) {
    await db.libraryShare.deleteMany({ where: { nodeId: node.id } });
    await db.libraryStar.deleteMany({ where: { nodeId: node.id } });
    await db.libraryNode.delete({ where: { id: node.id } });
  }
  return { ok: true };
}

export function newShareToken() {
  return randomBytes(32).toString('base64url');
}

export function expiryFromDays(days, now = new Date()) {
  const n = Number(days);
  if (!SHARE_DAY_CHOICES.includes(n)) return null;
  return new Date(now.getTime() + n * 24 * 60 * 60 * 1000);
}

// revoked wins over the clock. A missing deadline is treated as already over,
// so a row can never be downloaded forever by accident.
export function shareLinkState(row, now = new Date()) {
  if (row?.revokedAt) return 'revoked';
  const at = row?.expiresAt ? new Date(row.expiresAt).getTime() : 0;
  if (!at || at <= now.getTime()) return 'expired';
  return 'active';
}

function presentShare(row, now = new Date()) {
  const state = shareLinkState(row, now);
  const active = state === 'active';
  return {
    id: row.id,
    token: active ? row.token : null,
    path: active ? shareDownloadPath(row.token) : null,
    state,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    createdBy: row.createdBy ? { id: row.createdBy.id, name: row.createdBy.name } : null,
  };
}

export function expiredSharePage(expiresAt) {
  const when = new Date(expiresAt);
  const valid = !Number.isNaN(when.getTime());
  const en = valid
    ? when.toLocaleString('en-GB', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' })
    : '';
  const zh = valid
    ? when.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' })
    : '';
  const untilEn = en ? ` It was valid until ${en} (Beijing time).` : '';
  const untilZh = zh ? `有效期到 ${zh}（北京时间）。` : '';
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Link expired / 链接已过期</title>
<body style="margin:0;background:#f8fafc;color:#0f172a;font-family:Segoe UI,Helvetica,Arial,sans-serif">
<main style="max-width:28rem;margin:0 auto;padding:2rem 1rem">
<h1 style="font-size:1.25rem;margin:0 0 .5rem">This download link has expired</h1>
<p style="margin:0 0 1.25rem;line-height:1.5">The file is not available from this link.${untilEn}</p>
<h1 style="font-size:1.25rem;margin:0 0 .5rem">此下载链接已过期</h1>
<p style="margin:0;line-height:1.5">这个链接已经不能下载文件。${untilZh}</p>
</main>
</body>
</html>`;
}

export async function listShares(db, { id }) {
  const node = await getNode(db, id);
  if (node.kind !== 'FILE') throw new LibraryError(400, 'NOT_FILE', 'Only a file can have a download link');
  const rows = await db.libraryShare.findMany({
    where: { nodeId: id },
    include: { createdBy: { select: { id: true, name: true } } },
  });
  rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return { links: rows.map((row) => presentShare(row)) };
}

export async function createShare(db, { id, userId, days }) {
  const expiresAt = expiryFromDays(days);
  if (!expiresAt) throw new LibraryError(400, 'BAD_EXPIRY', 'Choose 7, 15, or 30 days');
  const node = await getNode(db, id);
  if (node.kind !== 'FILE') throw new LibraryError(400, 'NOT_FILE', 'Only a file can be shared');
  const token = newShareToken();
  const row = await db.libraryShare.create({
    data: { nodeId: id, token, createdById: userId, expiresAt },
    include: { createdBy: { select: { id: true, name: true } } },
  });
  return presentShare(row);
}

export async function revokeShare(db, { shareId }) {
  const row = await db.libraryShare.findUnique({ where: { id: shareId } });
  if (!row) throw new LibraryError(404, 'NOT_FOUND', 'Not found');
  if (row.revokedAt) return { ok: true, revokedAt: row.revokedAt };
  const updated = await db.libraryShare.update({
    where: { id: shareId },
    data: { revokedAt: new Date() },
  });
  return { ok: true, revokedAt: updated.revokedAt };
}

export async function openDownload(db, store, { id }) {
  requireStore(store);
  const node = await getNode(db, id);
  if (node.kind !== 'FILE' || !node.storedName) {
    throw new LibraryError(400, 'NOT_FILE', 'Folders are not downloaded');
  }
  let opened;
  try {
    opened = await store.open(node.storedName);
  } catch (err) {
    failOffline(err);
  }
  if (!opened) throw new LibraryError(404, 'NOT_FOUND', 'File missing in storage');
  return {
    filename: node.name,
    mimeType: node.mimeType || 'application/octet-stream',
    size: opened.size || node.size || 0,
    stream: opened.stream,
    disposition: contentDispositionAttachment(node.name),
  };
}

// Public. A bad or revoked token is not found. An expired token is a different
// answer: the file is withheld and the page says the link expired. Neither
// answer names any other file.
export async function openShared(db, store, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  const share = await db.libraryShare.findUnique({ where: { token } });
  if (!share || share.revokedAt) return null;
  if (shareLinkState(share) === 'expired') return { expired: true, expiresAt: share.expiresAt };
  const node = await db.libraryNode.findUnique({ where: { id: share.nodeId } });
  if (!node || node.kind !== 'FILE' || !node.storedName) return null;
  requireStore(store);
  let opened;
  try {
    opened = await store.open(node.storedName);
  } catch (err) {
    failOffline(err);
  }
  if (!opened) return null;
  return {
    filename: node.name,
    mimeType: node.mimeType || 'application/octet-stream',
    size: opened.size || node.size || 0,
    stream: opened.stream,
    disposition: contentDispositionAttachment(node.name),
  };
}

export { parseNodeId };
