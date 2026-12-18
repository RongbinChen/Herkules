import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadJsxModule } from '../../test/loadJsx.js'

const here = path.dirname(fileURLToPath(import.meta.url))

function report(overrides = {}) {
  return {
    id: 12,
    title: 'Hainan grinder visit',
    visitDate: '2026-10-26T00:00:00.000Z',
    status: 'FINAL',
    summary: 'Roundness still reaches 5 microns.',
    customer: { id: 4, name: 'APP Jinhai Hainan' },
    author: { name: 'Boldoo Bao' },
    content: {
      bodySource: 'original',
      originalBody: 'The existing ProfiGrind is performing well.',
      meta: { location: 'Danzhou' },
      extractionWarnings: [{ code: 'text-box' }],
      targets: [{ title: 'Address the drive', date: '2026-11-01' }],
    },
    attachments: [
      { name: 'roll.jpg', kind: 'image', storedName: 'roll.jpg', caption: 'Steel roll on the machine' },
      { name: 'original.docx', kind: 'document', storedName: 'original.docx' },
    ],
    ...overrides,
  }
}

test('the public article is the report, without edit, summarize, or the Word file', async () => {
  const { default: VisitReportArticle } = await loadJsxModule(path.join(here, 'VisitReportArticle.jsx'))
  const { VisitReportPublicView } = await loadJsxModule(path.join(here, '../VisitReportShare.jsx'))

  const article = renderToStaticMarkup(createElement(VisitReportArticle, {
    report: report(),
    lang: 'en',
    shareToken: 'a'.repeat(40),
  }))
  assert.match(article, /Hainan grinder visit/)
  assert.match(article, /Roundness still reaches 5 microns/)
  assert.match(article, /The existing ProfiGrind is performing well/)
  assert.match(article, /Steel roll on the machine/)
  assert.match(article, /Address the drive/)
  assert.match(article, /APP Jinhai Hainan/)
  assert.match(article, /Final/)
  assert.match(article, /Danzhou/)
  assert.doesNotMatch(article, /AI Summarize/)
  assert.doesNotMatch(article, /Original Word file/)
  assert.doesNotMatch(article, /can be downloaded/)
  assert.doesNotMatch(article, /href="\/customers\//)

  const draft = renderToStaticMarkup(createElement(VisitReportArticle, {
    report: report({ status: 'DRAFT', title: 'Draft notes' }),
    lang: 'zh',
    shareToken: 'b'.repeat(40),
  }))
  assert.match(draft, /草稿/)
  assert.match(draft, /摘要/)
  assert.match(draft, /原文/)
  assert.doesNotMatch(draft, /定稿/)
  assert.doesNotMatch(draft, /AI 概括总结/)

  const page = renderToStaticMarkup(createElement(VisitReportPublicView, {
    report: report(),
    lang: 'en',
    onLang: () => {},
    shareToken: 'a'.repeat(40),
  }))
  assert.match(page, /Read-only/)
  assert.match(page, />EN</)
  assert.match(page, /中文/)
  assert.match(page, /Hainan grinder visit/)
  assert.doesNotMatch(page, /AI Summarize/)
  assert.doesNotMatch(page, />Edit</)
  assert.doesNotMatch(page, />Delete</)
  assert.doesNotMatch(page, /⬇ Word/)
  assert.doesNotMatch(page, /data-share-control/)

  const pageZh = renderToStaticMarkup(createElement(VisitReportPublicView, {
    report: report({ status: 'FINAL' }),
    lang: 'zh',
    onLang: () => {},
    shareToken: 'a'.repeat(40),
  }))
  assert.match(pageZh, /只读/)
  assert.match(pageZh, /定稿/)
})

test('the article hides the unselected report-type line above the original report', async () => {
  const { default: VisitReportArticle } = await loadJsxModule(path.join(here, 'VisitReportArticle.jsx'))
  const hidden = renderToStaticMarkup(createElement(VisitReportArticle, {
    report: report({
      title: 'Please select type of report',
      content: {
        bodySource: 'original',
        originalBody: [
          '**Please select type of report:**',
          '',
          'Trip Report',
          '',
          'The shop reported a drive problem.',
          '',
          'Service Report',
        ].join('\n'),
        targets: [],
      },
    }),
    lang: 'en',
    shareToken: 'c'.repeat(40),
  }))
  assert.doesNotMatch(hidden, /Please select type of report/i)
  assert.match(hidden, /Original report/)
  assert.match(hidden, /Trip Report/)
  assert.match(hidden, /Service Report/)
  assert.match(hidden, /The shop reported a drive problem/)

  const kept = renderToStaticMarkup(createElement(VisitReportArticle, {
    report: report({
      title: 'Visit Report',
      content: {
        bodySource: 'original',
        originalBody: '**Please select type of report**\n\nService Report\n\nNotes from the floor.',
        targets: [],
      },
    }),
    lang: 'en',
  }))
  assert.match(kept, /Visit Report/)
  assert.match(kept, /Service Report/)
  assert.match(kept, /Notes from the floor/)
  assert.doesNotMatch(kept, /Please select type of report/i)
})

test('the logged-in article still offers summarize, the customer, and the original file', async () => {
  const { default: VisitReportArticle } = await loadJsxModule(path.join(here, 'VisitReportArticle.jsx'))
  const html = renderToStaticMarkup(createElement(VisitReportArticle, {
    report: report(),
    lang: 'en',
    onOpenCustomer: () => {},
    onSummarize: () => {},
    onDownloadOriginal: () => {},
  }))
  assert.match(html, /AI Summarize/)
  assert.match(html, /Original Word file/)
  assert.match(html, /can be downloaded/)
  assert.match(html, /APP Jinhai Hainan/)
  assert.match(html, /<button/)
})
