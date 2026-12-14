import { useEffect, useRef, useState } from 'react';
import { contractsAPI } from '../api/api';
import { Button, Card } from './ui';
import { COMPARE_STRINGS, useContractsLang } from '../i18n/contractCompare';

const ACCEPT = '.docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function fileOk(file) {
  const name = String(file?.name || '').toLowerCase();
  return name.endsWith('.docx') || name.endsWith('.pdf');
}

function phaseText(t, status) {
  const phase = status?.phase || 'extract';
  const label = t.phases[phase] || t.phases.extract;
  if (phase === 'model' && status.run > 1) return `${label} (${t.continuation} ${status.run})`;
  return label;
}

function elapsed(startedAt) {
  if (!startedAt) return '';
  const sec = Math.max(0, Math.round((Date.now() - new Date(startedAt).getTime()) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}

export function ContractCompareView({
  t,
  lang,
  onLang,
  open,
  onToggle,
  fileA,
  fileB,
  onPick,
  onStart,
  onReset,
  status,
  error,
  busy,
  onDownload,
  nowLabel,
}) {
  const running = status?.status === 'running' || busy;
  const done = status?.status === 'done';
  const showForm = open || running || done || error;

  return (
    <Card className="mb-4 overflow-hidden p-0">
      <div className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-3 sm:px-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold text-slate-800">{t.title}</div>
          <p className="text-xs leading-snug text-slate-500">{t.subtitle}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex overflow-hidden rounded-full border border-slate-200 bg-white text-[11px] font-semibold">
            {[{ k: 'en', l: 'EN' }, { k: 'zh', l: '中文' }].map((option) => (
              <button
                key={option.k}
                type="button"
                onClick={() => onLang(option.k)}
                className={lang === option.k ? 'bg-brand-600 px-2.5 py-1 text-white' : 'px-2.5 py-1 text-slate-500 hover:bg-slate-50'}
              >
                {option.l}
              </button>
            ))}
          </div>
          {!running && (
            <Button type="button" size="sm" variant={showForm ? 'secondary' : 'primary'} onClick={onToggle}>
              {showForm ? t.close : t.open}
            </Button>
          )}
        </div>
      </div>

      {showForm && (
        <div className="min-w-0 border-t border-slate-100 px-3 py-3 sm:px-4">
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <FileSlot label={t.fileA} hint={t.hint} choose={t.choose} name={fileA?.name} onPick={(file) => onPick('a', file)} disabled={running} />
            <FileSlot label={t.fileB} hint={t.hint} choose={t.choose} name={fileB?.name} onPick={(file) => onPick('b', file)} disabled={running} />
          </div>

          {error && (
            <p role="alert" className="mt-3 break-words rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>
          )}

          {(running || (status && status.status !== 'error')) && status && (
            <div className="mt-3 min-w-0">
              <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                <span className="min-w-0 truncate">{phaseText(t, status)}</span>
                <span className="shrink-0 tabular-nums">{nowLabel || elapsed(status.startedAt)}</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={status.percent || 0} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${Math.max(4, Math.min(100, status.percent || 0))}%` }} />
              </div>
              {running && <p className="mt-1 text-[11px] leading-snug text-slate-400">{t.stillWorking}</p>}
            </div>
          )}

          {done && status.files && (
            <p className="mt-3 min-w-0 truncate text-[11px] text-slate-500">
              {status.files.earlier?.contractNo || status.files.earlier?.filename}
              {` ${t.vs} `}
              {status.files.later?.contractNo || status.files.later?.filename}
              {status.commentCount > 0 ? ` · ${t.comments} ${status.commentCount}` : ''}
            </p>
          )}
          {done && status.pdfError && (
            <p className="mt-2 break-words text-[11px] text-amber-700">{t.pdfFailed}</p>
          )}

          <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
            {!done && !running && (
              <Button type="button" size="sm" onClick={onStart} disabled={!fileA || !fileB}>
                {busy ? t.starting : t.start}
              </Button>
            )}
            {done && status.downloads?.docx && (
              <Button type="button" size="sm" onClick={() => onDownload('docx')}>{t.downloadDocx}</Button>
            )}
            {done && status.downloads?.pdf && (
              <Button type="button" size="sm" variant="secondary" onClick={() => onDownload('pdf')}>{t.downloadPdf}</Button>
            )}
            {(done || status?.status === 'error') && !running && (
              <button type="button" onClick={onReset} className="text-xs font-semibold text-slate-400 transition hover:text-slate-600">
                {t.newComparison}
              </button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

function FileSlot({ label, hint, choose, name, onPick, disabled }) {
  const ref = useRef(null);
  return (
    <div className="min-w-0">
      <div className="mb-1 text-xs font-semibold text-slate-600">{label}</div>
      <input
        ref={ref}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        disabled={disabled}
        onChange={(e) => {
          const file = e.target.files?.[0] || null;
          onPick(file);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => ref.current?.click()}
        className="flex w-full min-w-0 items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-left transition hover:border-brand-300 hover:bg-white disabled:opacity-60"
      >
        <span className="shrink-0 text-xs font-semibold text-brand-700">{choose}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-slate-600">{name || hint}</span>
      </button>
    </div>
  );
}

export default function ContractCompare({ token, team }) {
  const [lang, setLang] = useContractsLang();
  const t = COMPARE_STRINGS[lang] || COMPARE_STRINGS.en;
  const [open, setOpen] = useState(false);
  const [fileA, setFileA] = useState(null);
  const [fileB, setFileB] = useState(null);
  const [jobId, setJobId] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setOpen(false);
    setFileA(null);
    setFileB(null);
    setJobId(null);
    setStatus(null);
    setError('');
    setBusy(false);
  }, [team]);

  useEffect(() => {
    if (status?.status !== 'running') return undefined;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [status?.status]);

  useEffect(() => {
    if (!jobId || !token) return undefined;
    let stop = false;
    let timer;
    async function poll() {
      try {
        const { data } = await contractsAPI.compareStatus(jobId, token);
        if (stop) return;
        setStatus(data);
        if (data.status === 'running') timer = setTimeout(poll, 2000);
        else if (data.status === 'error') setError(data.offline ? t.offline : (data.error || t.failed));
      } catch (e) {
        if (stop) return;
        if (e.response?.status === 401) setError(t.failed);
        else timer = setTimeout(poll, 3000);
      }
    }
    poll();
    return () => { stop = true; clearTimeout(timer); };
  }, [jobId, token, t.offline, t.failed]);

  function onPick(which, file) {
    setError('');
    if (file && !fileOk(file)) {
      setError(t.typeError);
      return;
    }
    if (which === 'a') setFileA(file);
    else setFileB(file);
  }

  async function onStart() {
    if (!fileA || !fileB) {
      setError(t.needBoth);
      return;
    }
    setBusy(true);
    setError('');
    setStatus({ status: 'running', phase: 'extract', percent: 5, startedAt: new Date().toISOString(), run: 1 });
    try {
      const body = new FormData();
      body.append('fileA', fileA);
      body.append('fileB', fileB);
      const { data } = await contractsAPI.compareStart(body, token);
      setJobId(data.id);
      setStatus(data);
    } catch (e) {
      setStatus(null);
      const offline = e.response?.status === 503 && e.response.data?.offline;
      setError(offline ? t.offline : (e.response?.data?.error || t.failed));
    } finally {
      setBusy(false);
    }
  }

  async function onDownload(format) {
    try {
      const res = await contractsAPI.compareDownload(jobId, format, token);
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = format === 'pdf' ? 'contract-comparison-report.pdf' : 'contract-comparison-report.docx';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError(t.failed);
    }
  }

  return (
    <ContractCompareView
      t={t}
      lang={lang}
      onLang={setLang}
      open={open}
      onToggle={() => setOpen((v) => !v)}
      fileA={fileA}
      fileB={fileB}
      onPick={onPick}
      onStart={onStart}
      onReset={() => { setJobId(null); setStatus(null); setError(''); setFileA(null); setFileB(null); setOpen(true); }}
      status={status}
      error={error}
      busy={busy}
      onDownload={onDownload}
      nowLabel={tick >= 0 && status?.startedAt ? elapsed(status.startedAt) : ''}
    />
  );
}
