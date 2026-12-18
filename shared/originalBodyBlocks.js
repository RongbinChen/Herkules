// Shared Markdown-ish block parser for preserved visit-report bodies.
// Pure JavaScript (no React, no DOM, no Node-only APIs) so the frontend
// renderer and the backend Word export read the retained text identically.
//
// Recognised blocks:
//   - headings            (#..##..)
//   - bullet/number lists
//   - GFM pipe tables     (| col | + | --- |)
//   - pandoc grid tables  (+---+ borders, | cell | rows)
//   - simple dash tables  (rows of dashes with ragged columns)
//   - paragraphs          (soft-wrapped lines joined with a single space)
//
// Grid cells are reconstructed from the dash runs on the border line, not by
// splitting the padded text on "|". Wrapped cell fragments are rejoined with
// the deterministic rules below; no dictionary-based "name repair".
// A Word table whose rows merge different columns (pandoc moves the "+" marks)
// is read from the union of those border marks, so a participants header and
// the names under it stay in one table.

import { isReportTypePlaceholderText, stripEmphasis } from './markdownEmphasis.js'

const blank = (line) => !String(line ?? '').trim()

const ruleLine = (line) => {
  const t = String(line ?? '').trim()
  return /^[-=]{3,}$/.test(t) || /^\+[-=:+]+$/.test(t)
}

export function isRuleLine(line) {
  return ruleLine(line)
}

export function pipeTableStart(lines, index) {
  const row = lines[index] || ''
  const rule = lines[index + 1] || ''
  return row.trim().startsWith('|') && /^\s*\|?\s*:?-{3,}/.test(rule)
}

export function pipeCells(line) {
  return String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
}

// Returns the column widths from a grid border line such as
// "+---------+----------+", or null when the line is not a grid border.
export function gridBorderWidths(line) {
  const t = String(line || '').trim()
  if (t.length < 3 || !t.startsWith('+') || !t.endsWith('+')) return null
  const body = t.slice(1, -1)
  if (!/^[-=]+(\+[-=]+)*$/.test(body)) return null
  const widths = body.split('+').map((part) => part.length)
  if (!widths.length || widths.some((w) => w < 1)) return null
  return widths
}

function sameWidths(a, b) {
  return Array.isArray(a) && Array.isArray(b)
    && a.length === b.length
    && a.every((width, index) => width === b[index])
}

function isGridRowLine(line) {
  const t = String(line || '').trim()
  return t.startsWith('|') && t.endsWith('|') && t.length >= 2
}

// A grid row is "| text |" where each cell is padded to its column width.
// The first character of every cell is format padding, so trim both ends.
function gridRowParts(line, widths) {
  const t = String(line || '').trim()
  if (!isGridRowLine(t)) return null
  let sum = 0
  const parts = []
  for (let col = 0; col < widths.length; col += 1) {
    const start = col + 1 + sum
    const raw = t.slice(start, start + widths[col])
    parts.push({
      text: raw.trim(),
      // "filled" means the source cell ran to the right edge without a
      // trailing space, i.e. the text really filled the padded width.
      filled: raw.length > 0 && !/\s$/.test(raw),
    })
    sum += widths[col]
  }
  return parts
}

// Function words that start a new wrapped word, not a mid-word continuation.
// Compared against the original .docx tables: lowercase mid-word joins are
// reliable for 1-2 letter fragments (M + ornhill), but always joining on
// lowercase jammed "Power generation" into "Powergeneration".
const NEW_WORD = /^(the|and|for|of|to|in|on|at|from|with|by|as|or|an|a)\b/i

function joinParagraphFragments(parts) {
  let out = parts[0].text
  for (let i = 1; i < parts.length; i += 1) {
    const current = parts[i].text
    const previous = parts[i - 1]
    // If the previous fragment is itself a function word, the next word
    // starts after a space ("of visit"), even when it is short.
    const midWord = previous.filled
      || (/^[a-z]/.test(current)
        && previous.text.length <= 2
        && !NEW_WORD.test(current)
        && !NEW_WORD.test(previous.text))
    out += midWord ? current : ` ${current}`
  }
  return out
}

function joinCellFragments(parts) {
  const paragraphs = []
  let current = []
  for (const part of parts) {
    if (!part.text) {
      // A blank cell line inside the same logical row is a hard paragraph break.
      if (current.length) {
        paragraphs.push(joinParagraphFragments(current))
        current = []
      }
      continue
    }
    current.push(part)
  }
  if (current.length) paragraphs.push(joinParagraphFragments(current))
  return paragraphs.join('\n\n')
}

function buildGridRow(group, widths) {
  const columns = widths.map((_, col) => group.map((lineParts) => lineParts[col]))
  return columns.map((parts) => joinCellFragments(parts))
}

function parseGridTable(lines, start, widths) {
  const rows = []
  let i = start + 1
  while (i < lines.length) {
    if (blank(lines[i])) break
    if (!isGridRowLine(lines[i])) break

    const group = []
    while (i < lines.length && isGridRowLine(lines[i])) {
      const parts = gridRowParts(lines[i], widths)
      if (!parts) return null
      group.push(parts)
      i += 1
    }

    // A logical row must be closed by a border line with the same columns.
    if (i >= lines.length) return null
    const closing = gridBorderWidths(lines[i])
    if (!closing || !sameWidths(closing, widths)) return null
    i += 1

    const row = buildGridRow(group, widths)
    // Empty logical rows are real grid structure but must not render as a
    // giant vertical blank space.
    if (row.some((cell) => cell.trim())) rows.push(row)
  }
  if (!rows.length) return null
  return { block: { type: 'table', header: null, rows }, end: i }
}

function pipePositions(line) {
  const positions = []
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '|') positions.push(i)
  }
  return positions
}

