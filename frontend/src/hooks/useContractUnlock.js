import { useCallback, useEffect, useRef, useState } from 'react'
import { contractsAPI } from '../api/api'
import { contractSessionBelongsTo } from '../utils/contractPinGate'

// The unlock token is scoped to one team and expires server-side. Keeping it in
// sessionStorage means walking between customers doesn't ask for the PIN again,
// while closing the tab ends the session.
//
// Shared by the customer-detail card, the Contracts page, and a follow-up.
// Unlock WRC on a customer, walk into /contracts, and it is already open; lock
// it there and the card is locked too. Those two are never mounted together.
// A follow-up is different: the price in the header and the contract section
// under it are on screen at once, and each calls this hook. A custom event
// keeps them on the same token. The storage event would not — it does not
// fire in the window that wrote the value.
const TOKEN_KEY = 'contractUnlock'
const UNLOCK_EVENT = 'herkules-contract-unlock'
const TEAM_EVENT = 'herkules-contract-team'

function publishUnlock(unlock) {
  if (unlock) sessionStorage.setItem(TOKEN_KEY, JSON.stringify(unlock))
  else sessionStorage.removeItem(TOKEN_KEY)
  window.dispatchEvent(new CustomEvent(UNLOCK_EVENT, { detail: unlock }))
}

// The PIN that last worked, kept so that switching teams with a master PIN
// does not ask for it again. One copy for every caller of this hook: the
// price in the header and the contract section under it each have their own
// state, and a switch from either one has to reuse the PIN just typed.
// Never sessionStorage — the token is what survives a reload, the password
// itself should not sit where any script on the page could read it back out.
let rememberedPin = ''

// Several components call this hook at once, and React strict mode runs the
// effect twice. One in-flight open per account+team is enough. The auth token
// is part of the key so a logout/login in the same tab does not reuse the
// previous account's request.
const exemptInflight = new Map()

function postExemptUnlock(team) {
  const auth = (typeof localStorage !== 'undefined' && localStorage.getItem('token')) || ''
  const key = `${auth}:${team}`
  const existing = exemptInflight.get(key)
  if (existing) return existing
  const promise = contractsAPI.openSession(team).finally(() => {
    if (exemptInflight.get(key) === promise) exemptInflight.delete(key)
  })
  exemptInflight.set(key, promise)
  return promise
}

// A list call that 401s immediately after we just minted a token is a loop,
// not a 45-minute expiry. Expiry sits well outside this window, so it still
// gets a fresh session. Shared across hook instances on the page.
let exemptFailures = 0
let lastExemptOpenAt = 0

function noteExemptFailure() {
  if (Date.now() - lastExemptOpenAt > 15000) exemptFailures = 0
  exemptFailures += 1
  return exemptFailures
}

function noteExemptOpen() {
  lastExemptOpenAt = Date.now()
}

