import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  EMPTY_SERIAL_LABEL,
  PENDING_SERIAL_ZH,
  contractGroupTitle,
  fileSerialText,
  groupContractFiles,
  machineSerialKey,
} from './contractGroups.js'

const CUSTOMER = 'Zhejiang Fuchunjiang Hydropower Equipment Co., Ltd.'

const file = (overrides) => ({
  id: 1,
  docType: 'COMMERCIAL',
  filename: 'contract.pdf',
  machineSerial: null,
  createdAt: '2026-10-21T00:00:00.000Z',
  customer: { id: 10, name: CUSTOMER },
  ...overrides,
})

test('same customer with two serials is two groups, and every file stays visible', () => {
  const commercial = file({ id: 1, machineSerial: '5.1022', docType: 'COMMERCIAL', filename: 'commercial.pdf', createdAt: '2026-10-21T00:00:00.000Z' })
  const technical = file({ id: 2, machineSerial: '5.1022', docType: 'TECHNICAL', filename: 'technical.pdf', createdAt: '2026-09-18T00:00:00.000Z' })
  const otherMachine = file({ id: 3, machineSerial: '5.2044', docType: 'COMMERCIAL', filename: 'other.pdf', createdAt: '2026-08-01T00:00:00.000Z' })

  const groups = groupContractFiles([commercial, technical, otherMachine])

  assert.equal(groups.length, 2)
  assert.equal(groups[0].serial, '5.1022')
  assert.equal(contractGroupTitle(groups[0]), `${CUSTOMER} · 5.1022`)
  assert.deepEqual(groups[0].files.map((f) => f.id), [1, 2])
  assert.equal(groups[1].serial, '5.2044')
  assert.equal(contractGroupTitle(groups[1]), `${CUSTOMER} · 5.2044`)
  assert.deepEqual(groups[1].files.map((f) => f.id), [3])
  assert.equal(groups.reduce((n, g) => n + g.files.length, 0), 3)

  const padded = file({ id: 5, machineSerial: '  5.1022  ', filename: 'padded.pdf' })
  const joined = groupContractFiles([commercial, padded])
  assert.equal(joined.length, 1)
  assert.equal(joined[0].serial, '5.1022')
  assert.deepEqual(joined[0].files.map((f) => f.id).sort((a, b) => a - b), [1, 5])
})

test('a file with no serial stays visible under Pending / 待定 and is not given a number', () => {
  const numbered = file({ id: 1, machineSerial: '5.1022', createdAt: '2026-10-21T00:00:00.000Z' })
  const missing = file({ id: 2, machineSerial: null, filename: 'missing.pdf', createdAt: '2026-09-01T00:00:00.000Z' })
  const blank = file({ id: 3, machineSerial: '   ', filename: 'blank.pdf', createdAt: '2026-08-01T00:00:00.000Z' })
  const unset = file({ id: 4, filename: 'unset.pdf', createdAt: '2026-07-01T00:00:00.000Z' })
  delete unset.machineSerial

  const groups = groupContractFiles([numbered, missing, blank, unset])
  const pending = groups.find((g) => g.serial == null)

  assert.ok(pending)
  assert.equal(pending.serialLabel, EMPTY_SERIAL_LABEL)
  assert.equal(EMPTY_SERIAL_LABEL, 'Pending / 待定')
  assert.equal(PENDING_SERIAL_ZH, '待定')
  assert.equal(contractGroupTitle(pending), `${CUSTOMER} · Pending / 待定`)
  assert.deepEqual(pending.files.map((f) => f.id).sort((a, b) => a - b), [2, 3, 4])
  assert.equal(groups.reduce((n, g) => n + g.files.length, 0), 4)
  for (const f of pending.files) assert.equal(machineSerialKey(f.machineSerial), null)
  assert.doesNotMatch(contractGroupTitle(pending), /No serial|无序列号/)
})

test('a customer whose files all lack a serial still shows 待定', () => {
  const a = file({ id: 1, machineSerial: null, filename: 'a.pdf' })
  const b = file({ id: 2, machineSerial: '', filename: 'b.pdf' })
  const groups = groupContractFiles([a, b])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].serial, null)
  assert.equal(groups[0].serialLabel, 'Pending / 待定')
  assert.equal(contractGroupTitle(groups[0]), `${CUSTOMER} · Pending / 待定`)
  assert.deepEqual(groups[0].files.map((f) => f.id), [1, 2])
  assert.equal(fileSerialText(null), 'Pending / 待定')
  assert.equal(fileSerialText('待定'), 'Pending / 待定')
  assert.equal(fileSerialText('Pending'), 'Pending / 待定')
})