// A grid whose border "+" marks move from row to row. Pandoc does this for a
// Word table with merged cells: the participants header can be three columns
// while the names sit in one cell stretched across the table. Column edges
// are every "+" seen on any border, and each row's cells are the spans
// between its own "|" marks. Text of a span is kept on the left edge, which
// is the same shape as an empty padding column in the uniform letterhead.
function parseSpannedGridTable(lines, start) {
  const first = String(lines[start] || '').trim()
  const width = first.length
  if (!gridBorderWidths(first) || width < 3) return null
  const chunk = []
  let end = start
  while (end < lines.length) {
    const line = String(lines[end] || '').trim()
    if (!line || line.length !== width) break
    if (!gridBorderWidths(line) && !isGridRowLine(line)) break
    chunk.push(line)
    end += 1
  }
  if (chunk.length < 3 || !gridBorderWidths(chunk[0]) || !gridBorderWidths(chunk[chunk.length - 1])) {
    return null
  }
  const master = []
  for (const line of chunk) {
    if (!gridBorderWidths(line)) continue
    for (let index = 0; index < line.length; index += 1) {
      if (line[index] === '+' && !master.includes(index)) master.push(index)
    }
  }
  master.sort((a, b) => a - b)
  if (master.length < 3 || master[0] !== 0 || master[master.length - 1] !== width - 1) return null

  const rows = []
  let index = 1
  while (index < chunk.length) {
    if (gridBorderWidths(chunk[index])) {
      index += 1
      continue
    }
    const group = []
    while (index < chunk.length && isGridRowLine(chunk[index])) {
      group.push(chunk[index])
      index += 1
    }
    if (index >= chunk.length || !gridBorderWidths(chunk[index])) return null
    index += 1
    const row = spannedGridRow(group, master)
    if (!row) return null
    if (row.some((cell) => cell.trim())) rows.push(row)
  }
  if (!rows.length) return null
  return { block: { type: 'table', header: null, rows }, end }
}

function spannedGridRow(group, master) {
  const fragments = Array.from({ length: master.length - 1 }, () => [])
  for (const line of group) {
    const pipes = pipePositions(line)
    if (pipes.length < 2 || pipes[0] !== 0 || pipes[pipes.length - 1] !== line.length - 1) return null
    if (pipes.some((pos) => !master.includes(pos))) return null
    for (let pipe = 0; pipe < pipes.length - 1; pipe += 1) {
      const startCol = master.indexOf(pipes[pipe])
      const endCol = master.indexOf(pipes[pipe + 1])
      if (startCol < 0 || endCol <= startCol) return null
      const raw = line.slice(pipes[pipe] + 1, pipes[pipe + 1])
      fragments[startCol].push({
        text: raw.trim(),
        filled: raw.length > 0 && !/\s$/.test(raw),
      })
      for (let col = startCol + 1; col < endCol; col += 1) {
        fragments[col].push({ text: '', filled: false })
      }
    }
  }
  return fragments.map((parts) => joinCellFragments(parts))
}

// A simple-table separator is a line of dashes with two or more runs, e.g.
// "  ------------  ----------  ------". Returns the absolute start of each run.
export function simpleDashColumns(line) {
  const t = String(line ?? '')
  if (!/^\s*-{3,}(?:\s+-{3,})+\s*$/.test(t)) return null
  const starts = [...t.matchAll(/-{3,}/g)].map((match) => match.index)
  if (starts.length < 2) return null
  return { starts }
}

function splitSimpleLine(line, starts) {
  const cells = []
  for (let col = 0; col < starts.length; col += 1) {
    const start = starts[col]
    const end = col + 1 < starts.length ? starts[col + 1] : String(line).length
    cells.push(String(line).slice(start, end).trim())
  }
  return cells
}

function parseSimpleTable(lines, start, columns) {
  const { starts } = columns
  let i = start + 1
  if (i >= lines.length || blank(lines[i])) return null

  const header = splitSimpleLine(lines[i], starts)
  if (header.some((cell) => !cell)) return null
  i += 1

  const rows = []
  while (i < lines.length) {
    if (blank(lines[i])) {
      i += 1
      continue
    }
    if (ruleLine(lines[i]) || simpleDashColumns(lines[i])) {
      i += 1
      break
    }

    const group = []
    while (i < lines.length && !blank(lines[i]) && !ruleLine(lines[i]) && !simpleDashColumns(lines[i])) {
      group.push(lines[i])
      i += 1
    }

    const columnParts = starts.map((_, col) => group.map((line) => ({
      text: splitSimpleLine(line, starts)[col],
      filled: false,
    })))
    const row = columnParts.map((parts) => joinCellFragments(parts))
    if (row.some((cell) => cell.trim())) rows.push(row)
  }

  if (!rows.length) return null
  return { block: { type: 'table', header, rows }, end: i }
}


