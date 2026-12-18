// Keyword search for the Visit Reports list page.
//
// Cards and the table share one filtered list (see VisitReportList). The
// list API returns the reports already; it has no keyword parameter, so
// the filter stays on the client.
//
// A keyword matches only the company / customer name shown on the row and
// used as the customer-group heading. That string is Customer.name.
// The customer record has no separate English name, Chinese name, or alias
// list. A short form such as "EHEC" or a Chinese name is matched only when
// it is written into that same name. The letterhead Company cell is not
// stored apart from the linked customer, so it is not a second field.
//
// Title, summary, notes, body, author, date, location, and attachment text
// are not searched. Tokens are whitespace-split and AND-ed: every token
// must appear as a case-insensitive substring of the customer name. An
// empty or whitespace-only query returns the input list unchanged.

import { customerDisplayName } from './visitReportGroups.js'

export function visitReportSearchHaystack(report) {
  return customerDisplayName(report).toLowerCase()
}

export function parseSearchTokens(query) {
  if (typeof query !== 'string') return []
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean)
}

export function filterVisitReportsByKeyword(reports, query) {
  const list = Array.isArray(reports) ? reports : []
  const tokens = parseSearchTokens(query)
  if (tokens.length === 0) return list
  return list.filter((report) => {
    const hay = visitReportSearchHaystack(report)
    return tokens.every((token) => hay.includes(token))
  })
}