test('adding a serial later moves the file into that machine, and clearing it moves it back', () => {
  const first = file({ id: 1, machineSerial: '5.1022', filename: 'first.pdf' })
  const second = file({ id: 2, machineSerial: null, filename: 'second.pdf', createdAt: '2026-09-01T00:00:00.000Z' })

  const before = groupContractFiles([first, second])
  assert.equal(before.length, 2)
  assert.equal(before.find((g) => g.files.some((f) => f.id === 2)).serial, null)

  second.machineSerial = '5.2044'
  const added = groupContractFiles([first, second])
  assert.deepEqual(added.map((g) => g.serial), ['5.1022', '5.2044'])
  assert.deepEqual(added.find((g) => g.serial === '5.2044').files.map((f) => f.id), [2])

  second.machineSerial = '5.1022'
  const joined = groupContractFiles([first, second])
  assert.equal(joined.length, 1)
  assert.deepEqual(joined[0].files.map((f) => f.id).sort((a, b) => a - b), [1, 2])

  second.machineSerial = '   '
  const cleared = groupContractFiles([first, second])
  assert.equal(cleared.length, 2)
  const pending = cleared.find((g) => g.serial == null)
  assert.equal(contractGroupTitle(pending), `${CUSTOMER} · Pending / 待定`)
  assert.deepEqual(pending.files.map((f) => f.id), [2])
})

test('the same serial under two customers stays two groups', () => {
  const groups = groupContractFiles([
    file({ id: 1, machineSerial: '5.1022', customer: { id: 10, name: 'Alpha' }, createdAt: '2026-10-02T00:00:00.000Z' }),
    file({ id: 2, machineSerial: '5.1022', customer: { id: 11, name: 'Beta' }, createdAt: '2026-10-01T00:00:00.000Z' }),
  ])
  assert.deepEqual(groups.map((g) => [g.customerId, g.serial]), [[10, '5.1022'], [11, '5.1022']])
})

test('a customer’s machines stay together, newest customer first, Other sinks inside the group', () => {
  const groups = groupContractFiles([
    file({ id: 1, machineSerial: '5.1022', docType: 'OTHER', createdAt: '2026-01-01T00:00:00.000Z' }),
    file({ id: 2, machineSerial: '5.1022', docType: 'COMMERCIAL', createdAt: '2026-06-01T00:00:00.000Z' }),
    file({ id: 3, machineSerial: '5.2044', docType: 'TECHNICAL', createdAt: '2026-10-21T00:00:00.000Z' }),
    file({
      id: 4,
      machineSerial: '9.0001',
      customer: { id: 11, name: 'Older Customer' },
      createdAt: '2026-09-01T00:00:00.000Z',
    }),
  ])
  assert.deepEqual(groups.map((g) => g.serial), ['5.2044', '5.1022', '9.0001'])
  assert.deepEqual(groups[1].files.map((f) => f.id), [2, 1])
})

test('upload sends the typed serial, edit can set or clear it, and search includes serial', () => {
  const modal = readFileSync(new URL('../components/ContractUploadModal.jsx', import.meta.url), 'utf8')
  assert.match(modal, /fd\.append\('machineSerial', serial\.trim\(\)\)/)
  assert.match(modal, /Machine serial/)
  assert.match(modal, /placeholder="5\.1022"/)
  assert.match(modal, /initialSerial/)
  assert.match(modal, /Pending \/ 待定/)
  assert.doesNotMatch(modal, /No serial|无序列号/)
  assert.doesNotMatch(modal, /machineSerial',\s*'Pending'|machineSerial',\s*'待定'/)

  const page = readFileSync(new URL('../components/ContractsPage.jsx', import.meta.url), 'utf8')
  assert.match(page, /machineSerial: \(editing\.machineSerial \|\| ''\)\.trim\(\) \|\| null/)
  assert.match(page, /setUploadSerial\(g\.serial \|\| ''\)/)
  assert.match(page, /groupContractFiles/)
  assert.match(page, /Search file name, note, serial or customer/)
  assert.match(page, /initialSerial=\{uploadSerial\}/)
  assert.doesNotMatch(page, /No serial|无序列号/)

  const card = readFileSync(new URL('../components/CustomerContracts.jsx', import.meta.url), 'utf8')
  assert.match(card, /fd\.append\('machineSerial', serial\.trim\(\)\)/)
  assert.match(card, /EMPTY_SERIAL_LABEL/)
  assert.doesNotMatch(card, /No serial|无序列号/)
})
