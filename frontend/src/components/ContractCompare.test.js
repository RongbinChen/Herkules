import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadJsxModule } from '../test/loadJsx.js';
import { COMPARE_STRINGS, initialContractsLang } from '../i18n/contractCompare.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const base = {
  lang: 'en',
  onLang: () => {},
  open: true,
  onToggle: () => {},
  fileA: null,
  fileB: null,
  onPick: () => {},
  onStart: () => {},
  onReset: () => {},
  status: null,
  error: '',
  busy: false,
  onDownload: () => {},
  nowLabel: '',
};

test('the compare panel is closed until asked, and names no amounts', async () => {
  const { ContractCompareView } = await loadJsxModule(path.join(here, 'ContractCompare.jsx'));
  const html = renderToStaticMarkup(createElement(ContractCompareView, { ...base, t: COMPARE_STRINGS.en, open: false }));
  assert.match(html, /Compare contracts/);
  assert.match(html, />Compare</);
  assert.doesNotMatch(html, /Choose file/);
  assert.doesNotMatch(html, /EUR/);
  assert.match(html, /overflow-hidden/);
  assert.match(html, /min-w-0/);
});

test('a running comparison shows progress instead of a blank wait', async () => {
  const { ContractCompareView } = await loadJsxModule(path.join(here, 'ContractCompare.jsx'));
  const html = renderToStaticMarkup(createElement(ContractCompareView, {
    ...base,
    t: COMPARE_STRINGS.en,
    open: false,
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

test('the panel follows a language the user already chose', () => {
  const storage = { getItem: (key) => (key === 'filesLang' ? 'zh' : null) };
  assert.equal(initialContractsLang(storage), 'zh');
  const own = { getItem: (key) => (key === 'contractsLang' ? 'en' : 'zh') };
  assert.equal(initialContractsLang(own), 'en');
});
