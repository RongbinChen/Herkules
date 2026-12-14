// Drop and picker rules for the contract comparison page. A slot takes one
// DOCX or PDF. Other types are named and refused. The bytes are copied into
// memory before they sit in the form, same reason as the file library: Chrome
// re-checks a path-backed file when the request is finally sent, and a file
// that changed in that gap never leaves the browser.

export function isCompareFile(file) {
  const name = String(file?.name || '').toLowerCase();
  return name.endsWith('.docx') || name.endsWith('.pdf');
}

function asFileList(files) {
  if (!files) return [];
  if (typeof files[Symbol.iterator] === 'function') return [...files];
  const length = Number(files.length) || 0;
  return Array.from({ length }, (_, index) => files[index]).filter((item) => item != null);
}

export function acceptCompareDrop(dataTransfer) {
  const files = asFileList(dataTransfer?.files);
  if (!files.length) return { ok: false, reason: 'empty' };
  const file = files[0];
  if (!isCompareFile(file)) return { ok: false, reason: 'type', name: String(file?.name || '') };
  return { ok: true, file, extra: files.length > 1 ? files.length : 0 };
}

export function compareDropMessage(decision, t) {
  if (!decision || decision.reason === 'disabled') return { error: '', note: '' };
  if (decision.ok) {
    const note = decision.extra > 1 ? t.dropKept(decision.extra, decision.file.name) : '';
    return { error: '', note };
  }
  if (decision.reason === 'empty') return { error: t.dropEmpty, note: '' };
  const detail = decision.name ? `${decision.name} — ${t.typeError}` : t.typeError;
  return { error: detail, note: '' };
}

// The slot's drop listener. preventDefault is required or the browser opens
// the file instead of handing it to the page. The slot id travels with the
// call, so a drop on Contract A never lands in Contract B.
export function handleCompareSlotDrop(event, { slot, disabled = false, onOver, onAccept } = {}) {
  event.preventDefault();
  event.stopPropagation();
  if (typeof onOver === 'function') onOver(slot, false);
  if (disabled) {
    const skipped = { ok: false, reason: 'disabled' };
    onAccept?.(slot, skipped);
    return { slot, ...skipped };
  }
  const decision = acceptCompareDrop(event.dataTransfer);
  onAccept?.(slot, decision);
  return { slot, ...decision };
}

export async function snapshotCompareFile(file) {
  const bytes = await file.arrayBuffer();
  return new File([bytes], file.name, {
    type: file.type || 'application/octet-stream',
    lastModified: file.lastModified,
  });
}
