import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { contractCompareAPI } from '../api/api';
import { COMPARE_STRINGS, useContractsLang } from '../i18n/contractCompare';
import {
  compareDropMessage,
  handleCompareSlotDrop,
  isCompareFile,
  snapshotCompareFile,
} from '../utils/compareDrop';
import { Button, Card } from './ui';

const ACCEPT = '.docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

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
  onDashboard,
  fileA,
  fileB,
  onPick,
  onDropped,
  onOver,
  overSlot,
  onStart,
  onReset,
  status,
  error,
  note,
  busy,
  onDownload,
  nowLabel,
}) {
  const running = status?.status === 'running' || busy;
  const done = status?.status === 'done';

  return (
    <div className="min-h-screen overflow-x-hidden bg-slate-50">
      <div className="mx-auto min-w-0 max-w-3xl px-3 py-4 sm:px-4 sm:py-6">
        <header className="mb-3 flex min-w-0 flex-col gap-2 sm:mb-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-brand-600">{t.eyebrow}</p>
            <h1 className="truncate text-xl font-bold text-slate-800 sm:text-2xl">{t.title}</h1>
            <p className="break-words text-xs leading-snug text-slate-500">{t.subtitle}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <div className="flex overflow-hidden rounded-full border border-slate-200 bg-white text-xs font-semibold shadow-sm">
              {[{ k: 'en', l: 'EN' }, { k: 'zh', l: '中文' }].map((option) => (
                <button
                  key={option.k}
                  type="button"
                  onClick={() => onLang(option.k)}
                  className={lang === option.k ? 'bg-brand-600 px-3 py-1.5 text-white' : 'px-3 py-1.5 text-slate-500 hover:bg-slate-50'}
                >
                  {option.l}
                </button>
              ))}
            </div>
            <Button type="button" variant="secondary" size="sm" onClick={onDashboard}>{t.dashboard}</Button>
          </div>
        </header>

        <Card className="min-w-0 overflow-hidden p-3 sm:p-4">
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <FileSlot
              slot="a"
              label={t.fileA}
              idle={t.dropIdle}
              active={t.dropActive}
              replaceHint={t.replaceHint}
              name={fileA?.name}
              disabled={running}
              over={overSlot === 'a'}
              onOver={onOver}
              onPick={onPick}
              onDropped={onDropped}
            />
            <FileSlot
              slot="b"
              label={t.fileB}
              idle={t.dropIdle}
              active={t.dropActive}
              replaceHint={t.replaceHint}
              name={fileB?.name}
              disabled={running}
              over={overSlot === 'b'}
              onOver={onOver}
              onPick={onPick}
              onDropped={onDropped}
            />
          </div>

          {error && (
            <p role="alert" className="mt-3 break-words rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>
          )}
          {note && !error && (
            <p role="status" className="mt-3 break-words rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">{note}</p>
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
        </Card>
      </div>
    </div>
  );
}

function FileSlot({
  slot,
  label,
  idle,
  active,
  replaceHint,
  name,
  disabled,
  over,
  onOver,
  onPick,
  onDropped,
}) {
  const ref = useRef(null);
  const depth = useRef(0);
  const open = () => { if (!disabled) ref.current?.click(); };

  return (
    <div className="min-w-0">
      <div className="mb-1 text-xs font-semibold text-slate-600">{label}</div>
      <div
        data-drop-slot={slot}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled ? true : undefined}
        aria-label={`${label}. ${idle}`}
        onClick={open}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            open();
          }
        }}
        onDragEnter={(event) => {
          event.preventDefault();
          event.stopPropagation();
          depth.current += 1;
          if (!disabled) onOver?.(slot, true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer) event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
        }}
        onDragLeave={(event) => {
          event.preventDefault();
          event.stopPropagation();
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) onOver?.(slot, false);
        }}
        onDrop={(event) => {
          depth.current = 0;
          handleCompareSlotDrop(event, { slot, disabled, onOver, onAccept: onDropped });
        }}
        className={`flex min-h-16 w-full min-w-0 cursor-pointer flex-col justify-center rounded-xl border-2 border-dashed px-3 py-3 text-left transition ${
          over
            ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-100'
            : 'border-slate-300 bg-slate-50 hover:border-brand-300 hover:bg-white'
        } ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}
      >
        <input
          ref={ref}
          type="file"
          accept={ACCEPT}
          disabled={disabled}
          aria-hidden="true"
          tabIndex={-1}
          className="sr-only"
          onClick={(event) => { event.stopPropagation(); event.currentTarget.value = ''; }}
          onChange={(event) => {
            const file = event.target.files?.[0] || null;
            if (file) onPick?.(slot, file);
          }}
        />
        {over ? (
          <span className="text-xs font-semibold text-brand-700">{active}</span>
        ) : name ? (
          <>
            <span className="truncate text-xs font-semibold text-slate-800" title={name}>{name}</span>
            <span className="mt-0.5 break-words text-[11px] leading-snug text-slate-500">{replaceHint}</span>
          </>
        ) : (
          <span className="break-words text-xs leading-snug text-slate-600">{idle}</span>
        )}
      </div>
    </div>
  );
}

export default function ContractComparePage() {
  const navigate = useNavigate();
  const [lang, setLang] = useContractsLang();
  const t = COMPARE_STRINGS[lang] || COMPARE_STRINGS.en;
  const [fileA, setFileA] = useState(null);
  const [fileB, setFileB] = useState(null);
  const [overSlot, setOverSlot] = useState(null);
  const [jobId, setJobId] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const swallow = (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', swallow);
    window.addEventListener('drop', swallow);
    return () => {
      window.removeEventListener('dragover', swallow);
      window.removeEventListener('drop', swallow);
    };
  }, []);

  useEffect(() => {
    if (status?.status !== 'running') return undefined;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [status?.status]);

  useEffect(() => {
    if (!jobId) return undefined;
    let stop = false;
    let timer;
    async function poll() {
      try {
        const { data } = await contractCompareAPI.status(jobId);
        if (stop) return;
        setStatus(data);
        if (data.status === 'running') timer = setTimeout(poll, 2000);
        else if (data.status === 'error') setError(data.offline ? t.offline : (data.error || t.failed));
      } catch (e) {
        if (stop) return;
        if (e.response?.status === 401 || e.response?.status === 403) setError(t.failed);
        else timer = setTimeout(poll, 3000);
      }
    }
    poll();
    return () => { stop = true; clearTimeout(timer); };
  }, [jobId, t.offline, t.failed]);

  async function takeFile(slot, file, extra = 0) {
    if (!file || !isCompareFile(file)) {
      setNote('');
      setError(file?.name ? `${file.name} — ${t.typeError}` : t.typeError);
      return;
    }
    setError('');
    setNote(extra > 1 ? t.dropKept(extra, file.name) : '');
    let stored = file;
    try {
      stored = await snapshotCompareFile(file);
    } catch {
      setNote('');
      setError(t.readError);
      return;
    }
    if (slot === 'a') setFileA(stored);
    else setFileB(stored);
  }

  function onDropped(slot, decision) {
    const message = compareDropMessage(decision, t);
    if (!decision.ok) {
      setNote(message.note);
      setError(message.error);
      return;
    }
    takeFile(slot, decision.file, decision.extra);
  }

  async function onStart() {
    if (!fileA || !fileB) {
      setError(t.needBoth);
      return;
    }
    setBusy(true);
    setError('');
    setNote('');
    setStatus({ status: 'running', phase: 'extract', percent: 5, startedAt: new Date().toISOString(), run: 1 });
    try {
      const body = new FormData();
      body.append('fileA', fileA);
      body.append('fileB', fileB);
      const { data } = await contractCompareAPI.start(body);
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
      const res = await contractCompareAPI.download(jobId, format);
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
      onDashboard={() => navigate('/')}
      fileA={fileA}
      fileB={fileB}
      onPick={(slot, file) => { takeFile(slot, file, 0); }}
      onDropped={onDropped}
      onOver={(slot, active) => setOverSlot(active ? slot : null)}
      overSlot={overSlot}
      onStart={onStart}
      onReset={() => {
        setJobId(null);
        setStatus(null);
        setError('');
        setNote('');
        setFileA(null);
        setFileB(null);
      }}
      status={status}
      error={error}
      note={note}
      busy={busy}
      onDownload={onDownload}
      nowLabel={tick >= 0 && status?.startedAt ? elapsed(status.startedAt) : ''}
    />
  );
}
