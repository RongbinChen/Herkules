import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyVisitReport } from '../../../shared/visitReportTeam.js'
import { filterVisitReportsForTab } from './visitReportListFilter.js'

const jinguiBody = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../shared/fixtures/guangxi-jingui-original.md'),
  'utf8',
)

const users = [
  { id: 5, name: 'Rongbin Chen', team: 'WRC' },
  { id: 2, name: 'Greg Lewis', team: 'HRC' },
  { id: 7, name: 'Boldoo Bao', team: 'WRC' },
  { id: 4, name: 'Pat Other', team: 'OTHER' },
]

const jingui = {
  id: 70,
  title: 'APP Guangxi Jingui technical requirements discussion for grinders (2026-11-04)',
  authorId: 5,
  author: { id: 5, name: 'Rongbin Chen' },
  content: { originalBody: jinguiBody },
}

const waldrich = {
  id: 12,
  authorId: 7,
  author: { id: 7, name: 'Boldoo Bao' },
  content: {
    meta: { author: 'Boldoo Bao' },
    originalBody: [
      'WALDRICH SIEGEN',
      '',
      '| To | M. Thoma | From | Boldoo Bao |',
      '| --- | --- | --- | --- |',
      '| Company | Example Mill | Date | 26.11.2026 |',
      '| Participants Customer | Participants WaldrichSiegen |',
      '| --- | --- |',
      '| Mr. A | Boldoo Bao |',
    ].join('\n'),
  },
}

const manual = {
  id: 3,
  authorId: 5,
  author: { id: 5, name: 'Rongbin Chen' },
  content: { originalBody: 'Shop notes from the walk-through.' },
}

const other = {
  id: 9,
  authorId: 4,
  author: { id: 4, name: 'Pat Other' },
  content: { originalBody: 'Inquiry sent to Herkules, Waldrich, SBA and 2 other overseas suppliers.' },
}

const rows = [jingui, waldrich, manual, other]

test('the Guangxi Jingui stored original is on the HRC tab and not under a person', () => {
  const classified = classifyVisitReport(jingui, users)
  assert.equal(classified.team, 'HRC')
  assert.equal(classified.personId, null)
  assert.equal(classified.source, 'participants')
  assert.deepEqual(filterVisitReportsForTab(rows, { team: 'HRC', users }).map((row) => row.id), [70])
  assert.deepEqual(filterVisitReportsForTab(rows, { team: 'HRC', personId: 2, users }).map((row) => row.id), [])
  assert.deepEqual(filterVisitReportsForTab(rows, { team: 'WRC', users }).map((row) => row.id), [12, 3])
  assert.deepEqual(filterVisitReportsForTab(rows, { team: 'WRC', personId: 5, users }).map((row) => row.id), [3])
  assert.deepEqual(filterVisitReportsForTab(rows, { team: 'WRC', personId: 7, users }).map((row) => row.id), [12])
})

test('All keeps every report, including OTHER, and a company tab does not', () => {
  assert.deepEqual(filterVisitReportsForTab(rows, { team: 'ALL', users }).map((row) => row.id), [70, 12, 3, 9])
  assert.equal(filterVisitReportsForTab(rows, { team: 'HRC', users }).some((row) => row.id === 9), false)
  assert.equal(filterVisitReportsForTab(rows, { team: 'WRC', users }).some((row) => row.id === 9), false)
  assert.equal(filterVisitReportsForTab(null, { team: 'HRC', users }).length, 0)
})

test('a From user follows the document when the saver is on the other team', () => {
  const moved = {
    ...waldrich,
    id: 13,
    authorId: 2,
    content: {
      meta: { author: 'Boldoo Bao' },
      originalBody: waldrich.content.originalBody,
    },
  }
  assert.equal(classifyVisitReport(moved, users).team, 'WRC')
  assert.equal(classifyVisitReport(moved, users).personId, 7)
  assert.deepEqual(
    filterVisitReportsForTab([moved], { team: 'HRC', users }).map((row) => row.id),
    [],
  )
  assert.deepEqual(
    filterVisitReportsForTab([moved], { team: 'WRC', personId: 7, users }).map((row) => row.id),
    [13],
  )
})
