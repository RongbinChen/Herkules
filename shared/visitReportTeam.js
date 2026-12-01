// Which company tab a visit report belongs on (WRC or HRC).
//
// Read from stored content. Nothing here writes originalBody, authorId,
// reminders, or canEdit.
//
// The Word letterhead logo is often only a header drawing. Import keeps
// paragraph text (`w:t`) and does not transcribe a drawing, and a header
// piece has to be long before it is appended. The logo alt
// (Herkules_Logo_…, WALDRICHSIEGEN) is therefore absent from originalBody
// on those files. A logo line or image alt is used when it actually was
// stored above the letterhead table, or in text recovered from the header.
// Otherwise the our-side participants column is the signal: its label
// (Herkules, Waldrich Siegen, WRC, …) or, when the label names no company,
// the HRC/WRC users listed there. Customer columns are not our side.
// A mention of both companies in the visit notes is not a letterhead.
//
// No letterhead and no our-side team → the saving account's team, and only
// WRC or HRC. OTHER stays off both tabs.
//
// Person chip: a written From who is a WRC or HRC user, when that user's
// team is the tab. A written From who is not a user (Ralf Klews) is not
// filed under the saver and not under a participant; the report stays on
// the team All chip. A report with no written From keeps today's chip,
// the saving account.

import { letterheadAuthorName, parseOriginalBody } from './originalBodyBlocks.js'

const TEAM = new Set(['WRC', 'HRC'])

function writtenAuthorName(content) {
  const fromMeta = String(content?.meta?.author || '').trim()
  if (fromMeta) return fromMeta
  const body = typeof content?.originalBody === 'string' ? content.originalBody : ''
  return letterheadAuthorName(body) || ''
}

// Unique case-insensitive contains-match. Same rule as visit-report author
// credit: a short name or two hits is no match.
function matchUserByName(name, users) {
  const target = String(name || '').trim().toLowerCase()
  if (target.length < 3) return null
  const hits = (users || []).filter((user) => {
    const un = String(user?.name || '').trim().toLowerCase()
    return un && (un.includes(target) || target.includes(un))
  })
  return hits.length === 1 ? hits[0] : null
}