const read = () => {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(TOKEN_KEY)) || null
    if (!parsed?.token) return null
    const auth = typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null
    if (!contractSessionBelongsTo(parsed.token, auth)) {
      sessionStorage.removeItem(TOKEN_KEY)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export default function useContractUnlock(defaultTeam = 'HRC') {
  const [unlock, setUnlock] = useState(read)
  const [team, setTeamState] = useState(() => read()?.team || defaultTeam)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [configured, setConfigured] = useState(null)
  const [masterSet, setMasterSet] = useState(false)
  // null until pin-status returns. true skips the PIN form and opens a session.
  const [exempt, setExempt] = useState(null)
  const [accountTeam, setAccountTeam] = useState(null)
  const [exemptNonce, setExemptNonce] = useState(0)

  const exemptRef = useRef(false)
  const unlockRef = useRef(unlock)
  const teamRef = useRef(team)
  const accountTeamRef = useRef(null)
  const defaultTeamRef = useRef(defaultTeam)
  // Set only after this page mints a token, so a 401 on a session left behind
  // by the previous account reopens this account's own team.
  const mintedTeam = useRef(null)
  const droppedForeign = useRef(false)
  const requestId = useRef(0)
  unlockRef.current = unlock
  teamRef.current = team
  accountTeamRef.current = accountTeam

  const homeTeam = useCallback(() => (
    accountTeamRef.current === 'WRC' || accountTeamRef.current === 'HRC'
      ? accountTeamRef.current
      : defaultTeamRef.current
  ), [])

  const setTeam = useCallback((next) => {
    setTeamState(next)
    window.dispatchEvent(new CustomEvent(TEAM_EVENT, { detail: next }))
  }, [])

  // Another caller of this hook, on the same page, unlocked or changed team.
  useEffect(() => {
    const onUnlock = (e) => {
      const next = e.detail || null
      setUnlock(next)
      if (next?.team) setTeamState(next.team)
    }
    const onTeam = (e) => setTeamState(e.detail)
    window.addEventListener(UNLOCK_EVENT, onUnlock)
    window.addEventListener(TEAM_EVENT, onTeam)
    return () => {
      window.removeEventListener(UNLOCK_EVENT, onUnlock)
      window.removeEventListener(TEAM_EVENT, onTeam)
    }
  }, [])

  useEffect(() => {
    let cancel = false
    contractsAPI.pinStatus()
      .then((r) => {
        if (cancel) return
        setConfigured(r.data.configured)
        setMasterSet(r.data.master === true)
        const isExempt = r.data.exempt === true
        exemptRef.current = isExempt
        setExempt(isExempt)
        const nextTeam = r.data.accountTeam
        setAccountTeam(nextTeam || null)
        if (isExempt && !read()?.token && (nextTeam === 'WRC' || nextTeam === 'HRC')) {
          setTeamState(nextTeam)
        }
      })
      .catch(() => {
        if (cancel) return
        setConfigured([])
        exemptRef.current = false
        setExempt(false)
      })
    return () => { cancel = true }
  }, [])

  const lock = useCallback(() => {
    rememberedPin = ''
    setUnlock(null)
    publishUnlock(null)
    if (exemptRef.current && noteExemptFailure() > 2) {
      setError('Could not open contracts')
    }
  }, [])

  // Mint a contract session for an exempt account. The body carries no PIN.
  // The response is stored only when the server says via 'exempt' — a client
  // flag alone never opens the file list.
  const openExempt = useCallback(async (forTeam, { dropOnFailure = false } = {}) => {
    const id = ++requestId.current
    setBusy(true)
    setError('')
    try {
      const { data } = await postExemptUnlock(forTeam)
      if (id !== requestId.current) return false
      if (data?.via !== 'exempt' || !data?.token || data.team !== forTeam) {
        setError('Could not open contracts')
        if (dropOnFailure) {
          setUnlock(null)
          publishUnlock(null)
        }
        return false
      }
      const u = { token: data.token, team: data.team, via: data.via }
      noteExemptOpen()
      mintedTeam.current = data.team
      setUnlock(u)
      setTeamState(data.team)
      publishUnlock(u)
      return true
    } catch (e) {
      if (id !== requestId.current) return false
      setError(e.response?.data?.error || 'Could not open contracts')
      if (dropOnFailure) {
        setUnlock(null)
        publishUnlock(null)
      }
      return false
    } finally {
      if (id === requestId.current) setBusy(false)
    }
  }, [])

  const retryExempt = useCallback(() => {
    exemptFailures = 0
    setError('')
    setUnlock(null)
    publishUnlock(null)
    setExemptNonce((n) => n + 1)
  }, [])

  // No token yet, and the server says this account skips the PIN: open the
  // team the account belongs to (WRC/HRC), or the hook default for OTHER.
  useEffect(() => {
    if (exempt !== true) return undefined
    if (unlock?.token) return undefined
    if (exemptFailures > 2) return undefined
    openExempt(homeTeam())
    return () => { requestId.current += 1 }
  }, [exempt, accountTeam, exemptNonce, unlock, openExempt, homeTeam])

  // A contract token left in this tab by an exempt account must not stay open
  // for the next person. pin-status is what says who this login is.
  useEffect(() => {
    if (exempt !== false) return
    if (unlock?.via !== 'exempt') return
    droppedForeign.current = true
    lock()
    setError('')
  }, [exempt, unlock, lock])

  const doUnlock = useCallback(async (pin, forTeam) => {
    const t = forTeam || team
    if (!pin?.trim() || busy) return false
    setBusy(true)
    setError('')
    try {
      const { data } = await contractsAPI.unlock(t, pin.trim())
      const u = { token: data.token, team: data.team, via: data.via }
      rememberedPin = pin.trim()
      setUnlock(u)
      setTeamState(data.team)
      publishUnlock(u)
      return true
    } catch (e) {
      setError(e.response?.data?.error || 'Unlock failed')
      return false
    } finally {
      setBusy(false)
    }
  }, [team, busy])

  /**
   * Move to another team, reusing the PIN already typed if it opens that one
   * too — which is exactly what a master PIN does. Returns true when the switch
   * happened silently; false means the caller should ask for a PIN.
   *
   * An exempt account never has a PIN to reuse. The server mints the other
   * team's token directly. The token still covers one team, so `where.team`
   * on the server is unchanged.
   */
  const switchTeam = useCallback(async (next) => {
    setTeam(next)
    if (exemptRef.current === true) {
      exemptFailures = 0
      return openExempt(next)
    }
    const pin = rememberedPin
    if (!pin) { lock(); return false }
    setBusy(true)
    try {
      const { data } = await contractsAPI.unlock(next, pin)
      const u = { token: data.token, team: data.team, via: data.via }
      setUnlock(u)
      setTeamState(data.team)
      setError('')
      publishUnlock(u)
      return true
    } catch {
      // A team PIN opens only its own team, so this is the normal path for
      // anyone without a master PIN. Fall back to asking, without an error.
      lock()
      return false
    } finally {
      setBusy(false)
    }
  }, [lock, setTeam, openExempt])

  // A 401 on any contract call means the 45-minute token ran out while the page
  // was open. Returns true when it handled the error, so callers can skip their
  // own message. Exempt accounts get a new token instead of a PIN prompt.
  const handleAuthError = useCallback((e) => {
    if (e?.response?.status !== 401) return false
    if (exemptRef.current === true) {
      if (noteExemptFailure() > 2) {
        setUnlock(null)
        publishUnlock(null)
        setError('Could not open contracts')
        return true
      }
      openExempt(mintedTeam.current || homeTeam(), { dropOnFailure: true })
      return true
    }
    // via 'exempt' belongs to an allowlisted account. This login is not one,
    // or pin-status has not said so yet. Drop the token quietly; an exempt
    // account's own pin-status still opens a fresh session afterwards.
    const foreignExempt = droppedForeign.current || unlockRef.current?.via === 'exempt'
    if (foreignExempt) droppedForeign.current = true
    lock()
    setError(foreignExempt ? '' : 'The contract session expired — enter the PIN again.')
    return true
  }, [lock, openExempt, homeTeam])

  const refreshPinStatus = useCallback(async () => {
    try {
      const r = await contractsAPI.pinStatus()
      setConfigured(r.data.configured)
      setMasterSet(r.data.master === true)
      const isExempt = r.data.exempt === true
      exemptRef.current = isExempt
      setExempt(isExempt)
      setAccountTeam(r.data.accountTeam || null)
    } catch { /* the banner just stays as it was */ }
  }, [])

  return {
    unlock, team, setTeam, doUnlock, switchTeam, lock, busy, error, setError,
    configured, masterSet, refreshPinStatus, handleAuthError,
    exempt, retryExempt,
  }
}
