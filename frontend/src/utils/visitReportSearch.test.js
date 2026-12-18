import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { filterVisitReportsByKeyword, parseSearchTokens, visitReportSearchHaystack } from './visitReportSearch.js'
import { groupVisitReportsByCustomer } from './visitReportGroups.js'

const here = path.dirname(fileURLToPath(import.meta.url))

const report = (overrides) => ({
  id: 1,
  title: 'Meeting in Shanghai with TM and Purchasing Dept.',
  visitDate: '2026-09-16T00:00:00.000Z',
  status: 'FINAL',
  summary: 'Discussed the Herkules grinder relocation.',
  rawNotes: 'Follow up on lead time.',
  threadKey: 'cb-123',
  customer: { id: 10, name: 'COSCO Shipping Heavy Industry (Shanghai)' },
  author: { id: 7, name: 'Stefan Elze' },
  content: {
    bodySource: 'original',
    originalBody: 'The yard asked about a roll grinder and spare parts.',
    attendees: 'Customer: 张伟 (Purchasing). WaldrichSiegen: Stefan Elze',
    needs: 'Need a quotation for the new machine.',
    meta: { location: 'Shanghai yard', machineType: 'WS 1000' },
  },
  attachments: [{ storedName: 'abc-photo.jpg', name: 'yard-photo.jpg', caption: 'Gantry on the shop floor' }],
  ...overrides,
})

const appReport = (overrides) => report({
  id: 2,
  title: 'APP Guangxi Jingui technical exchange for new grinder project (2026-11-26)',
  summary: 'Boldoo Bao conducted a technical exchange with APP Guangxi Jingui.',
  rawNotes: 'Approval of the application is still open.',
  customer: { id: 20, name: 'APP Jingui Pulp & Paper Co., Ltd.' },
  author: { id: 7, name: 'Boldoo Bao' },
  content: {
    originalBody: 'The application for a second grinder needs approval from APP Jingui.',
    meta: { location: 'Guangxi', author: 'Boldoo Bao' },
  },
  ...overrides,
})

const otherCompany = (overrides) => report({
  id: 3,
  title: 'Application review and approval workshop',
  summary: 'The application was sent for approval.',
  rawNotes: 'See the attached application form. Approval pending.',
  customer: { id: 30, name: 'Changshu Hongteng New Materials Technology Co., Ltd.' },
  author: { id: 8, name: 'Rongbin Chen' },
  content: {
    originalBody: 'Discussed the APP partner programme, the application, and final approval.',
    attendees: 'APP project team joined by phone.',
    meta: { location: 'Changshu', machineType: 'application line' },
  },
  attachments: [{ name: 'application.pdf', caption: 'Approval scan' }],
  ...overrides,
})

test('parseSearchTokens trims, lowercases, and splits on whitespace', () => {
  assert.deepEqual(parseSearchTokens('  COSCO   grinder '), ['cosco', 'grinder'])
  assert.deepEqual(parseSearchTokens('上海'), ['上海'])
  assert.deepEqual(parseSearchTokens('   '), [])
  assert.deepEqual(parseSearchTokens(''), [])
  assert.deepEqual(parseSearchTokens(null), [])
})

test('an empty query returns the original list, and does not mutate it', () => {
  const rows = [report({ id: 1 }), report({ id: 2, title: 'Other' })]
  const out = filterVisitReportsByKeyword(rows, '  ')
  assert.equal(out, rows)
  assert.deepEqual(rows.map((r) => r.id), [1, 2])
  assert.deepEqual(filterVisitReportsByKeyword(rows, ''), rows)
  assert.deepEqual(filterVisitReportsByKeyword(null, 'cosco'), [])
  assert.deepEqual(filterVisitReportsByKeyword(undefined, ''), [])
})

