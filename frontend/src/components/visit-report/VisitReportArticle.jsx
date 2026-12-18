import { Badge, Button } from '../ui'
import { STRINGS, SECTIONS_I18N, META_FIELDS_I18N } from '../../i18n/visitReports'
import SectionBody from './SectionBody'
import OriginalBody from './OriginalBody'
import { warningMessages } from '../../utils/visitReportImport'
import ReportPhotos from './ReportPhotos'
import { leftoverPhotos } from '../../../../shared/inlineBodyPhotos.js'
import { hasPreservedLetterhead } from '../../../../shared/originalBodyBlocks.js'
import { displayTitle } from '../../../../shared/markdownEmphasis.js'

// The report body shared by the logged-in detail page and the public link.
// Actions (edit, summarize, original-file download, customer navigation) are
// opt-in. The public page passes none of them, and loads photos with the
// share token instead of the authenticated report id.
export default function VisitReportArticle({
  report,
  lang,
  shareToken = null,
  onOpenCustomer = null,
  onSummarize = null,
  summarizing = false,
  onDownloadOriginal = null,
  flashId = null,
  remindIds = [],
}) {
  const t = STRINGS[lang] || STRINGS.en
  const SECTIONS = SECTIONS_I18N.map((s) => ({ key: s.key, label: s[lang] }))
  const META_FIELDS = META_FIELDS_I18N.map((m) => ({ key: m.key, label: m[lang] }))
  const content = report?.content || {}
  const targets = Array.isArray(content.targets) ? content.targets.filter((tg) => tg?.title) : []
  const meta = content.meta || {}
  const preserved = content.bodySource === 'original' && content.originalBody
  const hasMeta = META_FIELDS.some((mf) => meta[mf.key]) && !(preserved && hasPreservedLetterhead(content.originalBody))
  const tables = Array.isArray(content.tables) ? content.tables : []
  const originalFile = (Array.isArray(report.attachments) ? report.attachments : []).find((item) => item?.kind === 'document' && item.storedName)
  const showDownload = Boolean(onDownloadOriginal && originalFile)
  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-GB') : '—')
  const photos = preserved ? leftoverPhotos(content.originalBody, report.attachments) : report.attachments
  const photoProps = shareToken
    ? { shareToken, reportId: null }
    : { reportId: report.id }

  return (
    <article data-visit-article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="mb-1 flex items-start justify-between gap-3">
        <h1 className="min-w-0 break-words text-xl font-bold leading-snug text-slate-900 sm:text-2xl">{displayTitle(report.title)}</h1>
        <Badge tone={report.status === 'FINAL' ? 'green' : 'amber'} className="shrink-0 whitespace-nowrap">{report.status === 'FINAL' ? t.statusFinal : t.statusDraft}</Badge>
      </div>
      <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-100 pb-4 text-xs text-slate-500">
        <span>📅 {fmtDate(report.visitDate)}</span>
        {report.customer?.name && (
          onOpenCustomer && report.customer.id ? (
            <button type="button" onClick={() => onOpenCustomer(report.customer.id)} className="font-semibold text-brand-600 hover:underline">
              🤝 {report.customer.name}
            </button>
          ) : (
            <span className="font-semibold text-slate-600">🤝 {report.customer.name}</span>
          )
        )}
        {report.author?.name && <span>✍️ {report.author.name}</span>}
      </div>

      <div className="mb-6 rounded-xl border border-brand-100 bg-brand-50/60 p-4 sm:p-5">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wide text-brand-800">{t.summary}</span>
          {onSummarize && (
            <Button type="button" size="sm" variant="secondary" onClick={onSummarize} disabled={summarizing}>
              {summarizing ? t.summarizing : t.aiSummarize}
            </Button>
          )}
        </div>
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{report.summary || '—'}</p>
      </div>

      {hasMeta && (
        <dl className="mb-6 grid grid-cols-1 gap-x-8 gap-y-3 rounded-xl border border-slate-100 bg-slate-50/60 p-4 sm:grid-cols-2 sm:p-5">
          {META_FIELDS.filter((mf) => meta[mf.key]).map((mf) => (
            <div key={mf.key} className="min-w-0">
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{mf.label}</dt>
              <dd className="break-words text-sm text-slate-700">{meta[mf.key]}</dd>
            </div>
          ))}
        </dl>
      )}

      {preserved ? (
        <section className="mb-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="border-l-[3px] border-brand-500 pl-2.5 text-sm font-bold text-slate-700">{t.originalReport}</h2>
            {showDownload && (
              <button type="button" onClick={onDownloadOriginal} className="text-xs font-semibold text-brand-600 hover:underline">
                {t.downloadOriginal}
              </button>
            )}
          </div>
          <p className="mb-2 text-xs leading-relaxed text-slate-500">{t.originalReportNote}</p>
          {warningMessages(content.extractionWarnings, t, { hasOriginalFile: showDownload }).length > 0 && (
            <div className="mb-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
              {warningMessages(content.extractionWarnings, t, { hasOriginalFile: showDownload }).map((line) => <p key={line}>{line}</p>)}
            </div>
          )}
          <OriginalBody
            markdown={content.originalBody}
            photos={report.attachments}
            lang={lang}
            {...photoProps}
          />
        </section>
      ) : (
        <div className="space-y-6">
          {SECTIONS.filter((s) => content[s.key]).map((s) => (
            <section key={s.key}>
              <h2 className="mb-1.5 border-l-[3px] border-brand-500 pl-2.5 text-sm font-bold text-slate-700">{s.label}</h2>
              <SectionBody sectionKey={s.key} text={content[s.key]} />
            </section>
          ))}
        </div>
      )}

      {targets.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 border-l-[3px] border-rose-400 pl-2.5 text-sm font-bold text-slate-700">⏰ {t.targetsTitle}</h2>
          {preserved && <p className="mb-2 text-xs leading-relaxed text-slate-500">{t.targetsSeparate}</p>}
          <ul className="space-y-1.5">
            {targets.map((tg, i) => (
              <li
                key={i}
                id={remindIds[i] || undefined}
                tabIndex={remindIds[i] ? -1 : undefined}
                className={`flex scroll-mt-24 items-start gap-2 rounded-lg text-sm text-slate-700 outline-none transition-colors duration-700 ${flashId === remindIds[i] ? 'bg-amber-100 ring-2 ring-amber-300' : ''}`}
              >
                <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold ${tg.date ? 'bg-rose-50 text-rose-600' : 'bg-slate-100 text-slate-400'}`}>
                  {tg.date || t.targetNoDate}
                </span>
                <span>{tg.title}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!preserved && tables.length > 0 && (
        <div className="mt-6 space-y-4">
          {tables.map((tb, ti) => (
            <div key={ti}>
              {tb.title && <h2 className="mb-1.5 border-l-[3px] border-brand-500 pl-2.5 text-sm font-bold text-slate-700">{tb.title}</h2>}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50">
                      {(tb.columns || []).map((col, ci) => (
                        <th key={ci} className="whitespace-nowrap border-b border-slate-200 px-2.5 py-1.5 text-left font-semibold text-slate-600">{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(tb.rows || []).map((row, ri) => (
                      <tr key={ri} className="even:bg-slate-50/50">
                        {row.map((cell, ci) => (
                          <td key={ci} className="border-b border-slate-100 px-2.5 py-1.5 text-slate-700">{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      <ReportPhotos lang={lang} photos={photos} {...photoProps} />
    </article>
  )
}
