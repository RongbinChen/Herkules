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
