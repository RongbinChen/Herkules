import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadJsxModule } from '../../test/loadJsx.js'
import { STRINGS } from '../../i18n/visitReports.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const TOKEN = 'a'.repeat(40)

test('the share panel offers a link to copy, or a way to turn sharing off, in both languages', async () => {
  const { ShareReportPanel } = await loadJsxModule(path.join(here, 'ShareReportControl.jsx'))
  const origin = 'https://www.herkulesgroup-china.com'

  const off = renderToStaticMarkup(createElement(ShareReportPanel, {
    t: STRINGS.en,
    shareToken: '',
    origin,
  }))
  assert.match(off, /Create link/)
  assert.match(off, /Sharing is off/)
  assert.doesNotMatch(off, /Copy link/)
  assert.doesNotMatch(off, /mailto:/)
  assert.doesNotMatch(off, /Turn off sharing/)

  const on = renderToStaticMarkup(createElement(ShareReportPanel, {
    t: STRINGS.en,
    shareToken: TOKEN,
    origin,
  }))
  assert.match(on, /Copy link/)
  assert.match(on, /Turn off sharing/)
  assert.match(on, new RegExp(`value="https://www.herkulesgroup-china.com/visit-reports/share/${TOKEN}"`))
  assert.match(on, /Anyone with this link can read this report/)
  assert.doesNotMatch(on, /Create link/)
  assert.doesNotMatch(on, />Edit</)
  assert.doesNotMatch(on, />Delete</)

  const zh = renderToStaticMarkup(createElement(ShareReportPanel, {
    t: STRINGS.zh,
    shareToken: TOKEN,
    origin,
    copied: true,
  }))
  assert.match(zh, /复制链接|已复制/)
  assert.match(zh, /停止分享/)
  assert.match(zh, /已复制/)
  assert.match(zh, /拿到链接的人/)
})
