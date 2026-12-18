import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { visitReportSharePath, visitReportShareUrl } from './visitReportShare.js'

test('the public path is the share token, not the report id', () => {
  assert.equal(visitReportSharePath(''), '')
  assert.equal(visitReportSharePath('abc'), '/visit-reports/share/abc')
  assert.equal(
    visitReportShareUrl('https://www.herkulesgroup-china.com/', 'abc'),
    'https://www.herkulesgroup-china.com/visit-reports/share/abc',
  )
})

test('the share page is public and the numeric report page still requires login', () => {
  const app = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8')
  const shareLine = app.split('\n').find((line) => line.includes('/visit-reports/share/:token'))
  const idLine = app.split('\n').find((line) => line.includes('path="/visit-reports/:id"'))
  assert.ok(shareLine)
  assert.match(shareLine, /element=\{<VisitReportShare \/>\}/)
  assert.doesNotMatch(shareLine, /Navigate to="\/login"/)
  assert.match(idLine, /token \? <VisitReportDetail \/> : <Navigate to="\/login"/)
})
