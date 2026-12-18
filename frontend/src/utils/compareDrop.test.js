import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPARE_STRINGS } from '../i18n/contractCompare.js';
import {
  acceptCompareDrop,
  compareDropMessage,
  handleCompareSlotDrop,
  isCompareFile,
  snapshotCompareFile,
} from './compareDrop.js';

const t = COMPARE_STRINGS.en;

function dropEvent(names) {
  let prevented = 0;
  let stopped = 0;
  return {
    prevented: () => prevented,
    stopped: () => stopped,
    preventDefault() { prevented += 1; },
    stopPropagation() { stopped += 1; },
    dataTransfer: {
      files: names.map((name) => ({ name, size: name.length })),
    },
  };
}

test('a DOCX dropped on contract A and a PDF dropped on contract B stay in those slots', () => {
  const files = { a: null, b: null };
  let error = '';
  let note = '';
  const over = [];

  function onAccept(slot, decision) {
    const message = compareDropMessage(decision, t);
    error = message.error;
    note = message.note;
    if (decision.ok) files[slot] = decision.file;
  }

  const ontoA = dropEvent(['alpha-draft.docx']);
  const placedA = handleCompareSlotDrop(ontoA, { slot: 'a', onOver: (slot, active) => over.push([slot, active]), onAccept });
  const ontoB = dropEvent(['beta-signed.PDF']);
  const placedB = handleCompareSlotDrop(ontoB, { slot: 'b', onOver: () => {}, onAccept });

  assert.equal(placedA.slot, 'a');
  assert.equal(placedA.file.name, 'alpha-draft.docx');
  assert.equal(placedB.slot, 'b');
  assert.equal(placedB.file.name, 'beta-signed.PDF');
  assert.equal(files.a.name, 'alpha-draft.docx');
  assert.equal(files.b.name, 'beta-signed.PDF');
  assert.equal(error, '');
  assert.equal(ontoA.prevented(), 1);
  assert.equal(ontoB.stopped(), 1);
  assert.deepEqual(over, [['a', false]]);
});

test('a drop on one slot does not replace the other, and other file types are named', () => {
  const files = { a: { name: 'alpha-draft.docx' }, b: { name: 'beta-signed.pdf' } };
  let error = '';

  function onAccept(slot, decision) {
    error = compareDropMessage(decision, t).error;
    if (decision.ok) files[slot] = decision.file;
  }

  const rejected = handleCompareSlotDrop(dropEvent(['notes.xlsx']), {
    slot: 'a',
    onAccept,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'type');
  assert.equal(files.a.name, 'alpha-draft.docx');
  assert.equal(files.b.name, 'beta-signed.pdf');
  assert.match(error, /notes\.xlsx/);
  assert.match(error, /Only DOCX and PDF/);

  handleCompareSlotDrop(dropEvent(['later.docx']), { slot: 'b', onAccept });
  assert.equal(files.a.name, 'alpha-draft.docx');
  assert.equal(files.b.name, 'later.docx');
});

test('an empty drop and a disabled slot are refused without a file', () => {
  const empty = handleCompareSlotDrop(dropEvent([]), { slot: 'b', onAccept: () => {} });
  assert.equal(empty.slot, 'b');
  assert.equal(empty.reason, 'empty');
  assert.equal(compareDropMessage(empty, t).error, t.dropEmpty);

  let accepted = 0;
  const held = handleCompareSlotDrop(dropEvent(['a.docx']), {
    slot: 'a',
    disabled: true,
    onAccept: () => { accepted += 1; },
  });
  assert.equal(held.reason, 'disabled');
  assert.equal(accepted, 1);
  assert.equal(compareDropMessage(held, t).error, '');
});

test('several files dropped on one slot keep the first and say so', () => {
  const decision = acceptCompareDrop({
    files: [{ name: 'first.docx' }, { name: 'second.pdf' }, { name: 'third.docx' }],
  });
  assert.equal(decision.file.name, 'first.docx');
  assert.equal(decision.extra, 3);
  const message = compareDropMessage(decision, COMPARE_STRINGS.zh);
  assert.match(message.note, /3/);
  assert.match(message.note, /first\.docx/);
  assert.equal(message.error, '');
});

test('extensions are the rule, including uppercase, and a copy is not the original file', async () => {
  assert.equal(isCompareFile({ name: 'A.DOCX' }), true);
  assert.equal(isCompareFile({ name: 'A.PDF' }), true);
  assert.equal(isCompareFile({ name: 'A.doc' }), false);
  assert.equal(isCompareFile({ name: 'A.pdf.exe' }), false);
  assert.equal(isCompareFile({ name: '' }), false);

  const file = new File(['contract-bytes'], 'slot-a.docx', { type: 'application/octet-stream' });
  const copy = await snapshotCompareFile(file);
  assert.notEqual(copy, file);
  assert.equal(copy.name, 'slot-a.docx');
  assert.equal(await copy.text(), 'contract-bytes');
});
