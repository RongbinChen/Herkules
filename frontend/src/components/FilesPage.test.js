import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadJsxModule } from '../test/loadJsx.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DWG = 'JZ-S-P-00-001 总平面布置图 2026.09.26_t3.dwg';

const nodes = [
  {
    id: 7,
    kind: 'FILE',
    name: DWG,
    size: 2400000,
    typeLabel: 'DWG',
    parentId: null,
    starred: true,
    shareCount: 0,
    uploadedBy: { id: 1, name: 'Ada Lovelace' },
    createdAt: '2026-09-26T02:00:00.000Z',
    updatedAt: '2026-09-26T02:00:00.000Z',
  },
  {
    id: 8,
    kind: 'FOLDER',
    name: '总图',
    size: null,
    typeLabel: 'FOLDER',
    parentId: null,
    starred: false,
    shareCount: 0,
    uploadedBy: { id: 1, name: 'Ada Lovelace' },
    createdAt: '2026-09-26T02:00:00.000Z',
    updatedAt: '2026-09-26T02:00:00.000Z',
  },
];

function render(Browser, strings, lang, extra = {}) {
  const t = strings[lang];
  return renderToStaticMarkup(createElement(Browser, {
    t,
    lang,
    onLang: () => {},
    onDashboard: () => {},
    status: { configured: true, reachable: true },
    loading: false,
    error: '',
    breadcrumb: [],
    nodes,
    filter: '',
    onFilter: () => {},
    selectedIds: [],
    onToggle: () => {},
    onToggleAll: () => {},
    onOpenFolder: () => {},
    onCrumb: () => {},
    onUploadClick: () => {},
    onDropFiles: () => {},
    onDownload: () => {},
    onShare: () => {},
    onMove: () => {},
    onDelete: () => {},
    onNewFolder: () => {},
    onAction: () => {},
    ...extra,
  }));
}

test('the files page is bilingual, truncates long names, and does not force a wide layout', async () => {
  const { FilesBrowser, ExpiryPicker } = await loadJsxModule(path.join(here, 'FilesPage.jsx'));
  const { FILES_STRINGS } = await import('../i18n/files.js');

  const en = render(FilesBrowser, FILES_STRINGS, 'en');
  assert.match(en, />Files</);
  assert.match(en, />Upload</);
  assert.match(en, />Download</);
  assert.match(en, />Share</);
  assert.match(en, />Move</);
  assert.match(en, />Delete</);
  assert.match(en, new RegExp(DWG.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(en, /overflow-x-hidden/);
  assert.match(en, /min-w-0/);
  assert.match(en, /flex-wrap/);
  assert.match(en, /truncate text-sm font-medium text-slate-800/);
  assert.doesNotMatch(en, /min-w-\[/);
  assert.doesNotMatch(en, /whitespace-nowrap/);

  const zh = render(FilesBrowser, FILES_STRINGS, 'zh', { menuNodeId: 7 });
  assert.match(zh, />文件</);
  assert.match(zh, />上传</);
  assert.match(zh, />下载</);
  assert.match(zh, />分享</);
  assert.match(zh, />移动</);
  assert.match(zh, />删除</);
  assert.match(zh, />加星|取消星标/);
  assert.match(zh, />重命名</);
  assert.match(zh, />复制</);
  assert.match(zh, />查看分享管理</);
  assert.match(zh, />查看文件信息</);
  assert.match(zh, /max-w-\[calc\(100vw-1rem\)\]/);
  assert.match(zh, /max-h-\[70vh\]/);
  assert.match(zh, /overflow-y-auto/);

  const zhError = render(FilesBrowser, FILES_STRINGS, 'zh', { error: FILES_STRINGS.zh.errUpload });
  assert.match(zhError, /role="alert"/);
  assert.match(zhError, /上传失败，文件没有保存。请重试。/);
  const enError = render(FilesBrowser, FILES_STRINGS, 'en', { error: FILES_STRINGS.en.errUpload });
  assert.match(enError, /role="alert"/);
  assert.match(enError, /Upload failed\. The file was not saved\. Please try again\./);
  const busy = render(FilesBrowser, FILES_STRINGS, 'zh', { uploading: true });
  assert.match(busy, /正在上传/);
  assert.match(busy, /disabled=""[^>]*>上传</);

  const picker = renderToStaticMarkup(createElement(ExpiryPicker, {
    days: 7, onDays: () => {}, t: FILES_STRINGS.zh,
  }));
  assert.match(picker, /7 天/);
  assert.match(picker, /15 天/);
  assert.match(picker, /30 天/);
  assert.match(picker, /flex-wrap/);
  assert.match(picker, /aria-checked="true"/);
});
