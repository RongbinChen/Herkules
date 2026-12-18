import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_LIBRARY_BYTES, isAllowedLibraryFile } from '../../../shared/fileLibrary.js';
import { FILES_STRINGS, libraryErrorText } from '../i18n/files.js';
import {
  batchPercent,
  classifyAndCopy,
  collectDrop,
  consumePicker,
  describeLibraryProgress,
  folderIdFromDropTarget,
  isFileDrag,
  settleUpload,
} from './libraryUpload.js';

const MP4 = '690d18eb9a3af6ff474de12347385033.mp4';

function options(messages = FILES_STRINGS.en) {
  return {
    maxBytes: MAX_LIBRARY_BYTES,
    isAllowed: isAllowedLibraryFile,
    messages: { type: messages.errType, size: messages.errSize, read: messages.errRead },
  };
}

test('the picker is cleared only after the file bytes have been copied', async () => {
  const payload = new Uint8Array([7, 8, 9, 10]);
  const original = new File([payload], MP4, { type: 'video/mp4', lastModified: 1700000000000 });
  let valueDuringRead = 'unread';
  const input = {
    files: [original],
    value: `C:\\fakepath\\${MP4}`,
  };
  const read = original.arrayBuffer.bind(original);
  original.arrayBuffer = async () => {
    valueDuringRead = input.value;
    return read();
  };
  const { copies, failures } = await consumePicker(input, options());
  assert.equal(failures.length, 0);
  assert.equal(valueDuringRead, `C:\\fakepath\\${MP4}`);
  assert.equal(input.value, '');
  assert.equal(copies.length, 1);
  assert.notEqual(copies[0], original);
  assert.equal(copies[0].name, MP4);
  assert.equal(copies[0].size, payload.byteLength);
  assert.equal(copies[0].type, 'video/mp4');
  const saved = new Uint8Array(await copies[0].arrayBuffer());
  assert.deepEqual([...saved], [...payload]);
});

test('a file under the 60 MB limit is copied, and a larger one is not read', async () => {
  assert.ok(62700841 < MAX_LIBRARY_BYTES);
  let reads = 0;
  const selected = {
    name: MP4,
    size: 62700841,
    type: 'video/mp4',
    lastModified: 1,
    async arrayBuffer() {
      reads += 1;
      return new Uint8Array([1, 2]).buffer;
    },
  };
  const tooBig = {
    name: 'too-big.mp4',
    size: MAX_LIBRARY_BYTES + 1,
    type: 'video/mp4',
    lastModified: 1,
    async arrayBuffer() {
      reads += 1;
      throw new Error('should not read past the limit');
    },
  };
  const blocked = {
    name: 'run.exe',
    size: 12,
    type: 'application/octet-stream',
    lastModified: 1,
    async arrayBuffer() {
      reads += 1;
      throw new Error('should not read a blocked type');
    },
  };
  const input = { files: [tooBig, blocked, selected], value: 'C:\\fakepath\\batch' };
  const { copies, failures } = await consumePicker(input, options());
  assert.equal(input.value, '');
  assert.equal(reads, 1);
  assert.equal(copies.length, 1);
  assert.equal(copies[0].name, MP4);
  assert.deepEqual(failures, [FILES_STRINGS.en.errSize, FILES_STRINGS.en.errType]);
});

test('an unreadable file clears the picker and reports the read failure', async () => {
  const input = {
    files: [{
      name: MP4,
      size: 62700841,
      type: 'video/mp4',
      lastModified: 1,
      arrayBuffer: async () => { throw new DOMException('The requested file could not be read', 'NotReadableError'); },
    }],
    value: `C:\\fakepath\\${MP4}`,
  };
  const { copies, failures } = await consumePicker(input, options(FILES_STRINGS.zh));
  assert.equal(copies.length, 0);
  assert.equal(input.value, '');
  assert.deepEqual(failures, [FILES_STRINGS.zh.errRead]);
});

test('upload failures stay visible after a refresh that clears the banner', async () => {
  const network = Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
  for (const lang of ['zh', 'en']) {
    const t = FILES_STRINGS[lang];
    const failure = libraryErrorText(network, t, { upload: true });
    let banner = failure;
    const message = await settleUpload({
      failures: [failure],
      didUpload: true,
      reload: async () => {
        banner = '';
        return true;
      },
    });
    banner = message === null ? banner : message;
    assert.equal(banner, t.errUpload);
    assert.match(banner, lang === 'zh' ? /没有保存/ : /was not saved/);
  }
});

