// Contracts list grouping. One customer can have several machines in execution,
// so a group is customer + machine serial, not the customer alone. Files with
// no serial stay in their own group under that customer — they are never
// dropped and never given a serial that nobody typed.
//
// Contracts has no language toggle. Document categories render an English
// label and keep the Chinese beside it (constants/contract.js). A missing
// serial has to be readable in both, so the empty group says both words:
// Pending, and 待定. It does not say "No serial" and it does not say 无序列号.
// The label is display-only. It is never written back as machineSerial.

export const PENDING_SERIAL_LABEL = 'Pending'
export const PENDING_SERIAL_ZH = '待定'
export const EMPTY_SERIAL_LABEL = `${PENDING_SERIAL_LABEL} / ${PENDING_SERIAL_ZH}`

const PENDING_LABELS = new Set([
  'pending',
  'tbd',
  '待定',
  'pending / 待定',
  'pending/待定',
])

export function machineSerialKey(value) {
  if (value == null) return null
  const s = String(value).trim().replace(/\s+/g, ' ')
  if (!s || PENDING_LABELS.has(s.toLowerCase())) return null
  return s
}

// What a row or a header shows for this file's serial. A blank stays visible
// as the pending label; it is not replaced with a guessed number.
export function fileSerialText(value) {
  return machineSerialKey(value) || EMPTY_SERIAL_LABEL
}

export function groupContractFiles(items) {
  const byKey = new Map()
  for (const f of items || []) {
    const customerId = f?.customer?.id ?? 0
    const name = (f?.customer?.name || '').trim() || 'Unknown customer'
    const serial = machineSerialKey(f?.machineSerial)
    const key = `${customerId}\0${serial ?? ''}`
    let g = byKey.get(key)
    if (!g) {
      g = { key, customerId, name, serial, files: [], newest: 0 }
      byKey.set(key, g)
    } else if (g.name === 'Unknown customer' && name !== 'Unknown customer') {
      g.name = name
    }
    g.files.push(f)
    const t = new Date(f?.createdAt).getTime()
    if (Number.isFinite(t)) g.newest = Math.max(g.newest, t)
  }

  for (const g of byKey.values()) {
    // Always name a missing serial. A customer whose files are all unnumbered
    // still shows 待定, so the gap is visible and can be filled in later.
    g.serialLabel = g.serial || EMPTY_SERIAL_LABEL
    // "Other" sinks inside the group. Sort is stable, so the rest keep the
    // order they arrived in — the list API sends newest first.
    g.files.sort((a, b) => (a.docType === 'OTHER' ? 1 : 0) - (b.docType === 'OTHER' ? 1 : 0))
  }

  const customerNewest = new Map()
  for (const g of byKey.values()) {
    customerNewest.set(g.customerId, Math.max(customerNewest.get(g.customerId) || 0, g.newest))
  }

  return [...byKey.values()].sort((a, b) => {
    const customerCmp = (customerNewest.get(b.customerId) || 0) - (customerNewest.get(a.customerId) || 0)
    if (customerCmp !== 0) return customerCmp
    const nameCmp = a.name.localeCompare(b.name)
    if (nameCmp !== 0) return nameCmp
    if (b.newest !== a.newest) return b.newest - a.newest
    // Same moment: a numbered machine reads before the unnumbered pile.
    if (Boolean(a.serial) !== Boolean(b.serial)) return a.serial ? -1 : 1
    return String(a.serial || '').localeCompare(String(b.serial || ''), undefined, { numeric: true })
  })
}

export function contractGroupTitle(group) {
  if (!group) return ''
  const serialPart = group.serialLabel || (group.serial || EMPTY_SERIAL_LABEL)
  if (group.name && serialPart) return `${group.name} · ${serialPart}`
  return group.name || serialPart || EMPTY_SERIAL_LABEL
}
