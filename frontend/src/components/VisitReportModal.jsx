import { useEffect, useRef, useState } from 'react'
import { applyCaptionChange } from '../utils/visitReportCaptions'
import { chooseImportedCustomer, chooseImportedDate, chooseImportedTitle, missingSaveFields, saveValidationMessage, shouldWarnMissingImportedDate, warningMessages } from '../utils/visitReportImport'
import SectionBody from './visit-report/SectionBody'
import OriginalBody from './visit-report/OriginalBody'
import ReportPhotos from './visit-report/ReportPhotos'
import { leftoverPhotos } from '../../../shared/inlineBodyPhotos.js'
import { hasPreservedLetterhead, withLetterheadHeaderMeta } from '../../../shared/originalBodyBlocks.js'
import { displayTitle } from '../../../shared/markdownEmphasis.js'
import { visitReportsAPI, customersAPI } from '../api/api'
import { Button, Input, Textarea, Badge } from './ui'
import { STRINGS, SECTIONS_I18N, META_FIELDS_I18N } from '../i18n/visitReports'

const todayISO = () => new Date().toISOString().slice(0, 10)

export default function VisitReportModal({ report, createMode, startEditing = false, initialCustomer = null, customers = [], currentUserId, isAdmin, lang = 'en', onClose, onSaved }) {
  const t = STRINGS[lang]
  const SECTIONS = SECTIONS_I18N.map((s) => ({ key: s.key, label: s[lang] }))
  const META_FIELDS = META_FIELDS_I18N.map((m) => ({ key: m.key, label: m[lang] }))

  const isNew = !report
  // The "＋ New Report" entry chooser picks one of two creation paths:
  //   manual → type it up (notes/photos), no Word upload
  //   import → upload an existing .docx, no notes/photos
  // Editing an existing report is unaffected (createMode is undefined then).
  const isManualCreate = isNew && createMode === 'manual'
  const isImportCreate = isNew && createMode === 'import'
  const canEdit = isNew || report?.canEdit || report?.author?.id === currentUserId || isAdmin
  const [editing, setEditing] = useState(isNew || startEditing)
  const [form, setForm] = useState(() => ({
    title: report?.title || '',
    visitDate: (report?.visitDate ? new Date(report.visitDate).toISOString() : '').slice(0, 10) || todayISO(),
    customerId: report?.customer?.id || report?.customerId || initialCustomer?.id || '',
    summary: report?.summary || '',
    content: withLetterheadHeaderMeta(report?.content || {}),
    rawNotes: report?.rawNotes || '',
    attachments: Array.isArray(report?.attachments) ? report.attachments : [],
    status: report?.status || 'DRAFT',
  }))
  // Latest captions, including a keystroke that has not re-rendered yet.
  // Save reads this. Cancel drops the component, so the saved report is unchanged.
  const attachmentsRef = useRef(form.attachments || [])
  const contentRef = useRef(form.content || {})
  const commitContent = (content) => {
    contentRef.current = content || {}
    setForm((current) => ({ ...current, content: contentRef.current }))
  }
  const [photos, setPhotos] = useState([])
  const photoInputRef = useRef(null)
  const [docFile, setDocFile] = useState(null) // .docx to auto-import
  const [dateTouched, setDateTouched] = useState(false)
  const [missingImportedDate, setMissingImportedDate] = useState(false)
  const visitDateFieldRef = useRef(null)
  const titleFieldRef = useRef(null)
  const [customerTouched, setCustomerTouched] = useState(Boolean(report?.customerId || report?.customer?.id))
  const [generating, setGenerating] = useState(false)
  const [summarizing, setSummarizing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  // Searchable customer picker (477+ customers — a plain dropdown is unusable).
  const [custList, setCustList] = useState(customers)
  const [custQuery, setCustQuery] = useState(report?.customer?.name || (!report && initialCustomer?.name) || '')
  const [custOpen, setCustOpen] = useState(false)
  const [creatingCust, setCreatingCust] = useState(false)
  const q = custQuery.trim().toLowerCase()
  const custMatches = q ? custList.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 30) : []
  const exactMatch = q && custList.some((c) => c.name.toLowerCase() === q)

  // Typing a name without clicking a suggestion leaves customerId empty even
  // though the field looks filled. save() already falls back to an exact name
  // match; the duplicate check uses the same resolution so it does not go quiet
  // exactly when the customer was typed rather than picked.
  const matchByName = (name) => custList.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase())
  const linkedCustomerId = form.customerId || (custQuery.trim() ? matchByName(custQuery)?.id || '' : '')

  // Same customer + same visit day → say so before a second copy of the same
  // visit is filed. A warning, not a block: two separate meetings at one
  // customer in one day are rare but real, and the server stays permissive.
  const [dupes, setDupes] = useState([])
  useEffect(() => {
    if (!editing || !linkedCustomerId || !form.visitDate) { setDupes([]); return }
    let live = true
    visitReportsAPI
      .duplicates({ customerId: linkedCustomerId, visitDate: form.visitDate, ...(report?.id ? { excludeId: report.id } : {}) })
      .then(({ data }) => { if (live) setDupes(Array.isArray(data) ? data : []) })
      // A failed check must never stand between someone and their report.
      .catch(() => { if (live) setDupes([]) })
    return () => { live = false }
  }, [editing, linkedCustomerId, form.visitDate, report?.id])

  // Drag & drop onto the AI panel. Which kinds are accepted follows the same
  // rules as the buttons: the import path takes a .docx only, the manual path
  // takes photos, editing an existing report takes both.
  const [dragging, setDragging] = useState(false)
  const acceptsDoc = !isManualCreate
  const acceptsPhotos = !isImportCreate

  const takeFiles = (files) => {
    const list = Array.from(files || [])
    if (list.length === 0) return
    const doc = acceptsDoc ? list.find((f) => f.name.toLowerCase().endsWith('.docx')) : null
    const images = acceptsPhotos ? list.filter((f) => f.type.startsWith('image/')) : []
    if (!doc && images.length === 0) { setErr(t.errUnsupportedDrop); return }
    setErr('')
    if (doc) setDocFile(doc)
    if (images.length) setPhotos((prev) => [...prev, ...images])
  }

  const onDrop = (e) => {
    e.preventDefault()
    setDragging(false)
    takeFiles(e.dataTransfer?.files)
  }

  // dragover must be cancelled on every event, otherwise the browser navigates
  // to the dropped file instead of handing it over.
  const onDragOver = (e) => { e.preventDefault(); if (!dragging) setDragging(true) }
  const onDragLeave = (e) => { if (e.currentTarget.contains(e.relatedTarget)) return; setDragging(false) }

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))
  const setContent = (k, v) => commitContent({ ...contentRef.current, [k]: v })
  const setMeta = (k, v) => commitContent({
    ...contentRef.current,
    meta: { ...(contentRef.current.meta || {}), [k]: v },
  })
  const tables = Array.isArray(form.content?.tables) ? form.content.tables : []
  const showingOriginal = form.content?.bodySource === 'original' && form.content?.originalBody
  const hasOriginalFile = (Array.isArray(form.attachments) ? form.attachments : []).some((item) => item?.kind === 'document' && item.storedName)
  const draftTargets = Array.isArray(form.content?.targets) ? form.content.targets : []
  const setTargets = (targets) => commitContent({ ...contentRef.current, targets })
  const setTarget = (index, patch) => {
    const current = Array.isArray(contentRef.current.targets) ? contentRef.current.targets : []
    setTargets(current.map((target, i) => (i === index ? { ...target, ...patch } : target)))
  }
  const addTarget = () => {
    const current = Array.isArray(contentRef.current.targets) ? contentRef.current.targets : []
    setTargets([...current, { title: '', date: null, note: '' }])
  }
  const removeTarget = (index) => {
    const current = Array.isArray(contentRef.current.targets) ? contentRef.current.targets : []
    setTargets(current.filter((_, i) => i !== index))
  }
  const meta = form.content?.meta || {}
  const hasMeta = META_FIELDS.some((mf) => meta[mf.key]) && !(showingOriginal && hasPreservedLetterhead(form.content.originalBody))

  // No matching customer → create one on the spot (name only; enrich later in Customers).
  const createCustomer = async () => {
    const name = custQuery.trim()
    if (!name || creatingCust) return
    setErr(''); setCreatingCust(true)
    try {
      const { data } = await customersAPI.create({ name })
      setCustList((prev) => [data, ...prev])
      setCustomerTouched(true)
      set('customerId', data.id)
      setCustQuery(data.name)
      setCustOpen(false)
    } catch (e) {
      setErr(e.response?.data?.error || t.errCreateCustomerFailed)
    } finally { setCreatingCust(false) }
  }


  const focusRequiredField = (ref) => {
    const el = ref?.current
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const input = el.matches?.('input, textarea, select') ? el : el.querySelector('input, textarea, select')
    if (input && typeof input.focus === 'function') input.focus()
  }

  const generate = async () => {
    if (isImportCreate) {
      if (!docFile) { setErr(t.errNoDocument); return }
    } else if (!form.rawNotes.trim() && photos.length === 0 && !docFile) {
      setErr(t.errNoContentToGenerate); return
    }
    setErr(''); setGenerating(true)
    try {
      const fd = new FormData()
      fd.append('rawNotes', form.rawNotes)
      if (form.customerId) fd.append('customerId', form.customerId)
      if (form.visitDate) fd.append('visitDate', form.visitDate)
      photos.forEach((p) => fd.append('images', p))
      if (docFile) fd.append('document', docFile)
      if (form.attachments?.length) fd.append('existingAttachments', JSON.stringify(form.attachments))
      const { data } = await visitReportsAPI.generate(fd)
      setForm((f) => ({
        ...f,
        // A Word import must not replace a date or title the user already set.
        // Template leftovers such as "Please select type of report" count as unset.
        // Notes-only generate still prefers the date read out of the notes.
        title: data.preserved
          ? chooseImportedTitle({ current: f.title, suggested: data.title })
          : (data.title || f.title),
        visitDate: data.preserved
          ? chooseImportedDate({ existingReport: Boolean(report), touched: dateTouched, current: f.visitDate, suggested: data.visitDate })
          : (data.visitDate || f.visitDate),
        // Auto-link the customer the AI matched — only if none was chosen yet.
        customerId: data.preserved
          ? chooseImportedCustomer({ touched: customerTouched || Boolean(report), currentId: f.customerId, matchedId: data.customerMatch?.id })
          : (f.customerId || data.customerMatch?.id || ''),
        summary: data.preserved ? (data.summary ?? f.summary) : (data.summary || ''),
        content: withLetterheadHeaderMeta(data.content || {}),
        rawNotes: data.rawNotes || f.rawNotes,
        attachments: Array.isArray(data.attachments) ? data.attachments : f.attachments,
      }))
      const warnMissingDate = shouldWarnMissingImportedDate({
        preserved: data.preserved,
        existingReport: Boolean(report),
        touched: dateTouched,
        current: form.visitDate,
        suggested: data.visitDate,
        visitDateUnrecognized: data.visitDateUnrecognized,
      })
      setMissingImportedDate(warnMissingDate)
      if (warnMissingDate) focusRequiredField(visitDateFieldRef)
      contentRef.current = withLetterheadHeaderMeta(data.content || contentRef.current)
      attachmentsRef.current = Array.isArray(data.attachments) ? data.attachments : attachmentsRef.current
      setPhotos([])
      if (photoInputRef.current) photoInputRef.current.value = ''
      if (!form.customerId && data.customerMatch) setCustQuery(data.customerMatch.name)
    } catch (e) {
      setErr(e.response?.data?.error || t.errGenerateFailed)
    } finally { setGenerating(false) }
  }

  // Gather the report's own text (original raw notes + any structured sections) as
  // the source for the summary — the body itself is never modified. Section tags
  // stay in English regardless of the UI toggle (stable input for the AI call).
  const sourceText = () => {
    const c = form.content || {}
    const parts = [form.content?.bodySource === 'original' ? form.content.originalBody : form.rawNotes]
    for (const s of SECTIONS_I18N) if (c[s.key]) parts.push(`${s.en}: ${c[s.key]}`)
    return parts.filter(Boolean).join('\n\n')
  }

  const summarize = async () => {
    const text = sourceText()
    if (!text.trim()) { setErr(t.errNoSummaryContent); return }
    setErr(''); setSummarizing(true)
    try {
      const { data } = await visitReportsAPI.summarize(text)
      const s = data.summary || ''
      set('summary', s)
      // View mode has no save button — persist the summary right away.
      if (!isNew && report?.id && s && !editing) {
        await visitReportsAPI.update(report.id, { summary: s })
      }
    } catch (e) {
      setErr(e.response?.data?.error || t.errSummarizeFailed)
    } finally { setSummarizing(false) }
  }

  const replaceAttachments = (attachments) => {
    const next = Array.isArray(attachments) ? attachments : []
    attachmentsRef.current = next
    setForm((current) => ({ ...current, attachments: next }))
  }

  const setCaption = (photo, caption, { regenerate = false } = {}) => {
    replaceAttachments(applyCaptionChange(attachmentsRef.current, photo.storedName, caption, { regenerate }))
  }

  // Draft only. The report row changes when the user saves the whole report.
  const regenerateCaption = async (photo) => {
    try {
      const { data } = await visitReportsAPI.captionDraft(photo.storedName, { context: sourceText() })
      setCaption(photo, data.caption || '', { regenerate: true })
    } catch (e) {
      setErr(e.response?.data?.error || t.captionFailed)
    }
  }

  const save = async (status) => {
    const message = saveValidationMessage(form, t)
    if (message) {
      setErr(message)
      const { missingDate } = missingSaveFields(form)
      // Visit Date sits at the top of this long form; Title is further down.
      // When both are empty, scroll to the first field the user can fill.
      focusRequiredField(missingDate ? visitDateFieldRef : titleFieldRef)
      return
    }
    // The banner has been on screen the whole time; this is the last stop
    // before a duplicate is actually written.
    if (dupes.length > 0 && !window.confirm(t.dupConfirm)) return
    setErr(''); setSaving(true)
    try {
      const payload = {
        ...form,
        content: contentRef.current,
        attachments: attachmentsRef.current,
        status: status || form.status,
        customerId: linkedCustomerId || null,
      }
      if (isNew) {
        const { data } = await visitReportsAPI.create(payload)
        // Dated targets became calendar reminders server-side — tell the user.
        if (data?.remindersCreated > 0) window.alert(t.remindersCreated(data.remindersCreated))
      } else {
        await visitReportsAPI.update(report.id, payload)
      }
      onSaved()
    } catch (e) {
      setErr(e.response?.data?.error || t.errSaveFailed)
    } finally { setSaving(false) }
  }

  const readOnly = !editing

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-slate-900/40 p-3 sm:p-6" onClick={onClose}>
      <div className="my-4 w-full max-w-2xl rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-bold text-slate-800">
            {isNew ? t.modalTitleNew : (editing ? t.modalTitleEdit : t.modalTitleView)}
          </h2>
          <div className="flex items-center gap-2">
            {!isNew && report?.status && <Badge tone={report.status === 'FINAL' ? 'green' : 'amber'}>{report.status === 'FINAL' ? t.statusFinal : t.statusDraft}</Badge>}
            {!isNew && canEdit && !editing && <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>{t.edit}</Button>}
            <button onClick={onClose} aria-label={t.close} className="text-slate-400 hover:text-slate-700">
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
        </div>

        <div className="max-h-[75vh] space-y-4 overflow-y-auto px-5 py-4">
          {/* ── Read view: flat, article-style layout (no nested inputs) ── */}
          {!editing && (
            <div className="space-y-5">
              <div>
                <h3 className="text-lg font-bold leading-snug text-slate-900">{displayTitle(form.title)}</h3>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                  <span>📅 {form.visitDate}</span>
                  {(report?.customer?.name || custQuery) && <span>🤝 {report?.customer?.name || custQuery}</span>}
                  {report?.author?.name && <span>✍️ {report.author.name}</span>}
                </div>
              </div>

              {/* Summary + on-demand AI summarize (view mode, per user preference) */}
              <div className="rounded-xl border border-brand-100 bg-brand-50/60 p-4">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wide text-brand-800">{t.summary}</span>
                  {canEdit && (
                    <Button size="sm" variant="secondary" onClick={summarize} disabled={summarizing}>
                      {summarizing ? t.summarizing : t.aiSummarize}
                    </Button>
                  )}
                </div>
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{form.summary || '—'}</p>
              </div>

              {/* Report header meta as a flat definition grid */}
              {hasMeta && (
                <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 rounded-xl border border-slate-100 bg-slate-50/60 p-4 sm:grid-cols-2">
                  {META_FIELDS.filter((mf) => meta[mf.key]).map((mf) => (
                    <div key={mf.key} className="min-w-0">
                      <dt className="text-[11px] font-semibold text-slate-400">{mf.label}</dt>
                      <dd className="break-words text-sm text-slate-700">{meta[mf.key]}</dd>
                    </div>
                  ))}
                </dl>
              )}

              {showingOriginal ? (
                <section>
                  <h4 className="mb-1 border-l-2 border-brand-400 pl-2 text-xs font-bold text-slate-500">{t.originalReport}</h4>
                  <p className="mb-2 text-xs leading-relaxed text-slate-500">{t.originalReportNote}</p>
                  <OriginalBody
                    markdown={form.content.originalBody}
                    photos={form.attachments}
                    reportId={report?.id}
                    draft
                    lang={lang}
                  />
                </section>
              ) : SECTIONS.filter((s) => form.content?.[s.key]).map((s) => (
                <section key={s.key}>
                  <h4 className="mb-1 border-l-2 border-brand-400 pl-2 text-xs font-bold text-slate-500">{s.label}</h4>
                  <SectionBody sectionKey={s.key} text={form.content[s.key]} />
                </section>
              ))}
              {draftTargets.length > 0 && (
                <section>
                  <h4 className="mb-1 border-l-2 border-rose-400 pl-2 text-xs font-bold text-slate-500">⏰ {t.targetsTitle}</h4>
                  <ul className="space-y-1.5">
                    {draftTargets.map((tg, i) => (
                      <li key={i} className="text-sm leading-relaxed text-slate-700">
                        <span className="mr-2 text-xs font-bold text-rose-600">{tg.date || t.targetNoDate}</span>
                        {tg.title}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {!form.summary && !showingOriginal && SECTIONS.every((s) => !form.content?.[s.key]) && (
                <p className="py-6 text-center text-sm text-slate-400">{t.noContent}</p>
              )}
            </div>
          )}

          {editing && (<>
          {/* Meta */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label ref={visitDateFieldRef} className="text-xs font-semibold text-slate-600">
              {t.visitDate}
              <Input type="date" value={form.visitDate} disabled={readOnly} onChange={(e) => { setDateTouched(true); set('visitDate', e.target.value) }} className="mt-1 min-w-0 max-w-full appearance-none" />
            </label>
            <div className="text-xs font-semibold text-slate-600">
              <div className="flex items-center justify-between">
                <span>{t.customer}</span>
                {custQuery.trim() && (
                  form.customerId
                    ? <span className="text-[10px] font-bold text-emerald-600">{t.linked}</span>
                    : <span className="text-[10px] font-normal text-amber-600">{t.notLinked}</span>
                )}
              </div>
              <div className="relative mt-1">
                <Input
                  value={custQuery}
                  disabled={readOnly}
                  placeholder={t.searchCustomerPlaceholder}
                  className="truncate pr-9"
                  onChange={(e) => { setCustomerTouched(true); setCustQuery(e.target.value); set('customerId', ''); setCustOpen(true) }}
                  onFocus={() => setCustOpen(true)}
                  onBlur={() => setTimeout(() => setCustOpen(false), 150)}
                />
                {form.customerId && (
                  <button type="button" onClick={() => { setCustomerTouched(true); set('customerId', ''); setCustQuery('') }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600" aria-label={t.clear}>✕</button>
                )}
                {custOpen && !readOnly && custQuery.trim() && (
                  <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg">
                    {custMatches.map((c) => (
                      <li key={c.id}>
                        <button type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => { setCustomerTouched(true); set('customerId', c.id); setCustQuery(c.name); setCustOpen(false) }}
                          className="block w-full truncate px-3 py-2 text-left text-sm text-slate-700 hover:bg-brand-50">
                          {c.name}
                        </button>
                      </li>
                    ))}
                    {/* No exact match → offer to create the customer on the spot */}
                    {!exactMatch && (
                      <li className="border-t border-slate-100">
                        <button type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={createCustomer} disabled={creatingCust}
                          className="block w-full truncate px-3 py-2 text-left text-sm font-semibold text-brand-600 hover:bg-brand-50 disabled:opacity-50">
                          {creatingCust ? t.creating : t.createCustomer(custQuery.trim())}
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </div>
            </div>
          </div>

          {missingImportedDate && !form.visitDate && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900">
              {t.importDateUnrecognized}
            </div>
          )}

          {dupes.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
              <p className="font-bold">⚠ {t.dupWarnTitle(dupes.length)}</p>
              <ul className="mt-1.5 space-y-1">
                {dupes.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-semibold">{d.title}</span>
                    <span className="text-amber-700">
                      {d.author?.name || t.authorFallback} · {d.status === 'FINAL' ? t.statusFinal : t.statusDraft}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-1.5 text-amber-700">{t.dupWarnHint}</p>
            </div>
          )}

          {/* Input + AI generate (create/edit only) */}
          {editing && (
            <div
              onDrop={onDrop}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              className={`rounded-xl border p-3 transition ${
                dragging ? 'border-2 border-dashed border-brand-400 bg-brand-50' : 'border-slate-200 bg-slate-50'
              }`}
            >
              <div className="mb-1 text-xs font-bold text-slate-500">
                {isImportCreate ? t.aiSectionTitleImport : t.aiSectionTitle}
              </div>
              {/* Own line under the title: as a trailing fragment of the heading
                  it read like part of it, and it is an instruction of its own. */}
              <div className={`mb-2 text-xs font-medium ${dragging ? 'text-brand-600' : 'text-slate-400'}`}>
                {dragging ? t.dropActive : (acceptsPhotos && acceptsDoc ? t.dropHintDocPhoto : acceptsDoc ? t.dropHintDoc : t.dropHintPhoto)}
              </div>
              {!isImportCreate && (
                <Textarea rows={4} value={form.rawNotes} onChange={(e) => set('rawNotes', e.target.value)}
                  placeholder={t.notesPlaceholder} />
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {!isImportCreate && (
                  <label className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                    {t.addPhoto}
                    <input ref={photoInputRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { setPhotos([...photos, ...Array.from(e.target.files || [])]); e.target.value = '' }} />
                  </label>
                )}
                {/* Word upload: only in the "import" create path, or when editing an existing report. */}
                {!isManualCreate && (
                  <label className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                    {t.addWordDoc}
                    <input type="file" accept=".docx" className="hidden"
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) setDocFile(f); e.target.value = '' }} />
                  </label>
                )}
                {photos.length > 0 && <span className="text-xs text-slate-500">{t.photoCount(photos.length)}</span>}
                {docFile && (
                  <span className="flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-700">
                    📄 {docFile.name.length > 24 ? docFile.name.slice(0, 24) + '…' : docFile.name}
                    <button type="button" onClick={() => setDocFile(null)} className="text-brand-400 hover:text-rose-500">✕</button>
                  </span>
                )}
                <Button size="sm" onClick={generate} disabled={generating} className="ml-auto">
                  {generating ? t.aiGenerating : t.aiGenerate}
                </Button>
              </div>
            </div>
          )}

          {/* Title + summary */}
          <label ref={titleFieldRef} className="block text-xs font-semibold text-slate-600">
            {t.title}
            <Input value={form.title} disabled={readOnly} onChange={(e) => set('title', e.target.value)} className="mt-1" />
          </label>
          <label className="block text-xs font-semibold text-slate-600">
            {t.summary}
            <Textarea rows={3} value={form.summary || ''} disabled={readOnly} onChange={(e) => set('summary', e.target.value)} className="mt-1" />
          </label>

          {/* Report header (meta) — shown when editing, or when any field is filled */}
          {(editing || hasMeta) && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
              <div className="mb-2 text-xs font-bold text-slate-500">{t.reportHeader}</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {META_FIELDS.map((mf) => (
                  (editing || meta[mf.key]) && (
                    <label key={mf.key} className="block text-xs font-semibold text-slate-600">
                      {mf.label}
                      <Input value={meta[mf.key] || ''} disabled={readOnly}
                        onChange={(e) => setMeta(mf.key, e.target.value)} className="mt-1"
                        placeholder={readOnly ? '—' : ''} />
                    </label>
                  )
                ))}
              </div>
            </div>
          )}

          {showingOriginal ? (
            <div className="space-y-3">
              {warningMessages(form.content.extractionWarnings, t, { hasOriginalFile }).length > 0 && (
                <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
                  {warningMessages(form.content.extractionWarnings, t, { hasOriginalFile }).map((line) => <p key={line}>{line}</p>)}
                </div>
              )}
              <label className="block text-xs font-semibold text-slate-600">
                {t.originalReport}
                <Textarea rows={12} value={form.content.originalBody || ''} onChange={(e) => setContent('originalBody', e.target.value)} className="mt-1 text-sm leading-relaxed" />
              </label>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs leading-relaxed text-slate-500">{t.targetsSeparate}</p>
                <button type="button" onClick={addTarget} className="shrink-0 rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-700">{t.addTarget}</button>
              </div>
              {draftTargets.map((tg, i) => (
                <div key={i} className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 p-2 sm:grid-cols-3">
                  <label className="text-xs font-semibold text-slate-600 sm:col-span-2">
                    {t.targetTitle}
                    <Input value={tg.title || ''} onChange={(e) => setTarget(i, { title: e.target.value })} className="mt-1" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600">
                    {t.targetDate}
                    <Input type="date" value={tg.date || ''} onChange={(e) => setTarget(i, { date: e.target.value || null })} className="mt-1" />
                  </label>
                  <label className="text-xs font-semibold text-slate-600 sm:col-span-3">
                    {t.targetNote}
                    <Input value={tg.note || ''} onChange={(e) => setTarget(i, { note: e.target.value })} className="mt-1" />
                  </label>
                  <button type="button" onClick={() => removeTarget(i)} className="text-left text-xs font-semibold text-slate-500 sm:col-span-3">{t.removeTarget}</button>
                </div>
              ))}
            </div>
          ) : (
          <div className="grid grid-cols-1 gap-3">
            {SECTIONS.map((s) => (
              <label key={s.key} className="block text-xs font-semibold text-slate-600">
                {s.label}
                <Textarea rows={2} value={form.content?.[s.key] || ''} disabled={readOnly}
                  onChange={(e) => setContent(s.key, e.target.value)} className="mt-1"
                  placeholder={readOnly ? '—' : ''} />
              </label>
            ))}
          </div>
          )}
          </>)}

          {/* Structured tables (AI-extracted, read-only) */}
          {!showingOriginal && tables.length > 0 && (
            <div className="space-y-3">
              {tables.map((t2, ti) => (
                <div key={ti}>
                  {t2.title && <div className="mb-1 text-xs font-bold text-slate-600">{t2.title}</div>}
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50">
                          {(t2.columns || []).map((col, ci) => (
                            <th key={ci} className="whitespace-nowrap border-b border-slate-200 px-2.5 py-1.5 text-left font-semibold text-slate-600">{col}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {(t2.rows || []).map((row, ri) => (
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

          <ReportPhotos
            compact
            draft
            lang={lang}
            photos={(showingOriginal && !editing)
              ? leftoverPhotos(form.content.originalBody, form.attachments)
              : form.attachments}
            editable={editing && canEdit}
            onCaptionChange={(photo, caption) => setCaption(photo, caption)}
            onRegenerate={editing && canEdit ? regenerateCaption : undefined}
          />

          {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
        </div>

        {/* Footer */}
        {editing && (
          <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-3">
            <Button variant="ghost" onClick={onClose}>{t.cancel}</Button>
            <Button variant="secondary" onClick={() => save('DRAFT')} disabled={saving}>{saving ? t.saving : t.saveDraft}</Button>
            <Button onClick={() => save('FINAL')} disabled={saving}>{saving ? t.saving : t.saveFinal}</Button>
          </div>
        )}
      </div>
    </div>
  )
}