// A body row that only repeats the table's column labels (often a Word
// template placeholder such as "to do | responsible | date" under a
// formatted "To do: | Responsible | Date" header). Hidden at parse time
// so the page and Word export show the header once; stored originalBody
// is not rewritten.
function normalizeTableLabel(text) {
  return stripEmphasis(String(text ?? ''))
    .replace(/[:：.;。；]/g, ' ')
    .replace(/[-–—_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function isLeftoverHeaderRow(row, labels) {
  if (!Array.isArray(row) || !Array.isArray(labels)) return false
  const width = Math.max(row.length, labels.length)
  if (!width) return false
  let compared = 0
  for (let i = 0; i < width; i += 1) {
    const label = normalizeTableLabel(labels[i])
    const cell = normalizeTableLabel(row[i])
    if (!label && !cell) continue
    if (!label || !cell) return false
    if (label !== cell) return false
    compared += 1
  }
  return compared > 0
}

function withoutLeftoverHeaderRows(block) {
  if (!block || block.type !== 'table' || !Array.isArray(block.rows)) return block
  const header = Array.isArray(block.header) && block.header.length ? block.header : null
  if (header) {
    return { ...block, rows: block.rows.filter((row) => !isLeftoverHeaderRow(row, header)) }
  }
  if (block.rows.length < 2) return block
  const labels = block.rows[0]
  return {
    ...block,
    rows: [block.rows[0], ...block.rows.slice(1).filter((row) => !isLeftoverHeaderRow(row, labels))],
  }
}

// Same leftover pattern outside a multi-column table, e.g. an underlined
// "Mill Status / Plant Status" heading followed by the unformatted
// placeholder "mill status / plant status".
function dropLeftoverLabelBlocks(blocks) {
  const out = []
  for (const block of blocks || []) {
    const prev = out[out.length - 1]
    const prevText = prev && (prev.type === 'heading' || prev.type === 'paragraph') ? prev.text : null
    const currText = block && (block.type === 'heading' || block.type === 'paragraph') ? block.text : null
    const prevLabel = prevText ? normalizeTableLabel(prevText) : ''
    const currLabel = currText ? normalizeTableLabel(currText) : ''
    if (prevLabel && currLabel && prevLabel === currLabel) continue
    out.push(block)
  }
  return out
}

const LIST_START = /^\s*([-*]|\d+[.)])\s+/
const HEADING_START = /^(#{1,4})\s+(.*)$/

// A source line that is only leftover image marks (`[]` or `[] []`).
// Kept as its own paragraph so two marks on one line stay a row, and a
// mark on the next line stays a separate row, even without a blank line.
export function isPlaceholderOnlyLine(line) {
  const t = String(line ?? '').trim()
  if (!t) return false
  return /^(?:\[\](?:\s+\[\])*)+$/.test(t)
}

// Word justification and unwrap often leave irregular extra spaces in prose.
// Tables keep their own cell structure; this only collapses runs of spaces
// or tabs inside already-extracted text.
export function collapseProseSpaces(text) {
  return String(text ?? '').replace(/[ \t]+/g, ' ').trim()
}

function unwrapPlaceholderLine(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*(?:[-*]|\d+[.)])\s+/, '')
    .trim()
}

// Standalone unselected Word dropdown line, including pandoc emphasis,
// a heading or list marker, and a trailing colon or other punctuation.
// "Visit Report", "Trip Report", and "Service Report" do not match.
// A sentence that only contains the phrase does not match.
export function isReportTypePlaceholder(text) {
  const raw = String(text ?? '')
  if (!/report/i.test(raw)) return false
  if (raw.includes('|')) return false
  const line = unwrapPlaceholderLine(raw)
  if (isReportTypePlaceholderText(stripEmphasis(line))) return true
  const rough = line.replace(/[*_]+/g, '').replace(/\{\.[a-z0-9-]+\}/gi, '').replace(/[\[\]]/g, '')
  return isReportTypePlaceholderText(rough)
}

// Drop those standalone lines from imported Markdown. Display also drops
// them while parsing, so reports already stored without a re-import hide
// the line. Other lines, including real report-type headings, stay.
export function stripReportTypePlaceholder(markdown) {
  const text = String(markdown ?? '')
  if (!/please select type of report/i.test(text)) return text
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r\n?|\n/)
  let removed = false
  const kept = []
  for (const line of lines) {
    if (isReportTypePlaceholder(line)) {
      removed = true
      continue
    }
    kept.push(line)
  }
  if (!removed) return text
  return kept.join(newline)
    .replace(/^(?:\r?\n)+/, '')
    .replace(/(?:\r?\n){3,}/g, `${newline}${newline}`)
}

// Leftover Word-template prompt or bare cover title. Hidden on display/export
// and treated as "no title" so Generate can fill a real one. Do not match
// genuine headings such as "Telephone Call Report", "Trip Report", or
// "Service Report". A bare "Visit Report" stays chrome, as before.
export function isChromeParagraph(text) {
  if (isReportTypePlaceholder(text)) return true
  const t = collapseProseSpaces(text)
  if (!t) return false
  if (/^(new\s+)?visit report\.?$/i.test(t)) return true
  if (/^(新)?拜访报告。?$/.test(t)) return true
  return false
}

// A short stand-alone line that can be used as an imported title.
export function isUsableSourceTitle(text) {
  const t = collapseProseSpaces(stripEmphasis(text))
  if (!t || isChromeParagraph(t)) return false
  return isSectionTitle(text)
}


// Rejoin a mid-word wrap in a short form label ("Parti cipants") without
// gluing ordinary label words ("Purpose of visit", "Date of Visit").
const LABEL_KEEP = /^(the|and|for|of|to|in|on|at|from|with|by|as|or|an|a|visit|report|type|purpose|country|date|machine|no|generation|new)$/i

export function rejoinLabelWraps(text) {
  return String(text ?? '').replace(/([A-Za-z]) ([a-z]+)/g, (all, lead, rest) => (
    LABEL_KEEP.test(rest) ? all : `${lead}${rest}`
  ))
}

function listMarker(line) {
  const ordered = String(line ?? '').match(/^\s*(\d+)[.)]\s+(.*)$/)
  if (ordered) return { ordered: true, number: Number(ordered[1]), text: ordered[2] }
  const bullet = String(line ?? '').match(/^\s*[-*]\s+(.*)$/)
  if (bullet) return { ordered: false, number: null, text: bullet[1] }
  return null
}

function isBlockOpener(lines, index) {
  const line = lines[index]
  return pipeTableStart(lines, index)
    || !!gridBorderWidths(line)
    || !!simpleDashColumns(line)
    || ruleLine(line)
    || HEADING_START.test(line)
    || isPlaceholderOnlyLine(line)
}

// Indented soft-wraps stay on the current item. An unindented lowercase
// line is also a wrap; an unindented "(" starts a parenthetical aside
// and must not be folded into the previous item.
function isListContinuation(lines, index) {
  const line = lines[index]
  if (blank(line) || listMarker(line) || isBlockOpener(lines, index)) return false
  if (/^\s+/.test(line)) return true
  if (/^[a-z]/.test(line)) return true
  return false
}

function peekSameList(lines, index, ordered) {
  let j = index
  while (j < lines.length && blank(lines[j])) j += 1
  const mark = j < lines.length ? listMarker(lines[j]) : null
  if (mark && mark.ordered === ordered) return j
  return -1
}

function parseList(lines, start) {
  const first = listMarker(lines[start])
  if (!first) return null
  const items = []
  let i = start
  while (i < lines.length) {
    if (blank(lines[i])) {
      const next = peekSameList(lines, i, first.ordered)
      if (next < 0) break
      i = next
      continue
    }
    const mark = listMarker(lines[i])
    if (!mark || mark.ordered !== first.ordered) break
    const parts = [mark.text]
    i += 1
    while (i < lines.length && isListContinuation(lines, i)) {
      parts.push(String(lines[i]).trim())
      i += 1
    }
    items.push({ text: collapseProseSpaces(parts.join(' ')), number: mark.number })
  }
  if (!items.length) return null
  const startNo = first.ordered ? (items[0].number || 1) : undefined
  return {
    block: {
      type: 'list',
      ordered: first.ordered,
      ...(first.ordered ? { start: startNo } : {}),
      items: items.map((item) => item.text),
    },
    end: i,
  }
}

