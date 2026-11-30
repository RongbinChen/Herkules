import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadJsxModule } from '../test/loadJsx.js'
import { groupContractFiles } from '../utils/contractGroups.js'

function memoryStorage() {
  const map = new Map()
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null },
    setItem(k, v) { map.set(k, String(v)) },
    removeItem(k) { map.delete(k) },
  }
}

const here = path.dirname(fileURLToPath(import.meta.url))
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

test('two serials and a missing serial render as three groups, and the blank one says Pending / 待定', async () => {
  const { default: ContractGroupList } = await loadJsxModule(path.join(here, 'ContractGroupList.jsx'))
  const items = [
    file({ id: 1, machineSerial: '5.1022', filename: 'commercial-51022.pdf' }),
    file({ id: 2, machineSerial: '5.2044', filename: 'commercial-52044.pdf', createdAt: '2026-09-01T00:00:00.000Z' }),
    file({ id: 3, machineSerial: null, filename: 'not-yet-numbered.pdf', createdAt: '2026-08-01T00:00:00.000Z' }),
    file({ id: 4, machineSerial: '   ', filename: 'also-blank.pdf', createdAt: '2026-07-01T00:00:00.000Z' }),
  ]
  const groups = groupContractFiles(items)
  const html = renderToStaticMarkup(createElement(ContractGroupList, {
    groups,
    collapsed: new Set(),
    onToggle: () => {},
    onAddFile: () => {},
    onOpenCustomer: () => {},
    renderRow: (f) => createElement('li', { key: f.id }, f.filename),
  }))

  assert.equal(groups.length, 3)
  assert.match(html, new RegExp(CUSTOMER))
  assert.match(html, /5\.1022/)
  assert.match(html, /5\.2044/)
  assert.match(html, /Pending \/ 待定/)
  assert.match(html, /title="待定"/)
  assert.match(html, /commercial-51022\.pdf/)
  assert.match(html, /commercial-52044\.pdf/)
  assert.match(html, /not-yet-numbered\.pdf/)
  assert.match(html, /also-blank\.pdf/)
  assert.match(html, /Add file for [^"]*5\.1022/)
  assert.match(html, /data-serial="5\.1022"/)
  assert.match(html, /data-serial=""/)
  assert.doesNotMatch(html, /No serial/)
  assert.doesNotMatch(html, /无序列号/)
  assert.equal((html.match(/<li>/g) || []).length, 4)
})

test('a collapsed pending group keeps its 待定 header and does not drop the group', async () => {
  const { default: ContractGroupList } = await loadJsxModule(path.join(here, 'ContractGroupList.jsx'))
  const groups = groupContractFiles([
    file({ id: 9, machineSerial: null, filename: 'hidden-row.pdf' }),
  ])
  const html = renderToStaticMarkup(createElement(ContractGroupList, {
    groups,
    collapsed: new Set([groups[0].key]),
    onToggle: () => {},
    onAddFile: () => {},
    onOpenCustomer: () => {},
    renderRow: (f) => createElement('li', { key: f.id }, f.filename),
  }))

  assert.match(html, /Pending \/ 待定/)
  assert.match(html, new RegExp(CUSTOMER))
  assert.doesNotMatch(html, /hidden-row\.pdf/)
  assert.match(html, /aria-expanded="false"/)
})

test('add file from a known serial prefills that serial and leaves the field editable', async () => {
  globalThis.localStorage = memoryStorage()
  const { default: ContractUploadModal } = await loadJsxModule(path.join(here, 'ContractUploadModal.jsx'))
  const html = renderToStaticMarkup(createElement(ContractUploadModal, {
    token: 't',
    team: 'WRC',
    initialCustomer: { id: 10, name: CUSTOMER },
    initialSerial: '5.1022',
    onClose: () => {},
    onUploaded: () => {},
  }))

  const serialAt = html.indexOf('Machine serial')
  const typeAt = html.indexOf('Document type')
  assert.ok(serialAt > -1 && typeAt > serialAt)
  const serialField = html.slice(serialAt, typeAt)
  assert.match(serialField, /value="5\.1022"/)
  assert.match(serialField, /placeholder="5\.1022"/)
  assert.match(serialField, /title="机床序列号"/)
  assert.doesNotMatch(serialField, /required/)
  assert.match(html, /Leave blank to show Pending \/ 待定/)
  assert.doesNotMatch(html, /No serial|无序列号/)
})

test('add file from a pending group starts with an empty serial', async () => {
  globalThis.localStorage = memoryStorage()
  const { default: ContractUploadModal } = await loadJsxModule(path.join(here, 'ContractUploadModal.jsx'))
  const html = renderToStaticMarkup(createElement(ContractUploadModal, {
    token: 't',
    team: 'WRC',
    initialCustomer: { id: 10, name: CUSTOMER },
    initialSerial: '',
    onClose: () => {},
    onUploaded: () => {},
  }))
  const serialAt = html.indexOf('Machine serial')
  const typeAt = html.indexOf('Document type')
  const serialField = html.slice(serialAt, typeAt)
  assert.match(serialField, /value=""/)
  assert.doesNotMatch(serialField, /value="5\.1022"|value="待定"|value="Pending"/)
})
