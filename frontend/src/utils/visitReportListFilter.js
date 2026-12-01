// All / WRC / HRC tabs, and the person chips inside a company tab.
// Classification is read from the stored report (see shared/visitReportTeam.js).
// authorId.team is only the fallback when the document names no company.

import { classifyVisitReport } from '../../../shared/visitReportTeam.js'

export function filterVisitReportsForTab(reports, { team = 'ALL', personId = null, users = [] } = {}) {
  const list = Array.isArray(reports) ? reports : []
  if (team === 'ALL') return list
  return list.filter((report) => {
    const classified = classifyVisitReport(report, users)
    if (classified.team !== team) return false
    if (personId == null) return true
    return classified.personId === personId
  })
}
