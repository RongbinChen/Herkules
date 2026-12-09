import { useEffect, useRef, useState } from 'react'
import { visitReportsAPI } from '../../api/api'
import { STRINGS } from '../../i18n/visitReports'
import { visitReportShareUrl } from '../../utils/visitReportShare'
import { Button } from '../ui'

// Presentational panel so the logged-in control and the tests share one layout.
export function ShareReportPanel({
  t,
  shareToken,
  origin,
  busy = '',
  copied = false,
  error = '',
  onCreate,
  onCopy,
  onRevoke,
}) {
  const shareUrl = visitReportShareUrl(origin, shareToken)
  return (
    <div
      role="dialog"
      aria-label={t.shareTitle}
      data-share-panel
      className="rounded-2xl border border-slate-200 bg-white p-3 shadow-lg"
    >
      <p className="text-sm font-semibold text-slate-800">{t.shareTitle}</p>
      <p className="mt-1 text-xs leading-relaxed text-slate-500">
        {shareToken ? t.shareHint : t.shareOff}
      </p>
      {shareToken ? (
        <>
          <input
            readOnly
            data-share-url
            value={shareUrl}
            onFocus={(e) => e.target.select()}
            className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 outline-none"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={onCopy} disabled={!!busy}>
              {copied ? t.shareCopied : t.shareCopy}
            </Button>
            <button
              type="button"
              onClick={onRevoke}
              disabled={!!busy}
              className="rounded-xl border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50"
            >
              {busy === 'revoke' ? t.shareRevoking : t.shareRevoke}
            </button>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">{t.shareRevokeHint}</p>
        </>
      ) : (
        <div className="mt-2">
          <Button type="button" size="sm" onClick={onCreate} disabled={!!busy}>
            {busy === 'create' ? t.shareCreating : t.shareCreate}
          </Button>
        </div>
      )}
      {error ? <p className="mt-2 text-xs text-red-600" role="alert">{error}</p> : null}
    </div>
  )
}

// Toolbar control: create a link, copy it, or turn sharing off.
export default function ShareReportControl({ report, lang, onShared }) {
  const t = STRINGS[lang] || STRINGS.en
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const rootRef = useRef(null)
  const shareToken = report?.shareToken || ''

  useEffect(() => {
    if (!open) return undefined
    const onDoc = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false)
    }
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  async function create() {
    setBusy('create')
    setError('')
    try {
      const { data } = await visitReportsAPI.enableShare(report.id)
      onShared?.(data?.shareToken || '')
    } catch {
      setError(t.shareFailed)
    } finally {
      setBusy('')
    }
  }

  async function revoke() {
    setBusy('revoke')
    setError('')
    setCopied(false)
    try {
      await visitReportsAPI.disableShare(report.id)
      onShared?.('')
    } catch {
      setError(t.shareFailed)
    } finally {
      setBusy('')
    }
  }

  async function copy() {
    const url = visitReportShareUrl(window.location.origin, shareToken)
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      window.prompt(t.shareCopy, url)
    }
  }

  return (
    <div className="relative" ref={rootRef} data-share-control>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-pressed={Boolean(shareToken)}
        onClick={() => setOpen((value) => !value)}
      >
        {shareToken ? <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" /> : null}
        {shareToken ? t.shareOn : t.share}
      </Button>
      {open ? (
        <div className="absolute right-0 z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] max-sm:fixed max-sm:inset-x-4 max-sm:w-auto max-sm:max-w-none">
          <ShareReportPanel
            t={t}
            shareToken={shareToken}
            origin={window.location.origin}
            busy={busy}
            copied={copied}
            error={error}
            onCreate={create}
            onCopy={copy}
            onRevoke={revoke}
          />
        </div>
      ) : null}
    </div>
  )
}