// "G. Lewis" → one user whose first name starts with G and whose last name
// is Lewis. Used for our-side participants written as an initial. The From
// line stays on the contains-match above.
function matchInitialName(name, users) {
  const match = String(name || '').trim().match(/^([A-Za-z])\.\s*(\p{L}[\p{L}'.-]*)$/u)
  if (!match) return null
  const initial = match[1].toLowerCase()
  const last = match[2].toLowerCase()
  const hits = (users || []).filter((user) => {
    const parts = String(user?.name || '').trim().split(/\s+/).filter(Boolean)
    if (parts.length < 2) return false
    const first = parts[0].replace(/\./g, '')
    const surname = parts[parts.length - 1].toLowerCase()
    return surname === last && first[0] && first[0].toLowerCase() === initial
  })
  return hits.length === 1 ? hits[0] : null
}

function matchParticipant(name, users) {
  return matchUserByName(name, users) || matchInitialName(name, users)
}

function personName(entry) {
  return String(entry || '').replace(/\s*\([^)]*\)\s*$/, '').trim()
}

// HERKULES / HRC versus WALDRICH / WRC / Waldrich Siegen.
// Both brands in one string is not a team. Waldrich Coburg is not WRC.
export function brandTeam(text) {
  const raw = String(text || '')
  const spaced = raw.toLowerCase().replace(/[_\-./]+/g, ' ').replace(/\s+/g, ' ')
  const compact = spaced.replace(/\s+/g, '')
  const hrc = /\bherkules\b/.test(spaced) || /赫克力斯/.test(raw) || /\bhrc\b/.test(spaced)
  const bareWaldrich = /\bwaldrich\b/.test(spaced) && !/\bwaldrich\s+coburg\b/.test(spaced)
  const wrc = /\bwaldrich\s+siegen\b/.test(spaced)
    || compact.includes('waldrichsiegen')
    || bareWaldrich
    || /\bwrc\b/.test(spaced)
  if (hrc && wrc) return null
  if (hrc) return 'HRC'
  if (wrc) return 'WRC'
  return null
}

function looksLikeLogoLine(line) {
  const text = String(line || '').replace(/[*_`#>]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text || text.length > 120) return false
  if (!brandTeam(text)) return false
  const stripped = text
    .replace(/waldrich[\s._-]*siegen/ig, ' ')
    .replace(/赫克力斯/g, ' ')
    .replace(/\bherkules\b/ig, ' ')
    .replace(/\bwaldrich\b/ig, ' ')
    .replace(/\bsiegen\b/ig, ' ')
    .replace(/\bwrc\b/ig, ' ')
    .replace(/\bhrc\b/ig, ' ')
    .replace(/[^0-9A-Za-z\u4e00-\u9fff]+/g, ' ')
    .trim()
  const leftover = stripped.split(/\s+/).filter((word) => word && !/^\d+$/.test(word))
  return leftover.length <= 3
}

function isTableLine(line) {
  return /^\s*\+[-+]+\+\s*$/.test(line) || /^\s*\|/.test(line)
}

// Logo lines and image alts above the letterhead table. With no table, only
// the opening lines, so a later sentence that names a supplier is not a logo.
function openingLogoText(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n')
  const tableAt = lines.findIndex((line) => isTableLine(line))
  const head = tableAt === -1 ? lines.slice(0, 12) : lines.slice(0, tableAt)
  const parts = []
  for (const line of head) {
    const re = /!\[([^\]]*)\]\([^)]*\)/g
    let match = re.exec(line)
    while (match) {
      if (match[1].trim()) parts.push(match[1])
      match = re.exec(line)
    }
    const withoutImages = line.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    if (looksLikeLogoLine(withoutImages)) parts.push(withoutImages)
  }
  return parts.join('\n')
}

const HEADER_RECOVERY = /^(?:Text recovered from the header|从页眉(?:中)?恢复的(?:文字|文本))\s*$/i
const ANY_RECOVERY = /^(?:Text recovered from |从(?:页眉|页脚|文档正文|正文|文本框))/i

function recoveredHeaderText(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n')
  const chunks = []
  let on = false
  for (const line of lines) {
    const plain = line.replace(/^#{1,6}\s+/, '').trim()
    if (HEADER_RECOVERY.test(plain)) {
      on = true
      continue
    }
    if (on && ANY_RECOVERY.test(plain)) break
    if (on) chunks.push(line)
  }
  return chunks.join('\n')
}

function letterheadTeam(markdown) {
  const fromOpening = brandTeam(openingLogoText(markdown))
  const fromHeader = brandTeam(recoveredHeaderText(markdown))
  if (fromOpening && fromHeader && fromOpening !== fromHeader) return null
  return fromOpening || fromHeader || null
}

function isCustomerGroup(label) {
  if (brandTeam(label)) return false
  return /customer|客户|买方/i.test(String(label || ''))
}

function teamFromPeople(people, users) {
  const teams = new Set()
  for (const person of people || []) {
    const name = personName(person)
    if (!name) continue
    const user = matchParticipant(name, users)
    if (user && TEAM.has(user.team)) teams.add(user.team)
  }
  if (teams.size === 1) return [...teams][0]
  return null
}

function participantsTeam(markdown, users) {
  const teams = []
  for (const block of parseOriginalBody(markdown)) {
    if (block?.type !== 'attendees') continue
    for (const group of block.groups || []) {
      if (isCustomerGroup(group.label)) continue
      const fromLabel = brandTeam(group.label)
      if (fromLabel) {
        teams.push(fromLabel)
        continue
      }
      const fromNames = teamFromPeople(group.people, users)
      if (fromNames) teams.push(fromNames)
    }
  }
  const unique = [...new Set(teams)]
  return unique.length === 1 ? unique[0] : null
}

function authorIdOf(report) {
  if (Number.isInteger(report?.authorId)) return report.authorId
  if (Number.isInteger(report?.author?.id)) return report.author.id
  return null
}

function accountTeam(user) {
  return TEAM.has(user?.team) ? user.team : null
}

// team is 'WRC', 'HRC', or null (not on either company tab).
// personId is the person chip, or null for the team All chip only.
// source is 'letterhead', 'participants', or 'author'.
export function classifyVisitReport(report, users) {
  const markdown = typeof report?.content?.originalBody === 'string' ? report.content.originalBody : ''
  const letterhead = letterheadTeam(markdown)
  const participants = letterhead ? null : participantsTeam(markdown, users)
  const documentTeam = letterhead || participants || null
  const authorId = authorIdOf(report)
  const saver = (users || []).find((user) => user.id === authorId) || null
  const team = documentTeam || accountTeam(saver)
  const written = writtenAuthorName(report?.content)
  let personId = null
  if (!written) {
    personId = authorId
  } else {
    const matched = matchUserByName(written, users)
    if (matched && accountTeam(matched) && accountTeam(matched) === team) personId = matched.id
    else if (!documentTeam) personId = authorId
  }
  let source = 'author'
  if (letterhead) source = 'letterhead'
  else if (documentTeam) source = 'participants'
  return { team, personId, source }
}

// List/API read. A new object; content and authorId are the stored ones.
export function withCompanyTeam(report, users) {
  if (!report || typeof report !== 'object') return report
  const classified = classifyVisitReport(report, users)
  return {
    ...report,
    reportTeam: classified.team,
    reportPersonId: classified.personId,
  }
}