function isParentheticalAside(text) {
  const t = collapseProseSpaces(text)
  return t.length >= 3 && /^\(.*\)$/.test(t)
}

// Short, punctuation-free stand-alone lines are section titles in these
// visit notes, not body sentences.
function isSectionTitle(text) {
  // Classify on the visible wording so **[Project briefing:]{.underline}**
  // still counts as a section title after the markers are ignored.
  const raw = collapseProseSpaces(text)
  const t = collapseProseSpaces(stripEmphasis(text))
  if (t.length < 8 || t.length > 140) return false
  if (isChromeParagraph(t) || isParentheticalAside(t) || isPlaceholderOnlyLine(t)) return false
  const core = t.replace(/[:：]\s*$/, '')
  if (/[.!?;。！？；]$/.test(t) || /[.!?:;。！？；]/.test(core)) return false
  // A trailing colon is only a section label when the source was marked
  // (bold/underline). Plain sentences such as "They ordered ... as follows:"
  // stay body paragraphs.
  if (/[:：]$/.test(t) && raw === t) return false
  if (/\|/.test(t)) return false
  // "Name / Name" signatures and paired labels are not section titles.
  if (/\s\/\s/.test(t)) return false
  return true
}

function flattenFieldValue(text) {
  return collapseProseSpaces(String(text ?? '').replace(/\n+/g, ' ')).replace(/[;,]\s*$/, '')
}

function normalizeLabel(text) {
  return rejoinLabelWraps(collapseProseSpaces(text)).replace(/[:：]\s*$/, '').trim()
}

const FIELD_DEFS = [
  [/^to$/i, 'recipients', 'To'],
  [/^from$/i, 'from', 'From'],
  // Bare "Fax" is the usual "From" slot on some templates; "Telefax"/"Telex"
  // is the number on the address row. Keep them as separate fields.
  [/^fax$/i, 'fax', 'Fax'],
  [/^cc$/i, 'cc', 'CC'],
  [/^date$/i, 'letterDate', 'Date'],
  [/^company$/i, 'company', 'Company'],
  [/^address$/i, 'address', 'Address'],
  [/^phone$/i, 'phone', 'Phone'],
  [/^(telefax|telex)$/i, 'telefax', 'Telefax'],
  [/^(place\s*\/\s*country|place|country)$/i, 'location', 'Location'],
  [/^e-?mail$/i, 'email', 'E-Mail'],
  [/^industry$/i, 'industry', 'Industry'],
  [/^(date of visit|visit date|拜访日期)$/i, 'dateOfVisit', 'Date of Visit'],
  [/^quotation no\.?$/i, 'quotationNo', 'Quotation No.'],
  [/^machine\s*\/\s*type$/i, 'machineType', 'Machine / Type'],
  [/^reason\s*\/\s*purpose of visit$/i, 'reason', 'Reason / Purpose of Visit'],
]

