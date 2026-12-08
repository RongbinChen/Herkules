import { useState, useEffect } from 'react'
import { useNavigate, useParams, useLocation } from 'react-router-dom'
import { visitReportsAPI, customersAPI } from '../api/api'
import { useAuth } from '../context/AuthContext'
import { Button } from './ui'
import VisitReportModal from './VisitReportModal'
import { useVRLang, STRINGS, SECTIONS_I18N } from '../i18n/visitReports'
import { displayTitle } from '../../../shared/markdownEmphasis.js'
import DeleteReportButton from './visit-report/DeleteReportButton'
import ShareReportControl from './visit-report/ShareReportControl'
import VisitReportArticle from './visit-report/VisitReportArticle'
import { remindAnchors } from '../utils/remindAnchor'
import useAppBack from '../hooks/useAppBack'

// Full-page article view for one visit report — the modal stays for create/edit,
// but reading happens here with room to breathe (esp. on desktop).
export default function VisitReportDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const [flashId, setFlashId] = useState(null)
  const [lang, setLang] = useVRLang()
  const t = STRINGS[lang]
  const { go: goBack, label: backLabel } = useAppBack('/visit-reports', t.backToList, lang)

  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(true)
  const [customers, setCustomers] = useState([])
  const [editOpen, setEditOpen] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const [downloading, setDownloading] = useState(false)

  const load = async () => {
    setLoading(true)
    try {
      const { data } = await visitReportsAPI.get(id)
      setReport(data)
    } catch {
      setReport(null)
    } finally { setLoading(false) }
  }
  useEffect(() => { load() /* eslint-disable-line react-hooks/exhaustive-deps */ }, [id])
  useEffect(() => { customersAPI.getAll().then((r) => setCustomers(r.data)).catch(() => {}) }, [])

  const content = report?.content || {}
  const targets = Array.isArray(content.targets) ? content.targets.filter((tg) => tg?.title) : []
  const { ids: remindIds, focusId } = remindAnchors(targets, location)

  // Hash is applied after the report renders. An unknown id leaves the page
  // where it opened (the top) — scrollIntoView only runs when the row exists.
  useEffect(() => {
    if (!focusId) {
      setFlashId(null)
      return undefined
    }
    let cancelled = false
    const raf = requestAnimationFrame(() => {
      if (cancelled) return
      const el = document.getElementById(focusId)
      if (!el) return
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
      // `start` keeps the row on screen even when it is the last block on the page.
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
      setFlashId(focusId)
      el.focus?.({ preventScroll: true })
    })
    const timer = window.setTimeout(() => {
      if (!cancelled) setFlashId((cur) => (cur === focusId ? null : cur))
    }, 2400)
    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [focusId, report?.id])

  const summarize = async () => {
    if (!report) return
    const c = report.content || {}
    const parts = [report.content?.bodySource === 'original' ? report.content.originalBody : report.rawNotes]
    for (const s of SECTIONS_I18N) if (c[s.key]) parts.push(`${s.en}: ${c[s.key]}`)
    const text = parts.filter(Boolean).join('\n\n')
    if (!text.trim()) return
    setSummarizing(true)
    try {
      const { data } = await visitReportsAPI.summarize(text)
      if (data.summary) {
        await visitReportsAPI.update(report.id, { summary: data.summary })
        setReport((r) => ({ ...r, summary: data.summary }))
      }
    } catch { /* surface nothing fatal */ } finally { setSummarizing(false) }
  }

  const downloadWord = async () => {
    setDownloading(true)
    try {
      const res = await visitReportsAPI.exportDocx(report.id)
      const url = URL.createObjectURL(res.data)
      const a = document.createElement('a')
      a.href = url
      a.download = `${(displayTitle(report.title) || 'visit-report').replace(/[^\w.\- ]+/g, '_').slice(0, 80)}.docx`
      document.body.appendChild(a); a.click(); a.remove()
      URL.revokeObjectURL(url)
    } catch {
      window.alert(t.exportFailed)
    } finally { setDownloading(false) }
  }

  if (loading) return <p className="py-16 text-center text-sm text-slate-400">{t.loading}</p>
  if (!report) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <p className="text-slate-500">{t.notFound}</p>
        <button onClick={goBack} className="mt-4 rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">
          {backLabel}
        </button>
      </div>
    )
  }

  const originalFile = (Array.isArray(report.attachments) ? report.attachments : []).find((item) => item?.kind === 'document' && item.storedName)
  const canEdit = report.canEdit || report.author?.id === user?.id || user?.isAdmin

  const downloadOriginal = async () => {
    if (!originalFile) return
    try {
      const res = await visitReportsAPI.attachment(report.id, originalFile.storedName)
      const url = URL.createObjectURL(res.data)
      const a = document.createElement('a')
      a.href = url
      a.download = originalFile.name || 'original.docx'
      document.body.appendChild(a); a.click(); a.remove()
      URL.revokeObjectURL(url)
    } catch {
      window.alert(t.exportFailed)
    }
  }

  return (
    <div className={`min-h-screen bg-slate-50 ${focusId ? 'pb-[80vh]' : ''}`}>
      <div className="mx-auto max-w-3xl px-4 py-6">
        {/* Toolbar */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
          <button onClick={goBack}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50">
            {backLabel}
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex overflow-hidden rounded-full border border-slate-200 bg-white text-xs font-semibold shadow-sm">
              {[{ k: 'en', l: 'EN' }, { k: 'zh', l: '中文' }].map((o) => (
                <button key={o.k} onClick={() => setLang(o.k)}
                  className={`px-3 py-1.5 transition ${lang === o.k ? 'bg-brand-600 text-white' : 'text-slate-500 hover:bg-slate-50'}`}>
                  {o.l}
                </button>
              ))}
            </div>
            <ShareReportControl
              report={report}
              lang={lang}
              onShared={(shareToken) => setReport((current) => ({ ...current, shareToken: shareToken || null }))}
            />
            <Button variant="secondary" size="sm" onClick={downloadWord} disabled={downloading}>
              {downloading ? '…' : t.exportWord}
            </Button>
            <DeleteReportButton
              report={report}
              user={user}
              lang={lang}
              onDeleted={() => navigate('/visit-reports', { replace: true })}
              className="rounded-xl border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50"
            />
            {canEdit && <Button size="sm" onClick={() => setEditOpen(true)}>{t.edit}</Button>}
          </div>
        </div>

        <VisitReportArticle
          report={report}
          lang={lang}
          onOpenCustomer={(customerId) => navigate(`/customers/${customerId}`)}
          onSummarize={canEdit ? summarize : null}
          summarizing={summarizing}
          onDownloadOriginal={downloadOriginal}
          flashId={flashId}
          remindIds={remindIds}
        />
      </div>

      {editOpen && (
        <VisitReportModal
          report={report}
          startEditing
          customers={customers}
          currentUserId={user?.id}
          isAdmin={user?.isAdmin}
          lang={lang}
          onClose={() => setEditOpen(false)}
          onSaved={() => { setEditOpen(false); load() }}
        />
      )}
    </div>
  )
}
