import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadJsxModule } from '../test/loadJsx.js';
import { COMPARE_STRINGS, initialContractsLang } from '../i18n/contractCompare.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '..');

const base = {
  lang: 'en',
  onLang: () => {},
  onDashboard: () => {},
  fileA: null,
  fileB: null,
  onPick: () => {},
  onDropped: () => {},
  onOver: () => {},
  overSlot: null,
  onStart: () => {},
  onReset: () => {},
  status: null,
  error: '',
  note: '',
  busy: false,
  onDownload: () => {},
  nowLabel: '',
};

function slotTag(html, slot) {
  const tag = html.match(new RegExp(`<div[^>]*data-drop-slot="${slot}"[^>]*>`));
  assert.ok(tag, `slot ${slot} missing from ${html}`);
  return tag[0];
}

function slotBlock(html, slot) {
  const start = html.indexOf(`data-drop-slot="${slot}"`);
  assert.ok(start >= 0, slot);
  const next = html.indexOf('data-drop-slot=', start + 16);
  return html.slice(start, next === -1 ? html.length : next);
}

test('the compare page shows a drop target for each contract and names no amounts', async () => {
  const { ContractCompareView } = await loadJsxModule(path.join(here, 'ContractCompare.jsx'));
  const html = renderToStaticMarkup(createElement(ContractCompareView, { ...base, t: COMPARE_STRINGS.en }));
  assert.match(html, /Compare contracts/);
  assert.match(html, /Contract A/);
  assert.match(html, /Contract B/);
  assert.match(slotTag(html, 'a'), /Contract A\. Drop a DOCX or PDF here, or choose a file/);
  assert.match(slotTag(html, 'b'), /Contract B\. Drop a DOCX or PDF here, or choose a file/);
  assert.match(html, /Drop a DOCX or PDF here, or choose a file/);
  assert.match(html, /overflow-x-hidden/);
  assert.match(html, /min-w-0/);
  assert.match(html, /grid-cols-1/);
  assert.match(html, /sm:grid-cols-2/);
  assert.match(html, /flex-wrap/);
  assert.match(html, /break-words/);
  assert.doesNotMatch(html, /PIN/);
  assert.doesNotMatch(html, /EUR/);
  assert.doesNotMatch(html, /whitespace-nowrap/);
  assert.doesNotMatch(html, /min-w-\[/);
});

test('dragging over one slot highlights only that slot', async () => {
  const { ContractCompareView } = await loadJsxModule(path.join(here, 'ContractCompare.jsx'));
  const overA = renderToStaticMarkup(createElement(ContractCompareView, {
    ...base,
    t: COMPARE_STRINGS.en,
    overSlot: 'a',
  }));
  assert.match(slotBlock(overA, 'a'), /border-brand-500/);
  assert.match(slotBlock(overA, 'a'), /Drop to use this file/);
  assert.doesNotMatch(slotBlock(overA, 'b'), /border-brand-500/);
  assert.doesNotMatch(slotBlock(overA, 'b'), /Drop to use this file/);

  const overB = renderToStaticMarkup(createElement(ContractCompareView, {
    ...base,
    t: COMPARE_STRINGS.zh,
    lang: 'zh',
    overSlot: 'b',
    fileA: { name: 'already.docx' },
  }));
  assert.match(slotBlock(overB, 'b'), /border-brand-500/);
  assert.match(slotBlock(overB, 'b'), /松开即可选用/);
  assert.doesNotMatch(slotBlock(overB, 'a'), /border-brand-500/);
  assert.match(overB, /already\.docx/);
  assert.match(overB, /truncate/);
});

test('a running comparison shows progress instead of a blank wait', async () => {
  const { ContractCompareView } = await loadJsxModule(path.join(here, 'ContractCompare.jsx'));
  const html = renderToStaticMarkup(createElement(ContractCompareView, {
    ...base,
    t: COMPARE_STRINGS.en,
    fileA: { name: 'very-long-contract-name-that-must-truncate.docx' },
    fileB: { name: 'later.pdf' },
    status: { status: 'running', phase: 'model', percent: 42, run: 2, startedAt: new Date().toISOString() },
    nowLabel: '1:05',
  }));
  assert.match(html, /Comparing with the local model/);
  assert.match(html, /continuation 2/);
  assert.match(html, /progressbar/);
  assert.match(html, /42%/);
  assert.match(html, /1:05/);
  assert.match(html, /several minutes/);
  assert.match(html, /truncate/);
  assert.match(html, /very-long-contract-name-that-must-truncate\.docx/);
  assert.match(html, /later\.pdf/);
  assert.doesNotMatch(html, /EUR/);
});

test('a finished comparison offers Word and PDF downloads', async () => {
  const { ContractCompareView } = await loadJsxModule(path.join(here, 'ContractCompare.jsx'));
  const html = renderToStaticMarkup(createElement(ContractCompareView, {
    ...base,
    t: COMPARE_STRINGS.zh,
    lang: 'zh',
    status: {
      status: 'done',
      phase: 'done',
      percent: 100,
      downloads: { docx: true, pdf: true },
      files: {
        earlier: { contractNo: 'HT-YNZL-261012-013', filename: 'a.docx' },
        later: { contractNo: 'HT-YNZL-261211-025', filename: 'b.pdf' },
      },
      commentCount: 34,
    },
  }));
  assert.match(html, /合同比较/);
  assert.match(html, /下载 Word/);
  assert.match(html, /下载 PDF/);
  assert.match(html, /HT-YNZL-261012-013/);
  assert.match(html, /Word 批注 34/);
  assert.doesNotMatch(html, /2,020,000/);
});

test('a rejected file is explained on the page', async () => {
  const { ContractCompareView } = await loadJsxModule(path.join(here, 'ContractCompare.jsx'));
  const html = renderToStaticMarkup(createElement(ContractCompareView, {
    ...base,
    t: COMPARE_STRINGS.en,
    error: 'notes.xlsx — Only DOCX and PDF files can be compared.',
  }));
  assert.match(html, /role="alert"/);
  assert.match(html, /notes\.xlsx/);
  assert.match(html, /Only DOCX and PDF/);
});

test('the page follows a language the user already chose', () => {
  const storage = { getItem: (key) => (key === 'filesLang' ? 'zh' : null) };
  assert.equal(initialContractsLang(storage), 'zh');
  const own = { getItem: (key) => (key === 'contractsLang' ? 'en' : 'zh') };
  assert.equal(initialContractsLang(own), 'en');
});

test('comparison is its own route and is gone from the contracts page', () => {
  const app = readFileSync(path.join(src, 'App.jsx'), 'utf8');
  const dash = readFileSync(path.join(src, 'components/Dashboard.jsx'), 'utf8');
  const contracts = readFileSync(path.join(src, 'components/ContractsPage.jsx'), 'utf8');
  const api = readFileSync(path.join(src, 'api/api.js'), 'utf8');
  const page = readFileSync(path.join(here, 'ContractCompare.jsx'), 'utf8');

  assert.match(app, /path="\/contract-compare" element=\{token \? <ContractComparePage/);
  assert.match(dash, /path: '\/contract-compare'/);
  assert.match(dash, /Compare contracts/);
  assert.doesNotMatch(contracts, /ContractCompare/);
  assert.doesNotMatch(contracts, /contract-compare/);
  assert.match(api, /contractCompareAPI/);
  assert.match(api, /\/contract-compare/);
  assert.doesNotMatch(api, /\/contracts\/compare/);
  assert.match(page, /data-drop-slot/);
  assert.match(page, /handleCompareSlotDrop/);
  assert.doesNotMatch(page, /useContractUnlock|X-Contract-Token|contractsAPI/);
});
