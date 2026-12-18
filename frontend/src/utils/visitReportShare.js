// Public path for one visit report. The token is the capability; the numeric
// id stays on the authenticated route.
export function visitReportSharePath(token) {
  const clean = String(token || '').trim()
  if (!clean) return ''
  return `/visit-reports/share/${encodeURIComponent(clean)}`
}

export function visitReportShareUrl(origin, token) {
  const path = visitReportSharePath(token)
  if (!path) return ''
  const root = String(origin || '').replace(/\/$/, '')
  return `${root}${path}`
}
