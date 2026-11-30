import { Button, Input } from './ui'

// Shown while pin-status is in flight, and for an account the server has
// already said may skip the PIN. No password field: the session is opened
// by the hook, and a team change calls back without asking for a PIN.
export function ContractAccessPending({
  exempt,
  error,
  onRetry,
  team,
  onTeam,
  compact = false,
}) {
  const text = compact ? 'text-[11px]' : 'text-sm'
  return (
    <div>
      <p className={`${text} text-slate-500`}>
        {exempt === true ? 'Opening contracts…' : 'Checking access…'}
      </p>
      {exempt === true && onTeam && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {['WRC', 'HRC'].map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => onTeam(k)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                team === k ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {k}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className={`mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 ${text} text-rose-700`}>{error}</p>
      )}
      {exempt === true && error && onRetry && (
        <button type="button" onClick={onRetry} className="mt-2 text-xs font-semibold text-brand-600">
          Try again
        </button>
      )}
    </div>
  )
}

// The locked Contracts card. Exempt (and still-unknown) accounts never see
// the PIN form. Everyone else still has to unlock, including with a master PIN.
export function ContractUnlockPanel({
  exempt,
  team,
  onTeam,
  busy,
  error,
  onRetry,
  configured,
  isAdmin,
  masterSet,
  pin,
  onPin,
  onSubmit,
}) {
  if (exempt !== false) {
    return (
      <ContractAccessPending
        exempt={exempt}
        error={error}
        onRetry={onRetry}
        team={team}
        onTeam={exempt === true ? onTeam : undefined}
      />
    )
  }

  return (
    <>
      <p className="mb-4 text-sm text-slate-500">
        Contract files are kept per team. Enter that team’s PIN to view or add files.
      </p>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {['WRC', 'HRC'].map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => onTeam(k)}
            className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
              team === k ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            {k}
          </button>
        ))}
      </div>
      {configured && !configured.includes(team) && !(isAdmin && masterSet) && (
        <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
          No PIN has been set for {team} yet.{isAdmin ? ' Set one from a customer’s Contracts card.' : ' Ask an admin to set one.'}
        </p>
      )}
      {error && <p className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>}
      <form onSubmit={onSubmit} className="flex gap-2">
        <Input
          type="password"
          value={pin}
          onChange={(e) => onPin(e.target.value)}
          placeholder={isAdmin && masterSet ? `${team} PIN or master PIN` : `${team} PIN`}
          autoComplete="off"
        />
        <Button type="submit" size="sm" disabled={!pin.trim() || busy}>{busy ? 'Checking…' : 'Unlock'}</Button>
      </form>
      {isAdmin && masterSet && (
        <p className="mt-2 text-[11px] text-slate-400">
          Your master PIN opens either team, and switching afterwards will not ask again.
        </p>
      )}
    </>
  )
}
