// Public read-only link for one visit report.
//
// Same capability shape as BidOpening.shareToken / Trip.shareToken: 20 random
// bytes, hex, unique. Unlike those, a visit report is not shared until someone
// asks, and clearing the column revokes the link. CustomerShare is a different
// feature (a filtered customer list) and is not reused here.
import { randomBytes } from 'crypto';
import { displayTitle } from '../../../shared/markdownEmphasis.js';
import { parseReportId } from './visitReportAccess.js';
import { withWrittenAuthor } from './visitReportAuthor.js';
import { imageAttachments, mimeFromStoredName } from './visitReportPhotos.js';

const TOKEN_RE = /^[a-f0-9]{40}$/;
const HIDDEN_CONTENT_KEYS = new Set(['summaryModel', 'targetsModel']);

export function newShareToken() {
  return randomBytes(20).toString('hex');
}

export function isShareToken(value) {
  return TOKEN_RE.test(String(value || ''));
}

export function visitReportShareCard(report) {
  const name = displayTitle(report?.title) || 'Visit report';
  let date = '';
  if (report?.visitDate) {
    const parsed = new Date(report.visitDate);
    if (!Number.isNaN(parsed.getTime())) date = parsed.toISOString().slice(0, 10);
  }
  const summary = String(report?.summary || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  const customer = String(report?.customer?.name || '').trim();
  const description = [date, customer, summary].filter(Boolean).join(' · ') || 'Shared visit report';
  return { title: `Visit report: ${name}`, description };
}

function publicContent(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) return {};
  const out = {};
  for (const [key, value] of Object.entries(content)) {
    if (HIDDEN_CONTENT_KEYS.has(key)) continue;
    out[key] = value;
  }
  return out;
}

export function publicPhotos(attachments) {
  return imageAttachments(attachments).map((photo) => {
    const out = {
      name: photo.name,
      kind: 'image',
      storedName: photo.storedName,
    };
    if (photo.caption) out.caption = photo.caption;
    if (photo.width) out.width = photo.width;
    if (photo.height) out.height = photo.height;
    return out;
  });
}

// Null when the report is not shared. The caller found the row by token;
// a missing token still refuses, so a logged-in payload cannot be reused here.
export function toPublicVisitReport(report) {
  if (!report?.shareToken || !isShareToken(report.shareToken)) return null;
  const shown = withWrittenAuthor(report);
  const authorName = String(shown.author?.name || '').trim();
  const customerName = String(shown.customer?.name || '').trim();
  return {
    title: shown.title,
    visitDate: shown.visitDate,
    status: shown.status,
    summary: shown.summary || null,
    content: publicContent(shown.content),
    customer: customerName ? { name: customerName } : null,
    author: authorName ? { name: authorName } : null,
    attachments: publicPhotos(shown.attachments),
  };
}

export function publicPhotoRecord(report, storedName) {
  if (!toPublicVisitReport(report)) return null;
  const name = String(storedName || '');
  return publicPhotos(report.attachments).find((photo) => photo.storedName === name) || null;
}

function sendPublicPhoto(res, buffer, filename, mimeType) {
  const mime = String(mimeType || '');
  if (!mime.startsWith('image/')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const safe = String(filename || 'photo').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'photo';
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Disposition', `inline; filename="${safe}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
}

export async function handlePublicVisitReport(req, res, { findByToken }) {
  try {
    if (!isShareToken(req.params.token)) return res.status(404).json({ error: 'Not found' });
    const report = await findByToken(req.params.token);
    const payload = toPublicVisitReport(report);
    if (!payload) return res.status(404).json({ error: 'Not found' });
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json(payload);
  } catch (error) {
    console.error('Error loading shared visit report:', error);
    return res.status(500).json({ error: 'Failed to load visit report' });
  }
}

export async function handlePublicVisitReportPhoto(req, res, { findByToken, readImage }) {
  try {
    if (!isShareToken(req.params.token)) return res.status(404).json({ error: 'Not found' });
    const report = await findByToken(req.params.token);
    const photo = publicPhotoRecord(report, req.params.storedName);
    if (!photo) return res.status(404).json({ error: 'Not found' });
    const file = await readImage(photo.storedName);
    if (!file?.buffer) return res.status(404).json({ error: 'Not found' });
    const mime = (file.mime && String(file.mime).startsWith('image/'))
      ? file.mime
      : mimeFromStoredName(photo.storedName);
    return sendPublicPhoto(res, file.buffer, photo.name || photo.storedName, mime);
  } catch (error) {
    console.error('Error loading shared visit report photo:', error);
    return res.status(500).json({ error: 'Failed to load photo' });
  }
}

async function reportById(req, res, findById) {
  const id = parseReportId(req.params.id);
  if (!id) {
    res.status(404).json({ error: 'Not found' });
    return null;
  }
  const report = await findById(id);
  if (!report) {
    res.status(404).json({ error: 'Not found' });
    return null;
  }
  return report;
}

export async function handleEnableShare(req, res, deps) {
  try {
    const report = await reportById(req, res, deps.findById);
    if (!report) return undefined;
    if (report.shareToken && isShareToken(report.shareToken)) {
      return res.json({ shareToken: report.shareToken, shared: true });
    }
    const shareToken = (deps.newToken || newShareToken)();
    if (!isShareToken(shareToken)) {
      return res.status(500).json({ error: 'Failed to create share link' });
    }
    const saved = await deps.setShareToken(report.id, shareToken);
    if (!saved?.shareToken) return res.status(404).json({ error: 'Not found' });
    return res.status(201).json({ shareToken: saved.shareToken, shared: true });
  } catch (error) {
    if (error?.code === 'P2025') return res.status(404).json({ error: 'Not found' });
    console.error('Error creating visit report share:', error);
    return res.status(500).json({ error: 'Failed to create share link' });
  }
}

export async function handleDisableShare(req, res, deps) {
  try {
    const report = await reportById(req, res, deps.findById);
    if (!report) return undefined;
    if (!report.shareToken) return res.json({ shareToken: null, shared: false });
    const saved = await deps.setShareToken(report.id, null);
    if (!saved) return res.status(404).json({ error: 'Not found' });
    return res.json({ shareToken: null, shared: false });
  } catch (error) {
    if (error?.code === 'P2025') return res.status(404).json({ error: 'Not found' });
    console.error('Error revoking visit report share:', error);
    return res.status(500).json({ error: 'Failed to turn off sharing' });
  }
}
