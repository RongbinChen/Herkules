// How the contract PIN gate should behave for the signed-in account.
// `exempt` is null until /contracts/pin-status answers, then a boolean.
// The server is the authority: a true here only skips the form. The token
// still has to come back with via 'exempt'.

function jwtUserId(token) {
  try {
    let part = String(token || '').split('.')[1]
    if (!part) return null
    part = part.replace(/-/g, '+').replace(/_/g, '/')
    while (part.length % 4) part += '='
    const json = JSON.parse(atob(part))
    return json.userId ?? null
  } catch {
    return null
  }
}

// A contract session is kept in sessionStorage for the tab, which outlives
// Sign out. It may be used only by the account that minted it.
export function contractSessionBelongsTo(contractToken, authToken) {
  const contractUser = jwtUserId(contractToken)
  const authUser = jwtUserId(authToken)
  if (contractUser == null || authUser == null) return false
  return Number(contractUser) === Number(authUser)
}

export function isExemptContractSession(exempt, via) {
  // A stored via of 'exempt' is not enough once this account is known to be
  // outside the allowlist. Otherwise the next person in the tab would try to
  // mint a session with no PIN and the gate would say the PIN was required.
  if (exempt === true) return true
  if (exempt === false) return false
  return via === 'exempt'
}

export function contractTeamSwitchNote(via, exempt) {
  if (isExemptContractSession(exempt, via)) {
    return 'Your account opens either team — switching needs no PIN'
  }
  if (via === 'master') return 'Master PIN — switching teams needs no retyping'
  return 'Switching teams asks for that team’s PIN'
}