function titleCaseLabel(text) {
  return String(text || '').replace(/[A-Za-z]+/g, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
}

function matchField(label) {
  const t = normalizeLabel(label)
  if (!t) return null
  for (const [pattern, key, title] of FIELD_DEFS) {
    if (pattern.test(t)) {
      // Keep Telex / Fax / Telefax as written; other fields use a stable title.
      const display = key === 'telefax' ? titleCaseLabel(t) : title
      return { key, label: display }
    }
  }
  return null
}

function cellParagraphs(cell) {
  return String(cell ?? '')
    .split(/\n+/)
    .map((part) => collapseProseSpaces(part))
    .filter(Boolean)
}

function matchesLoose(cell, pattern) {
  const spaced = normalizeLabel(cell)
  if (!spaced) return false
  if (pattern.test(spaced)) return true
  const compact = spaced.replace(/\s+/g, '')
  return compact !== spaced && pattern.test(compact)
}

// A header cell, not a stack of names that happens to mention the word.
const PARTICIPANT_HEADER = /participants?|参会|与会|出席/i
const FUNCTION_HEADER = /function|title|role|职务|职能|职位|职责/i
// Our-side column titles. "Participants" is included so the existing
// "Participants Herkules" header still matches; the customer column is
// excluded by the customer-word check at the call site. Waldrich Coburg is
// still found as a column (it is not the customer) and is not treated as WRC
// later, because the team check rejects Coburg.
const OUR_SIDE_HEADER = /participants?|参会|与会|出席|\bwaldrich|\bworkshop|\bwasi\b|\bherkules\b|赫克力斯|\bwrc\b|\bhrc\b/i

function isOurSideHeaderCell(cell) {
  if (matchesLoose(cell, OUR_SIDE_HEADER)) return true
  const compact = normalizeLabel(cell).replace(/\s+/g, '').toLowerCase()
  if (!compact) return false
  // "ParticipantsWaldrichSiegen" / "ParticipantsWRC": the words were glued,
  // so a word-boundary test on the spaced label does not see them.
  return compact.includes('waldrichsiegen')
    || compact.includes('herkules')
    || compact.includes('赫克力斯')
    || /^(?:participants?)?(?:wrc|hrc)$/.test(compact)
}

function isSideHeaderCell(cell) {
  return matchesLoose(cell, /customer|客户|买方/i) || isOurSideHeaderCell(cell)
}

function isParticipantsHeaderRow(row) {
  const parts = (row || []).map((cell) => cellParagraphs(cell))
  // Several paragraphs in one cell are people (the template line
  // "participant customer" is only the first of them), not a new header.
  if (parts.some((paragraphs) => paragraphs.length > 1)) return false
  const labels = parts.map((paragraphs) => paragraphs[0] || '')
  if (labels.some((cell) => matchesLoose(cell, PARTICIPANT_HEADER))) return true
  // "Customer | Function | WaldrichSiegen" has no "Participants" word.
  // A single "WRC" cell in the to-do table is not a header: two side labels,
  // or one side plus Function, and every filled cell has to be a short label.
  const filled = labels.filter((cell) => normalizeLabel(cell))
  if (!filled.length || filled.some((cell) => normalizeLabel(cell).length > 48 || /[.!?。；;]/.test(cell))) {
    return false
  }
  const sides = filled.filter((cell) => isSideHeaderCell(cell))
  const functions = filled.filter((cell) => matchesLoose(cell, FUNCTION_HEADER))
  return sides.length >= 2 || (sides.length >= 1 && functions.length >= 1)
}

function isEmptyRow(row) {
  return !(row || []).some((cell) => collapseProseSpaces(cell))
}

function extractFieldsFromRow(row, fields) {
  const cells = Array.isArray(row) ? row : []
  const slots = []
  if (cells.length >= 5) {
    // Two-up letterhead: label | value | (pad) | label | value
    slots.push([cells[0], cells.slice(1, 3).join(' ')])
    slots.push([cells[3], cells[4]])
  } else if (cells.length >= 2) {
    slots.push([cells[0], cells.slice(1).join(' ')])
  } else {
    return 0
  }
  let found = 0
  for (const [rawLabel, rawValue] of slots) {
    const field = matchField(rawLabel)
    if (!field) continue
    const value = flattenFieldValue(rawValue)
    if (!value) continue
    if (!fields.some((item) => item.key === field.key)) {
      fields.push({ key: field.key, label: field.label, value })
    }
    found += 1
  }
  return found
}

const PARTY_PREFIX = /^(?:participants?|参会人员|参会|与会人员|与会|出席人员|出席)\s*/i
const PARTY_PREFIX_COMPACT = /^(?:participants?|参会人员|参会|与会人员|与会|出席人员|出席)/i

function groupLabelFromHeader(cell) {
  const spaced = normalizeLabel(cell)
  const spacedStripped = spaced.replace(PARTY_PREFIX, '').trim()
  if (spacedStripped && spacedStripped !== spaced) return spacedStripped
  const compact = spaced.replace(/\s+/g, '')
  const compactStripped = compact.replace(PARTY_PREFIX_COMPACT, '')
  // "ParticipantsWaldrichSiegen" (no space after the prefix) still yields
  // WaldrichSiegen. "Waldrich Siegen" has no prefix, so the space stays.
  if (compactStripped && compactStripped !== compact) return compactStripped
  return spaced || compact
}

function canonicalPartyLabel(text) {
  return normalizeTableLabel(text)
    .replace(/\s+/g, '')
    .replace(/participants/g, 'participant')
    .replace(/参会人员/g, '参会')
    .replace(/与会人员/g, '与会')
    .replace(/出席人员/g, '出席')
}

// The Word template repeats the column label as the first paragraph
// ("participant customer", "function", "participant Herkules").
function isTemplatePlaceholder(text, headerCell) {
  const para = canonicalPartyLabel(text)
  const header = canonicalPartyLabel(headerCell)
  return Boolean(para && header && para === header)
}

function peopleInCell(cell, headerCell) {
  return cellParagraphs(cell).filter((part) => !isTemplatePlaceholder(part, headerCell))
}

const ROLE_TOKEN = /^(?:engineers?|managers?|mgrs?\.?|chiefs?|leaders?|directors?|coordinators?|supervisors?|specialists?|technicians?|operators?|superintendents?|officers?|presidents?|buyers?|purchasers?|foremen|representatives?|heads?|inspectors?|consultants?|advisors?|advisers?)$/i
const CJK_ROLE_TOKEN = /^(?:[\u4e00-\u9fff]{0,6})?(?:工程师|经理|主任|部长|负责人|总监|主管|采购)$/

function stripEdgePunct(token) {
  return String(token || '').replace(/^[('“"「]+/, '').replace(/[),.;:：。；”"」]+$/g, '')
}

function isHonorificToken(token) {
  return /^(?:mr|mrs|ms|miss|dr|prof|sir)[.．]?$/i.test(token)
}

function isRoleToken(token) {
  const text = stripEdgePunct(token)
  if (!text) return false
  return ROLE_TOKEN.test(text) || CJK_ROLE_TOKEN.test(text)
}

function isNameToken(token) {
  if (!token || isHonorificToken(token) || isRoleToken(token)) return false
  if (/^[\p{L}][.．]$/u.test(token)) return true
  if (/^[\u4e00-\u9fff]{1,4}$/.test(token)) return true
  if (/^\p{Lu}[\p{L}'’.-]*$/u.test(token)) return true
  return false
}

// A single capitalized word is a title ("Project") as often as a name, so a
// person needs an honorific, an initial, a Chinese name, or two name words.
function looksLikePerson(text) {
  const tokens = String(text || '').trim().split(/\s+/).filter(Boolean)
  if (!tokens.length || tokens.length > 5) return false
  if (isHonorificToken(tokens[0])) {
    return tokens.length >= 2 && tokens.slice(1).every((token) => isNameToken(token))
  }
  if (tokens.length === 2 && /^[\p{L}][.．]$/u.test(tokens[0]) && isNameToken(tokens[1])) return true
  if (tokens.some((token) => /^[\u4e00-\u9fff]{1,4}$/.test(token) && !isRoleToken(token))
    && tokens.every((token) => isNameToken(token))) return true
  return tokens.length >= 2 && tokens.every((token) => isNameToken(token))
}

// Word sometimes space-aligns Customer, Function, and our side into one cell.
// Pandoc then collapses those spaces, so the stored line is
// "Mr. Xu Wei Project engineer Boldoo Bao". The title words are the column
// boundary: the name before them stays with the customer, the name after them
// is our side. Nothing is moved when the line has no title to split on.
function splitGluedParticipantLine(line) {
  const tokens = collapseProseSpaces(line).split(' ').filter(Boolean)
  if (tokens.length < 2 || tokens.length > 14) return null
  const roleAt = tokens.findIndex((token) => isRoleToken(token))
  if (roleAt < 0) return null
  let roleStart = roleAt
  while (roleStart > 0) {
    const prev = stripEdgePunct(tokens[roleStart - 1])
    if (isHonorificToken(prev) || /^[\p{L}][.．]$/u.test(tokens[roleStart - 1])) break
    if (/^[\p{Ll}]/u.test(prev) && roleAt - roleStart < 3) {
      roleStart -= 1
      continue
    }
    if (/^\p{Lu}/u.test(prev) && roleAt - (roleStart - 1) <= 4) {
      const before = tokens.slice(0, roleStart - 1)
      const beforeHasName = before.some((token) => isNameToken(stripEdgePunct(token)))
      if (beforeHasName) roleStart -= 1
    }
    break
  }
  let left = tokens.slice(0, roleStart).join(' ')
  let role = tokens.slice(roleStart, roleAt + 1).join(' ')
  const right = tokens.slice(roleAt + 1).join(' ')
  if (left && !looksLikePerson(left)) {
    const extras = left.split(' ')
    const last = extras[extras.length - 1]
    if (/^\p{Lu}/u.test(last) && !isHonorificToken(last)) {
      role = `${last} ${role}`.trim()
      left = extras.slice(0, -1).join(' ')
    }
  }
  if (left && !looksLikePerson(left)) return null
  if (right && !looksLikePerson(right)) return null
  if (!left && !right) return null
  if (!role) return null
  return { left, role, right }
}

function pushPerson(group, name, role) {
  if (!group || !name) return
  group.people.push(role ? `${name} (${role})` : name)
}

function buildAttendees(header, rows) {
  const cells = header || []
  let customerCol = cells.findIndex((cell) => matchesLoose(cell, /customer|客户|买方/i))
  let otherCol = cells.findIndex((cell, index) => (
    index !== customerCol
    && isOurSideHeaderCell(cell)
    && !matchesLoose(cell, /customer|客户|买方/i)
  ))
  const functionCol = cells.findIndex((cell) => matchesLoose(cell, FUNCTION_HEADER))
  const peopleCols = cells
    .map((cell, index) => (isSideHeaderCell(cell) ? index : -1))
    .filter((index) => index >= 0)
  if (customerCol < 0 && peopleCols.length) customerCol = peopleCols[0]
  if (otherCol < 0 && peopleCols.length > 1) otherCol = peopleCols.find((index) => index !== customerCol)
  if (customerCol < 0 && otherCol < 0) return null

  const groups = []
  const ensure = (col) => {
    if (col == null || col < 0) return null
    let group = groups.find((item) => item.col === col)
    if (!group) {
      group = { col, label: groupLabelFromHeader(header[col]) || 'Attendees', people: [] }
      groups.push(group)
    }
    return group
  }
  const customerGroup = ensure(customerCol)
  const otherGroup = otherCol === customerCol ? customerGroup : ensure(otherCol)

  for (const row of rows) {
    const left = customerCol >= 0 ? peopleInCell(row[customerCol], cells[customerCol]) : []
    const right = otherCol >= 0 && otherCol !== customerCol
      ? peopleInCell(row[otherCol], cells[otherCol])
      : []
    const roles = functionCol >= 0 ? peopleInCell(row[functionCol], cells[functionCol]) : []
    // The Function column sits between the two sides and, in these
    // templates, belongs to the adjacent customer/left names only.
    // A missing role stays blank; nothing is invented.
    // When the our-side cell is empty and the customer cell still contains
    // the other columns' text (merged Word cell, collapsed spaces), split
    // that line on the title instead of filing our people as customers.
    const canRecover = otherGroup && otherGroup !== customerGroup && right.length === 0 && left.length > 0
    const parsed = canRecover ? left.map((line) => splitGluedParticipantLine(line)) : null
    const useful = parsed && parsed.some((item, index) => item && (item.right || (item.role && !roles[index])))
    if (useful) {
      parsed.forEach((item, index) => {
        const columnRole = roles[index] || ''
        if (item && (item.right || (item.role && !columnRole))) {
          pushPerson(customerGroup, item.left, columnRole || item.role || '')
          if (item.right) otherGroup.people.push(item.right)
          return
        }
        pushPerson(customerGroup, left[index], columnRole)
      })
      continue
    }
    if (customerGroup) {
      left.forEach((name, index) => {
        const role = roles[index] || ''
        pushPerson(customerGroup, name, role)
      })
    }
    if (otherGroup && otherGroup !== customerGroup) {
      right.forEach((name) => {
        otherGroup.people.push(name)
      })
    }
  }

  const visible = groups
    .map(({ label, people }) => ({
      label,
      people: people.filter((name, index, all) => name && all.indexOf(name) === index),
    }))
    .filter((group) => group.people.length)
  return visible.length ? { type: 'attendees', groups: visible } : null
}

function collectTableRows(block) {
  const rows = []
  if (Array.isArray(block.header) && block.header.some((cell) => String(cell || '').trim())) {
    rows.push(block.header)
  }
  for (const row of block.rows || []) rows.push(row)
  return rows
}

function isLetterheadTable(block) {
  if (!block || block.type !== 'table') return false
  const rows = collectTableRows(block)
  if (rows.length < 2) return false
  let fields = 0
  let participants = false
  for (const row of rows) {
    if (isParticipantsHeaderRow(row)) participants = true
    const tmp = []
    extractFieldsFromRow(row, tmp)
    fields += tmp.length
  }
  return participants || fields >= 3
}

function letterheadBlocks(block) {
  const rows = collectTableRows(block)

  const fields = []
  let header = null
  const peopleRows = []
  let mode = 'fields'
  for (const row of rows) {
    // Blank rows are padding in the letterhead. They must not end the
    // participants section: the names often sit one empty row under the header.
    if (isEmptyRow(row)) continue
    if (isParticipantsHeaderRow(row)) {
      header = row
      mode = 'participants'
      continue
    }
    if (mode === 'participants' && !matchField(row?.[0])) {
      peopleRows.push(row)
      continue
    }
    mode = 'fields'
    extractFieldsFromRow(row, fields)
  }

  const out = []
  if (fields.length) out.push({ type: 'meta', fields })
  const attendees = header ? buildAttendees(header, peopleRows) : null
  if (attendees) out.push(attendees)
  else if (header && peopleRows.some((row) => row.some((cell, index) => peopleInCell(cell, header[index]).length))) {
    // A participants header was present and names were still in the table.
    // Keep the source table instead of publishing meta and dropping the people.
    return out.length ? [...out, block] : [block]
  }
  return out.length ? out : [block]
}

function decorateBlock(block) {
  if (block.type === 'paragraph') {
    const text = collapseProseSpaces(block.text)
    if (!text || isChromeParagraph(text)) return null
    if (isParentheticalAside(text)) return { type: 'paragraph', text, aside: true }
    if (isSectionTitle(text)) return { type: 'heading', level: 3, text, section: true }
    return { ...block, text }
  }
  if (block.type === 'heading') {
    const text = collapseProseSpaces(block.text)
    if (!text || isChromeParagraph(text)) return null
    return { ...block, text }
  }
  if (block.type === 'list') {
    const items = (block.items || []).filter((item) => {
      const text = typeof item === 'string' ? item : item?.text
      return !isReportTypePlaceholder(text)
    }).map((item) => (typeof item === 'string' ? collapseProseSpaces(item) : item))
    if (!items.length) return null
    return { ...block, items }
  }
  return block
}

function structurePreservedBlocks(blocks) {
  const out = []
  for (const block of blocks || []) {
    if (isLetterheadTable(block)) {
      out.push(...letterheadBlocks(block))
      continue
    }
    const next = decorateBlock(block)
    if (next) out.push(next)
  }
  return out
}

export function hasPreservedLetterhead(markdown) {
  return parseOriginalBody(markdown).some((block) => block.type === 'meta' || block.type === 'attendees')
}

// Known letterhead fields, including Date of Visit from a table that did not
// have enough other fields to be classified as a full letterhead.
const RECOVERED_HEADING = /^(?:Text recovered from the (?:header|footer|document body)|Text recovered from text boxes|从(?:页眉|页脚|文档正文|正文)(?:中)?恢复的(?:文字|文本)|从文本框(?:中)?恢复的(?:文字|文本))\s*$/i

// Importer appendices at the end of originalBody. Kept in storage so
// letterhead fields can still be read; hidden from the parsed body used
// for display and export.
export function isRecoveredAppendixHeading(text) {
  const t = collapseProseSpaces(stripEmphasis(String(text || '').replace(/^#{1,6}\s+/, '')))
  return RECOVERED_HEADING.test(t)
}


function nextFilledLine(lines, start) {
  for (let i = start; i < lines.length; i += 1) {
    const text = collapseProseSpaces(lines[i])
    if (text) return text
  }
  return ''
}

// Unambiguous same-line labels (`To: A. Example`), used as a fallback when
// the value is not already in a letterhead table.
function collectColonFields(text, fields) {
  for (const raw of String(text ?? '').split(/\n/)) {
    const line = collapseProseSpaces(raw)
    const labeled = line.match(/^(.+?)\s*[:：]\s*(.+)$/)
    if (!labeled) continue
    const field = matchField(labeled[1])
    const value = flattenFieldValue(labeled[2])
    if (field && value && !fields.some((item) => item.key === field.key)) {
      fields.push({ key: field.key, label: field.label, value })
    }
  }
}

// Recovered header/footer/text-box appendices are often loose paragraphs
// (label, then value) because the Word XML path does not keep the table.
function collectRecoveredFields(text, fields) {
  collectColonFields(text, fields)
  const lines = String(text ?? '').split(/\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = collapseProseSpaces(lines[i])
    if (!line || RECOVERED_HEADING.test(line)) continue
    if (/[:：]/.test(line)) continue
    const field = matchField(line)
    if (!field) continue
    const next = nextFilledLine(lines, i + 1)
    if (!next || RECOVERED_HEADING.test(next) || matchField(next)) continue
    const nextLabel = next.match(/^(.+?)\s*[:：]/)
    if (nextLabel && matchField(nextLabel[1])) continue
    const value = flattenFieldValue(next)
    if (value && !fields.some((item) => item.key === field.key)) {
      fields.push({ key: field.key, label: field.label, value })
    }
  }
}

function recoveredSectionBodies(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const bodies = []
  let current = null
  for (const line of lines) {
    if (RECOVERED_HEADING.test(collapseProseSpaces(line))) {
      if (current) bodies.push(current.join('\n'))
      current = []
      continue
    }
    if (current) current.push(line)
  }
  if (current) bodies.push(current.join('\n'))
  return bodies
}

export function letterheadMetaFields(markdown) {
  const fields = []
  const add = (list) => {
    for (const field of list || []) {
      if (field?.key && !fields.some((item) => item.key === field.key)) fields.push(field)
    }
  }
  for (const block of parseOriginalBody(markdown)) {
    if (block.type === 'meta') {
      add(block.fields)
      continue
    }
    if (block.type !== 'table') continue
    const found = []
    for (const row of collectTableRows(block)) extractFieldsFromRow(row, found)
    add(found)
  }
  collectColonFields(markdown, fields)
  for (const body of recoveredSectionBodies(markdown)) collectRecoveredFields(body, fields)
  return fields
}

// Report Header inputs on the edit form. Other letterhead keys (From, Date,
// Date of Visit, Company, Phone) stay out of this object.
export const HEADER_META_KEYS = ['recipients', 'cc', 'location', 'industry', 'machineType', 'quotationNo']

function fieldValueByKey(fields, key) {
  const field = (fields || []).find((item) => item.key === key)
  return flattenFieldValue(field?.value)
}

// A bare "Fax" slot is only treated as the author when the value looks like a
// person's name. Digit-heavy values stay fax numbers, not authors.
function looksLikePersonName(value) {
  const text = flattenFieldValue(value)
  if (!text) return false
  const letters = (text.match(/\p{L}/gu) || []).length
  const digits = (text.match(/\d/g) || []).length
  if (letters < 2 || digits >= 6 || digits > letters) return false
  return true
}

// Prefer an explicit From field. Fall back to a bare Fax slot only when that
// value looks like a name. Phone, Telefax, CC, and To are never used.
export function letterheadAuthorName(markdown) {
  const fields = letterheadMetaFields(markdown)
  const from = fieldValueByKey(fields, 'from')
  if (from) return from
  const fax = fieldValueByKey(fields, 'fax')
  if (fax && looksLikePersonName(fax)) return fax
  return ''
}

export function letterheadHeaderMeta(markdown) {
  const meta = {}
  for (const field of letterheadMetaFields(markdown)) {
    if (!HEADER_META_KEYS.includes(field.key)) continue
    const value = flattenFieldValue(field.value)
    if (value && meta[field.key] == null) meta[field.key] = value
  }
  return meta
}

// Fill empty Report Header keys from the letterhead. A value already in
// meta, including one the user saved, is left alone. Missing keys stay
// absent; nothing is invented. The letterhead From (or a name-like Fax
// slot) is also copied into meta.author for attribution; author is not a
// Report Header form field.
export function mergeLetterheadHeaderMeta(existingMeta, markdown) {
  const existing = (existingMeta && typeof existingMeta === 'object' && !Array.isArray(existingMeta))
    ? { ...existingMeta }
    : {}
  const fromLetterhead = letterheadHeaderMeta(markdown)
  for (const key of HEADER_META_KEYS) {
    if (flattenFieldValue(existing[key])) continue
    if (fromLetterhead[key]) existing[key] = fromLetterhead[key]
  }
  if (!flattenFieldValue(existing.author)) {
    const author = letterheadAuthorName(markdown)
    if (author) existing.author = author
  }
  return existing
}

export function withLetterheadHeaderMeta(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) return content
  const markdown = typeof content.originalBody === 'string' ? content.originalBody : ''
  if (!markdown.trim()) return content
  const meta = mergeLetterheadHeaderMeta(content.meta, markdown)
  if (!Object.keys(meta).length && !content.meta) return content
  return { ...content, meta }
}

export function parseOriginalBody(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (blank(line) || isReportTypePlaceholder(line)) {
      i += 1
      continue
    }

    // Pandoc-missed appendices are stored under these headings. Skip the
    // heading and its body so the page and the Word export do not show them.
    if (isRecoveredAppendixHeading(line)) {
      i += 1
      while (i < lines.length && !isRecoveredAppendixHeading(lines[i])) i += 1
      continue
    }

    // GFM pipe table.
    if (pipeTableStart(lines, i)) {
      const columns = pipeCells(lines[i])
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(pipeCells(lines[i]))
        i += 1
      }
      blocks.push(withoutLeftoverHeaderRows({ type: 'table', header: columns, rows }))
      continue
    }

    // Pandoc grid table.
    const widths = gridBorderWidths(line)
    if (widths) {
      const parsed = parseGridTable(lines, i, widths)
      if (parsed) {
        blocks.push(withoutLeftoverHeaderRows(parsed.block))
        i = parsed.end
        continue
      }
      const spanned = parseSpannedGridTable(lines, i)
      if (spanned) {
        blocks.push(withoutLeftoverHeaderRows(spanned.block))
        i = spanned.end
        continue
      }
      // Ambiguous grid: skip the scaffolding and keep the row lines as text.
      i += 1
      continue
    }

    // Simple dash table.
    const simple = simpleDashColumns(line)
    if (simple) {
      const parsed = parseSimpleTable(lines, i, simple)
      if (parsed) {
        blocks.push(withoutLeftoverHeaderRows(parsed.block))
        i = parsed.end
        continue
      }
      i += 1
      continue
    }

    // Standalone ASCII rule (----- or +---+ scaffolding) never becomes prose.
    if (ruleLine(line)) {
      i += 1
      continue
    }

    const heading = line.match(HEADING_START)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: collapseProseSpaces(heading[2]) })
      i += 1
      continue
    }

    if (LIST_START.test(line)) {
      const parsed = parseList(lines, i)
      if (parsed) {
        blocks.push(parsed.block)
        i = parsed.end
        continue
      }
    }

    if (isPlaceholderOnlyLine(line)) {
      blocks.push({ type: 'paragraph', text: line.trim() })
      i += 1
      continue
    }

    // Paragraph: soft-wrapped source lines are one readable paragraph.
    const paragraph = []
    while (
      i < lines.length
      && lines[i].trim()
      && !isReportTypePlaceholder(lines[i])
      && !pipeTableStart(lines, i)
      && !gridBorderWidths(lines[i])
      && !simpleDashColumns(lines[i])
      && !ruleLine(lines[i])
      && !HEADING_START.test(lines[i])
      && !LIST_START.test(lines[i])
      && !isPlaceholderOnlyLine(lines[i])
    ) {
      paragraph.push(lines[i])
      i += 1
    }
    if (paragraph.length) blocks.push({ type: 'paragraph', text: collapseProseSpaces(paragraph.join(' ')) })
  }

  return structurePreservedBlocks(dropLeftoverLabelBlocks(blocks))
}

const escapeCell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n+/g, ' ')

function listItemText(item) {
  if (item == null) return ''
  if (typeof item === 'string') return item
  if (item.text) return item.text
  return String(item)
}

// Serialise parsed blocks back to Markdown. Grid and simple tables become
// GFM pipe tables so pandoc writes real Word tables instead of ASCII boxes.
export function blocksToMarkdown(blocks) {
  const out = []
  for (const block of blocks || []) {
    if (block.type === 'heading') {
      const level = Math.min(Math.max(block.level || 1, 1), 6)
      out.push(`${'#'.repeat(level)} ${block.text}`, '')
    } else if (block.type === 'paragraph') {
      if (isChromeParagraph(block.text)) continue
      out.push(block.text, '')
    } else if (block.type === 'list') {
      const start = block.ordered ? (Number(block.start) || 1) : 0
      ;(block.items || []).forEach((item, index) => {
        const text = listItemText(item)
        out.push(block.ordered ? `${start + index}. ${text}` : `- ${text}`)
      })
      out.push('')
    } else if (block.type === 'meta') {
      const fields = (block.fields || []).filter((field) => field?.label && field?.value)
      if (fields.length) {
        out.push('| Field | Value |', '| --- | --- |')
        for (const field of fields) out.push(`| ${escapeCell(field.label)} | ${escapeCell(field.value)} |`)
        out.push('')
      }
    } else if (block.type === 'attendees') {
      out.push('## Attendees', '')
      for (const group of block.groups || []) {
        if (!group?.people?.length) continue
        out.push(`**${group.label}:** ${group.people.join('; ')}`, '')
      }
    } else if (block.type === 'table') {
      const header = Array.isArray(block.header) && block.header.length ? block.header : null
      const firstRow = Array.isArray(block.rows?.[0]) ? block.rows[0] : []
      const colCount = header ? header.length : (firstRow.length || 1)
      if (header) {
        out.push(`| ${header.map(escapeCell).join(' | ')} |`)
        out.push(`| ${header.map(() => '---').join(' | ')} |`)
      } else {
        // Keep every data row as a body row; the empty header satisfies GFM.
        out.push(`| ${Array(colCount).fill(' ').join(' | ')} |`)
        out.push(`| ${Array(colCount).fill('---').join(' | ')} |`)
      }
      for (const row of block.rows || []) {
        const cells = Array.isArray(row) ? row : []
        out.push(`| ${cells.map(escapeCell).join(' | ')} |`)
      }
      out.push('')
    }
  }
  return out.join('\n')
}
