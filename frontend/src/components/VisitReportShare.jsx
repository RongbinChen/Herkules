import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { visitReportsAPI } from '../api/api'
import { useVRLang, STRINGS } from '../i18n/visitReports'
import VisitReportArticle from './visit-report/VisitReportArticle'

function LangToggle({ lang, onLang }) {
  return (
    <div className="flex overflow-hidden rounded-full border border-slate-200 bg-white text-xs font-semibold shadow-sm">
      {[{ k: 'en', l: 'EN' }, { k: 'zh', l: '中文' }].map((o) => (
        <button
          key={o.k}
          type="button"
          onClick={() => onLang(o.k)}
          className={`px-3 py-1.5 transition ${lang === o.k ? 'bg-brand-600 text-white' : 'text-slate-500 hover:bg-slate-50'}`}
        >
          {o.l}
        </button>
      ))}
    </div>
  )
}

// Read-only shell. No edit, delete, summarize, Word, or share management.
export function VisitReportPublicView({ report, lang, onLang, shareToken }) {
  const t = STRINGS[lang] || STRINGS.en
  return (
    <div className="min-h-screen bg-slate-50" data-public-view>
      <div className="mx-auto max-w-3xl px-4 py-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{t.publicReadOnly}</p>
          <LangToggle lang={lang} onLang={onLang} />
        </div>
        <VisitReportArticle report={report} lang={lang} shareToken={shareToken} />
      </div>
    </div>
  )
}

export default function VisitReportShare() {
  const { token } = useParams()
  const [lang, setLang] = useVRLang()
  const t = STRINGS[lang] || STRINGS.en
  const [report, setReport] = useState(null)
  const [state, setState] = useState('loading')

  useEffect(() => {
    const meta = document.querySelector('meta[name="robots"]')
    const created = !meta
    const node = meta || document.createElement('meta')
    if (created) {
      node.setAttribute('name', 'robots')
      document.head.appendChild(node)
    }
    const previous = node.getAttribute('content')
    node.setAttribute('content', 'noindex')
    return () => {
      if (created) node.remove()
      else if (previous == null) node.removeAttribute('content')
      else node.setAttribute('content', previous)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setState('loading')
    setReport(null)
    visitReportsAPI.getShared(token)
      .then((res) => {
        if (cancelled) return
        setReport(res.data)
        setState('ready')
      })
      .catch((err) => {
        if (cancelled) return
        setState(err?.response?.status === 404 ? 'missing' : 'error')
      })
    return () => { cancelled = true }
  }, [token])

  if (state === 'loading') return <p className="py-16 text-center text-sm text-slate-400">{t.loading}</p>
  if (state === 'missing') {
    return (
      <div className="min-h-screen bg-slate-50">
        <div className="mx-auto max-w-3xl px-4 py-6">
          <div className="mb-5 flex justify-end">
            <LangToggle lang={lang} onLang={setLang} />
          </div>
          <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">{t.shareNotFound}</p>
        </div>
      </div>
    )
  }
  if (state === 'error') return <p className="py-16 text-center text-sm text-slate-500">{t.shareLoadFailed}</p>

  return <VisitReportPublicView report={report} lang={lang} onLang={setLang} shareToken={token} />
}