test('APP matches the customer name and not application or approval under another company', () => {
  const jingui = appReport({ id: 2, visitDate: '2026-11-26' })
  const jinguiOlder = appReport({
    id: 4,
    visitDate: '2026-11-04',
    title: 'APP Guangxi Jingui technical discussion on grinder requirements (2026-11-04)',
    summary: 'Ralf Klews visited APP Guangxi Jingui Pulp & Paper.',
  })
  const changshu = otherCompany({ id: 3, visitDate: '2026-11-25' })
  const erzhong = otherCompany({
    id: 5,
    visitDate: '2026-11-25',
    title: 'China National Erzhong Group rotor slotting enquiries',
    summary: 'Approval of the heavy-machine application.',
    customer: { id: 31, name: 'Erzhong (Deyang) Heavy Equipment Co., Ltd. (EHEC)' },
    content: { originalBody: 'The APP of the rotor line is still an application awaiting approval.' },
  })
  const tisco = otherCompany({
    id: 6,
    visitDate: '2026-11-10',
    title: 'TISCO Visit Report – New CRM Project',
    summary: 'TISCO plans a new CRM line. Application filed for approval.',
    customer: { id: 32, name: 'TISCO' },
    content: { originalBody: 'Mentioned APP only as a neighbouring mill. Pending approval.' },
  })
  const rows = [jingui, changshu, erzhong, tisco, jinguiOlder]

  for (const query of ['APP', 'app', 'App']) {
    assert.deepEqual(filterVisitReportsByKeyword(rows, query).map((r) => r.id), [2, 4], query)
  }
  assert.deepEqual(filterVisitReportsByKeyword(rows, 'jingui').map((r) => r.id), [2, 4])
  assert.deepEqual(filterVisitReportsByKeyword(rows, 'pulp').map((r) => r.id), [2, 4])
  assert.deepEqual(filterVisitReportsByKeyword(rows, 'application'), [])
  assert.deepEqual(filterVisitReportsByKeyword(rows, 'approval'), [])
  assert.deepEqual(filterVisitReportsByKeyword(rows, 'changshu').map((r) => r.id), [3])
  assert.deepEqual(filterVisitReportsByKeyword(rows, 'ehec').map((r) => r.id), [5])
  assert.deepEqual(filterVisitReportsByKeyword(rows, 'deyang').map((r) => r.id), [5])
  assert.deepEqual(filterVisitReportsByKeyword(rows, 'tisco').map((r) => r.id), [6])

  const visible = filterVisitReportsByKeyword(rows, 'APP')
  const groups = groupVisitReportsByCustomer(visible, 'en')
  assert.deepEqual(groups.map((group) => group.name), ['APP Jingui Pulp & Paper Co., Ltd.'])
  assert.equal(groups.reduce((sum, group) => sum + group.reports.length, 0), visible.length)
  assert.deepEqual(groups[0].reports.map((r) => r.id), [2, 4])
})

test('matches the customer name only, not title, summary, notes, author, or body', () => {
  const row = report()
  assert.deepEqual(filterVisitReportsByKeyword([row], 'cosco').map((r) => r.id), [1])
  assert.deepEqual(filterVisitReportsByKeyword([row], 'COSCO shipping').map((r) => r.id), [1])
  assert.deepEqual(filterVisitReportsByKeyword([row], 'shanghai').map((r) => r.id), [1])
  assert.equal(visitReportSearchHaystack(row), 'cosco shipping heavy industry (shanghai)')

  for (const query of ['purchasing', 'STEFAN', 'relocation', 'lead time', '张伟', 'yard', 'ws 1000', 'spare parts', 'gantry', '2026-09-16', 'grinder']) {
    assert.deepEqual(filterVisitReportsByKeyword([row], query), [], query)
  }
})

test('a Chinese customer name matches, and Chinese body text does not', () => {
  const row = report({
    title: '现场拜访',
    summary: '客户询问轧辊磨床交货期。',
    rawNotes: '轧辊磨床',
    content: { originalBody: '客户询问轧辊磨床交货期。' },
    customer: { id: 10, name: '中远海运重工（上海）' },
    attachments: [],
  })
  assert.equal(visitReportSearchHaystack(row), '中远海运重工（上海）')
  assert.deepEqual(filterVisitReportsByKeyword([row], '中远').map((r) => r.id), [1])
  assert.deepEqual(filterVisitReportsByKeyword([row], '海运重工').map((r) => r.id), [1])
  assert.deepEqual(filterVisitReportsByKeyword([row], '轧辊磨床'), [])
  assert.deepEqual(filterVisitReportsByKeyword([row], '现场'), [])
})

