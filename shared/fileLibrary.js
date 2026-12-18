// File-library rules shared by the API and the browser.
//
// No Node builtins: Vite imports this file. Display names are never used as
// paths. The bytes live on the DGX under a generated stored name; this module
// only decides what a person is allowed to call a file, and what may be stored.

export const MAX_LIBRARY_BYTES = 60 * 1024 * 1024;
export const MAX_LIBRARY_NAME = 180;

// A public download link always expires. These are the only periods the
// library accepts; there is no "until I revoke it" option.
export const SHARE_DAY_CHOICES = [7, 15, 30];

// Office, image, archive, and CAD. Executables and anything a browser would
// render as a page are refused. .dwg is the drawing type the library is for.
const ALLOWED_EXTENSIONS = [
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.rtf',
  '.txt', '.md', '.csv',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.tif', '.tiff', '.bmp',
  '.dwg', '.dxf', '.dwf', '.dwt', '.step', '.stp', '.iges', '.igs',
  '.stl', '.sat', '.ifc', '.rvt',
  '.zip', '.7z', '.rar', '.tar', '.gz',
  '.mp4', '.mov', '.webm',
  '.eml', '.msg',
];

export const LIBRARY_EXTENSIONS = ALLOWED_EXTENSIONS;
const ALLOWED = new Set(ALLOWED_EXTENSIONS);

// Last dotted suffix of the basename. "plan.tar.gz" is ".gz". A leading dot
// (".dwg") is not an extension — there is no name in front of it.
export function libraryExtname(filename) {
  const base = String(filename ?? '').replace(/\\/g, '/').split('/').pop() || '';
  const i = base.lastIndexOf('.');
  if (i <= 0) return '';
  return base.slice(i).toLowerCase();
}

export function isAllowedLibraryFile(filename) {
  return ALLOWED.has(libraryExtname(filename));
}

export function libraryAcceptAttr() {
  return ALLOWED_EXTENSIONS.join(',');
}

// UUID from the server plus a lower-case allowlisted extension. One path
// segment, so it cannot escape the library directory.
const STORED_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;

export function isSafeStoredName(name) {
  return typeof name === 'string' && STORED_NAME_RE.test(name);
}

export function storedNameFor(filename, id) {
  const ext = libraryExtname(filename);
  if (!ALLOWED.has(ext)) return null;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return null;
  }
  return `${id.toLowerCase()}${ext}`;
}

// Display name. Path separators are stripped down to the basename so an
// upload called "../../etc/passwd.dwg" is stored as "passwd.dwg", never as a
// path. Control characters are removed. The stored object name is separate.
export function sanitizeLibraryName(raw) {
  if (typeof raw !== 'string') return { ok: false, error: 'Name is required' };
  let name = raw.replace(/\\/g, '/').split('/').pop() || '';
  name = name.replace(/\0/g, '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  name = name.replace(/[. ]+$/g, '');
  if (!name || name === '.' || name === '..') return { ok: false, error: 'Invalid file name' };
  if (name.length > MAX_LIBRARY_NAME) {
    const ext = libraryExtname(name);
    const room = MAX_LIBRARY_NAME - ext.length;
    if (room < 1) return { ok: false, error: 'Invalid file name' };
    name = name.slice(0, name.length - ext.length).slice(0, room) + ext;
  }
  return { ok: true, name };
}

// A rename is typed. Unlike an upload, a slash is not a path to peel off — it
// is rejected. A file keeps its extension when the typed name has none, so
// replacing a WeChat hash does not strip ".mp4" unless a new ending is typed.
export function proposedLibraryName(node, typed) {
  const raw = String(typed ?? '');
  if (!raw.trim()) return { ok: false, code: 'EMPTY' };
  if (/[\\/\u0000]/.test(raw)) return { ok: false, code: 'PATH' };
  let name = raw.trim();
  if (node?.kind === 'FILE') {
    const ext = libraryExtname(node.name || '');
    if (ext && !libraryExtname(name)) {
      name = `${name.replace(/[. ]+$/g, '')}${ext}`;
    }
  }
  const clean = sanitizeLibraryName(name);
  if (!clean.ok) return { ok: false, code: 'EMPTY' };
  return { ok: true, name: clean.name, code: null };
}

export function folderKeyFor(parentId) {
  if (parentId == null) return 'root';
  return String(parentId);
}

export function copyDisplayName(name) {
  const ext = libraryExtname(name);
  const base = name.slice(0, name.length - ext.length);
  const marked = base.match(/^(.*) \(copy(?: (\d+))?\)$/);
  if (!marked) return `${base} (copy)${ext}`;
  const n = marked[2] ? Number(marked[2]) + 1 : 2;
  return `${marked[1]} (copy ${n})${ext}`;
}

export function conflictName(desired, n) {
  const ext = libraryExtname(desired);
  const base = desired.slice(0, desired.length - ext.length);
  return `${base} (${n})${ext}`;
}

// True when moving `nodeId` under `newParentId` would put a folder inside
// itself. `parentOf(id)` returns the parent's id or null. Root is never a cycle.
export function wouldCycle(nodeId, newParentId, parentOf) {
  if (newParentId == null) return false;
  if (newParentId === nodeId) return true;
  const seen = new Set();
  let cursor = newParentId;
  while (cursor != null) {
    if (cursor === nodeId) return true;
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = parentOf(cursor);
  }
  return false;
}

export function parseNodeId(raw) {
  if (raw == null || raw === '' || raw === 'null') return null;
  const s = String(raw).trim();
  if (!/^[1-9]\d*$/.test(s)) return undefined;
  const id = Number(s);
  return Number.isSafeInteger(id) ? id : undefined;
}

export function compareLibraryNodes(a, b) {
  if (a.kind !== b.kind) return a.kind === 'FOLDER' ? -1 : 1;
  return String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' });
}

export function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '';
  if (v < 1024) return `${Math.round(v)} B`;
  const units = ['KB', 'MB', 'GB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  const digits = x >= 10 || Math.abs(x - Math.round(x)) < 0.05 ? 0 : 1;
  return `${x.toFixed(digits)} ${units[i]}`;
}

export function fileTypeLabel(name) {
  const ext = libraryExtname(name).replace('.', '').toUpperCase();
  return ext || 'FILE';
}

// Attachment, never inline. filename= is ASCII fallback; filename* carries
// the real Unicode name (Chinese drawings).
export function contentDispositionAttachment(filename) {
  const safe = String(filename || 'download').replace(/[\r\n"]/g, '');
  const ascii = safe.replace(/[^\x20-\x7E]/g, '_').replace(/_+/g, '_') || 'download';
  const star = encodeURIComponent(safe).replace(/['()]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`;
}

export function shareDownloadPath(token) {
  return `/api/library/shared/${token}`;
}