test('the files page does not clear the picker before the upload copy', () => {
  const src = readFileSync(new URL('../components/FilesPage.jsx', import.meta.url), 'utf8');
  const api = readFileSync(new URL('../api/api.js', import.meta.url), 'utf8');
  assert.match(src, /consumePicker\(pickerInput/);
  assert.match(src, /settleUpload\(/);
  assert.match(src, /collectDrop\(/);
  assert.match(src, /describeLibraryProgress\(/);
  assert.match(src, /data-drop-folder/);
  assert.match(src, /proposedLibraryName\(/);
  assert.match(api, /onUploadProgress/);
  assert.doesNotMatch(src, /uploadFiles\([\s\S]{0,80}\);\s*event\.target\.value\s*=\s*''/);
});

test('classifyAndCopy reads a dropped file into memory before upload', async () => {
  const file = new File([new Uint8Array([4, 5])], 'clip.mp4', { type: 'video/mp4' });
  const { copies, failures } = await classifyAndCopy([file], options());
  assert.equal(failures.length, 0);
  assert.equal(copies[0].size, 2);
  assert.equal(copies[0].name, 'clip.mp4');
});

test('a dropped folder is skipped and an empty text file is kept', () => {
  const note = new File(['hi'], 'note.txt', { type: 'text/plain' });
  const empty = new File([], 'blank.txt', { type: '' });
  const folderFile = new File([], 'Photos');
  const dataTransfer = {
    types: ['Files'],
    items: [
      {
        kind: 'file',
        getAsFile: () => note,
        webkitGetAsEntry: () => ({ isDirectory: false, isFile: true, name: note.name }),
      },
      {
        kind: 'file',
        getAsFile: () => folderFile,
        webkitGetAsEntry: () => ({ isDirectory: true, isFile: false, name: 'Photos' }),
      },
    ],
  };
  assert.equal(isFileDrag(dataTransfer), true);
  const collected = collectDrop(dataTransfer);
  assert.deepEqual(collected.directories, ['Photos']);
  assert.deepEqual(collected.files.map((file) => file.name), ['note.txt']);

  const fallback = collectDrop({
    files: [empty, folderFile],
  });
  assert.deepEqual(fallback.files.map((file) => file.name), ['blank.txt']);
  assert.deepEqual(fallback.directories, ['Photos']);
  assert.equal(isFileDrag({ types: ['text/plain'] }), false);
});

test('a folder row is the drop target only when the pointer is on that row', () => {
  const row = {
    getAttribute: (name) => (name === 'data-drop-folder' ? '8' : null),
    closest(selector) {
      return selector === '[data-drop-folder]' ? this : null;
    },
  };
  const child = { closest: (selector) => row.closest(selector) };
  const page = { closest: () => null };
  assert.equal(folderIdFromDropTarget(child), 8);
  assert.equal(folderIdFromDropTarget(page), null);
  assert.equal(folderIdFromDropTarget(null), null);
});

test('upload progress is the share of bytes sent, and a finished body is still saving', () => {
  const files = [
    { name: 'a.mp4', size: 100 },
    { name: 'b.mp4', size: 300 },
  ];
  assert.equal(batchPercent(files, 0, 50, 100), 13);
  assert.equal(batchPercent(files, 1, 150, 300), 63);
  const firstDone = describeLibraryProgress(files, 0, { loaded: 100, total: 100 });
  assert.equal(firstDone.phase, 'saving');
  assert.equal(firstDone.percent, 25);
  assert.equal(firstDone.index, 1);
  assert.equal(firstDone.count, 2);
  const lastDone = describeLibraryProgress(files, 1, { loaded: 300, total: 300 });
  assert.equal(lastDone.phase, 'saving');
  assert.equal(lastDone.percent, 100);
  assert.equal(lastDone.name, 'b.mp4');
  const sending = describeLibraryProgress(files, 1, { loaded: 0, total: 300 });
  assert.equal(sending.phase, 'sending');
  assert.equal(sending.percent, 25);
});