test('a parenthetical short name written into the customer name matches', () => {
  const row = report({
    customer: { id: 40, name: '太原钢铁集团有限公司 (TISCO)' },
  })
  assert.deepEqual(filterVisitReportsByKeyword([row], 'tisco').map((r) => r.id), [1])
  assert.deepEqual(filterVisitReportsByKeyword([row], '太原钢铁').map((r) => r.id), [1])
  assert.deepEqual(filterVisitReportsByKeyword([row], 'application'), [])
})

test('AND-matches every token against the customer name', () => {
  const row = appReport()
  assert.deepEqual(filterVisitReportsByKeyword([row], 'APP Jingui').map((r) => r.id), [2])
  assert.deepEqual(filterVisitReportsByKeyword([row], 'jingui pulp').map((r) => r.id), [2])
  assert.deepEqual(filterVisitReportsByKeyword([row], 'APP TISCO'), [])
  assert.deepEqual(filterVisitReportsByKeyword([row], 'Jingui turbine'), [])
})

test('keeps matching reports in input order and ignores a blank customer name', () => {
  const cosco = report({ id: 1 })
  const anhui = report({
    id: 2,
    title: 'Relocation of the Herkules grinder',
    customer: { id: 11, name: 'Anhui Jinyu Material Co. Ltd.' },
    summary: 'Site survey mentioned COSCO.',
  })
  const unnamed = report({
    id: 8,
    title: 'COSCO follow-up with no linked customer',
    summary: 'COSCO',
    customer: { id: 12, name: '   ' },
    content: { originalBody: 'COSCO Shipping was discussed. Application approved.' },
  })
  assert.deepEqual(filterVisitReportsByKeyword([anhui, cosco, unnamed], 'cosco').map((r) => r.id), [1])
  assert.deepEqual(filterVisitReportsByKeyword([unnamed], 'application'), [])
  assert.equal(visitReportSearchHaystack(unnamed), '')
  assert.equal(visitReportSearchHaystack(null), '')
  assert.equal(visitReportSearchHaystack({ customer: null }), '')
})

test('extra whitespace in the stored customer name still matches the group heading', () => {
  const row = appReport({
    customer: { id: 20, name: '  APP   Jingui Pulp & Paper Co., Ltd.  ' },
  })
  assert.equal(visitReportSearchHaystack(row), 'app jingui pulp & paper co., ltd.')
  assert.deepEqual(filterVisitReportsByKeyword([row], 'APP Jingui').map((r) => r.id), [2])
  const groups = groupVisitReportsByCustomer(filterVisitReportsByKeyword([row], 'app'), 'zh-CN')
  assert.deepEqual(groups.map((group) => group.name), ['APP Jingui Pulp & Paper Co., Ltd.'])
  assert.equal(groups[0].reports.length, 1)
})

test('the search placeholder names the customer, in English and Chinese', () => {
  const i18n = readFileSync(path.join(here, '../i18n/visitReports.js'), 'utf8')
  assert.match(i18n, /searchPlaceholder: 'Search by company or customer name…'/)
  assert.match(i18n, /searchPlaceholder: '搜索公司或客户名称…'/)
  assert.doesNotMatch(i18n, /Search reports/)
  assert.doesNotMatch(i18n, /搜索报告…/)
})

test('cards and the list share one filtered set and one report count', () => {
  const list = readFileSync(path.join(here, '../components/VisitReportList.jsx'), 'utf8')
  assert.equal((list.match(/filterVisitReportsByKeyword/g) || []).length, 2)
  assert.match(list, /countReports\(visibleReports\.length\)/)
  assert.match(list, /view === 'cards' \?/)
  const groupRenders = list.match(/groups\.map/g) || []
  assert.equal(groupRenders.length, 2)
})
