import { libraryExtname } from '../../../shared/fileLibrary.js';

// Picker files are paths on disk. Chrome snapshots the modification time when
// the dialog closes and checks it again when the upload is actually read.
// The auth interceptor sends the body on a later turn, and the page used to
// clear the input in the change handler, before that read. A read-only file
// in a watched folder (WeChat does this) can get a new timestamp in that gap.
// Chrome then aborts with net::ERR_UPLOAD_FILE_CHANGED before any bytes leave
// the browser. Nginx records the closed request as 499, and nothing is stored.
// An in-memory copy has no path, so the check does not apply. A 25-byte file
// created in DevTools is already that kind of copy, which is why it uploaded.

export async function snapshotLibraryFile(file) {
  const bytes = await file.arrayBuffer();
  return new File([bytes], file.name, {
    type: file.type || 'application/octet-stream',
    lastModified: file.lastModified,
  });
}

export async function classifyAndCopy(files, { maxBytes, isAllowed, messages }) {
  const failures = [];
  const copies = [];
  for (const file of files) {
    if (!isAllowed(file.name)) {
      failures.push(messages.type);
      continue;
    }
    if (file.size > maxBytes) {
      failures.push(messages.size);
      continue;
    }
    try {
      copies.push(await snapshotLibraryFile(file));
    } catch {
      failures.push(messages.read);
    }
  }
  return { copies, failures };
}

// Clear the input only after the bytes have been copied, so the same file can
// be chosen again without revoking the snapshot Chrome is still reading.
export async function consumePicker(input, options) {
  const selected = [...(input.files || [])];
  if (!selected.length) return { copies: [], failures: [] };
  try {
    return await classifyAndCopy(selected, options);
  } finally {
    input.value = '';
  }
}

// `reload` runs first. Its success path clears the banner. The text returned
// here is applied after that, so a failed upload stays on screen.
export async function settleUpload({ failures, didUpload, reload }) {
  let listed = true;
  if (didUpload && reload) listed = (await reload()) !== false;
  const message = [...new Set(failures)].join(' ');
  if (message) return message;
  return listed ? '' : null;
}

function asList(list) {
  if (!list) return [];
  if (typeof list[Symbol.iterator] === 'function') return [...list];
  const length = Number(list.length) || 0;
  return Array.from({ length }, (_, index) => list[index]).filter((item) => item != null);
}

export function isFileDrag(dataTransfer) {
  if (!dataTransfer) return false;
  const types = asList(dataTransfer.types);
  if (types.includes('Files')) return true;
  return asList(dataTransfer.files).length > 0;
}

// A folder from the desktop is not a file. Chrome reports it as a directory
// entry; without that API it arrives as a zero-byte file with no type and no
// extension. Either way it is named and skipped, not stored as an empty file.
function looksLikeDirectoryFile(file) {
  return Boolean(file) && file.size === 0 && !file.type && !libraryExtname(file.name);
}

export function collectDrop(dataTransfer) {
  const items = asList(dataTransfer?.items);
  const directories = [];
  const files = [];
  let usedItems = false;
  for (const item of items) {
    if (item.kind && item.kind !== 'file') continue;
    usedItems = true;
    let entry = null;
    try {
      if (typeof item.webkitGetAsEntry === 'function') entry = item.webkitGetAsEntry();
      else if (typeof item.getAsEntry === 'function') entry = item.getAsEntry();
    } catch {
      entry = null;
    }
    if (entry?.isDirectory) {
      directories.push(entry.name || '');
      continue;
    }
    const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
    if (!file) continue;
    if (!entry && looksLikeDirectoryFile(file)) {
      directories.push(file.name || '');
      continue;
    }
    files.push(file);
  }
  if (!usedItems) {
    for (const file of asList(dataTransfer?.files)) {
      if (looksLikeDirectoryFile(file)) directories.push(file.name || '');
      else files.push(file);
    }
  }
  return { files, directories };
}

export function folderIdFromDropTarget(target) {
  const el = target?.closest?.('[data-drop-folder]');
  if (!el) return null;
  const raw = el.getAttribute?.('data-drop-folder');
  if (raw == null || raw === '') return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function clampPercent(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

// Overall percent across the batch. `loaded` / `total` is how much of the
// current request has left the browser. The request is larger than the file
// (multipart overhead), so the fraction is applied to that file's size and
// the bar does not jump past the file's share of the batch.
export function batchPercent(files, index, loaded, total) {
  const sizes = files.map((file) => Math.max(0, Number(file?.size) || 0));
  const sum = sizes.reduce((acc, size) => acc + size, 0);
  const safeLoaded = Math.max(0, Number(loaded) || 0);
  const safeTotal = Math.max(0, Number(total) || 0);
  const fraction = safeTotal > 0 ? Math.min(1, safeLoaded / safeTotal) : (safeLoaded > 0 ? 1 : 0);
  if (sum <= 0) {
    const count = Math.max(1, files.length);
    return clampPercent(((index + fraction) / count) * 100);
  }
  const before = sizes.slice(0, index).reduce((acc, size) => acc + size, 0);
  const share = sizes[index] || 0;
  return clampPercent(((before + fraction * share) / sum) * 100);
}

export function describeLibraryProgress(files, index, event) {
  const file = files[index] || {};
  const loaded = Number(event?.loaded) || 0;
  const total = Number(event?.total) || 0;
  const percent = batchPercent(files, index, loaded, total);
  const phase = total > 0 && loaded >= total ? 'saving' : 'sending';
  return {
    name: file.name || '',
    index: index + 1,
    count: files.length,
    percent,
    phase,
  };
}
