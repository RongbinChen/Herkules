import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { libraryAPI } from '../api/api';
import { Button, Input } from './ui';
import { FILES_STRINGS, libraryErrorText, useFilesLang } from '../i18n/files';
import {
  formatBytes,
  isAllowedLibraryFile,
  libraryAcceptAttr,
  libraryExtname,
  MAX_LIBRARY_BYTES,
  parseNodeId,
  proposedLibraryName,
  SHARE_DAY_CHOICES,
} from '../../../shared/fileLibrary.js';
import {
  classifyAndCopy,
  collectDrop,
  consumePicker,
  describeLibraryProgress,
  folderIdFromDropTarget,
  isFileDrag,
  settleUpload,
} from '../utils/libraryUpload.js';

function fmtTime(iso, lang) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function shareUrl(path) {
  if (!path) return '';
  if (typeof window === 'undefined') return path;
  return `${window.location.origin}${path}`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    window.prompt(text, text);
    return false;
  }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const cx = (...parts) => parts.filter(Boolean).join(' ');

function ToolbarButton({ primary, disabled, onClick, children }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold',
        'disabled:pointer-events-none disabled:opacity-40',
        primary
          ? 'bg-brand-600 text-white shadow-sm hover:bg-brand-700'
          : 'border border-slate-200 bg-white text-slate-700 shadow-sm hover:bg-slate-50',
      )}
    >
      {children}
    </button>
  );
}

function DialogFrame({ title, onClose, closeLabel, children }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center">
      <button type="button" className="absolute inset-0 bg-slate-900/30" aria-label={closeLabel} onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative max-h-[85vh] w-full min-w-0 max-w-md overflow-y-auto overflow-x-hidden rounded-2xl bg-white p-4 shadow-xl"
      >
        <div className="mb-3 flex min-w-0 items-start justify-between gap-3">
          <h2 className="min-w-0 break-words text-sm font-bold text-slate-800">{title}</h2>
          <button type="button" onClick={onClose} className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100">
            {closeLabel}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ExpiryPicker({ days, onDays, t }) {
  return (
    <div className="mb-3 min-w-0">
      <p className="mb-1.5 text-xs font-semibold text-slate-600">{t.chooseExpiry}</p>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t.chooseExpiry}>
        {SHARE_DAY_CHOICES.map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={days === n}
            onClick={() => onDays(n)}
            className={cx(
              'rounded-full px-3 py-1 text-xs font-semibold',
              days === n ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
            )}
          >
            {t[`days${n}`]}
          </button>
        ))}
      </div>
    </div>
  );
}

function shareStatusLine(link, t, lang) {
  const when = fmtTime(link.expiresAt, lang);
  if (link.state === 'revoked') {
    return link.revokedAt ? `${t.revoked} · ${fmtTime(link.revokedAt, lang)}` : t.revoked;
  }
  if (link.state === 'expired') return `${t.linkExpired} · ${t.expiredOn(when)}`;
  return `${t.linkValid} · ${t.validUntil(when)}`;
}

function ShareDialog({ node, lang, t, onClose }) {
  const [links, setLinks] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(null);
  const [days, setDays] = useState(7);

  const load = () => libraryAPI.shares(node.id)
    .then((res) => setLinks(res.data.links || []))
    .catch((error) => setErr(libraryErrorText(error, t)));

  useEffect(() => { load(); }, [node.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function create() {
    setBusy(true);
    setErr('');
    try {
      await libraryAPI.createShare(node.id, days);
      await load();
    } catch (error) {
      setErr(libraryErrorText(error, t));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id) {
    setBusy(true);
    setErr('');
    try {
      await libraryAPI.revokeShare(id);
      await load();
    } catch (error) {
      setErr(libraryErrorText(error, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogFrame title={t.shareManage} onClose={onClose} closeLabel={t.close}>
      <p className="mb-2 break-words text-sm font-medium text-slate-800">{node.name}</p>
      <p className="mb-3 text-xs leading-snug text-slate-500">{t.shareNote}</p>
      {err && <p role="alert" className="mb-2 text-xs text-brand-700">{err}</p>}
      <ul className="mb-3 space-y-2">
        {links.length === 0 && <li className="text-xs text-slate-400">{t.noLinks}</li>}
        {links.map((link) => {
          const url = shareUrl(link.path);
          const active = link.state === 'active';
          return (
            <li key={link.id} className="min-w-0 rounded-xl border border-slate-200 p-2">
              <p className={cx('text-xs font-semibold', active ? 'text-emerald-700' : 'text-slate-500')}>
                {shareStatusLine(link, t, lang)}
              </p>
              {active && (
                <>
                  <input readOnly value={url} onFocus={(e) => e.target.select()} className="mb-2 mt-2 w-full min-w-0 rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-600" />
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      className="rounded-lg bg-brand-600 px-2.5 py-1 text-xs font-semibold text-white"
                      onClick={async () => { await copyText(url); setCopied(link.id); }}
                    >
                      {copied === link.id ? t.copied : t.copyLink}
                    </button>
                    <button type="button" disabled={busy} className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600" onClick={() => revoke(link.id)}>
                      {t.revoke}
                    </button>
                  </div>
                </>
              )}
              <p className="mt-1 truncate text-[11px] text-slate-400">{link.createdBy?.name || '—'}</p>
            </li>
          );
        })}
      </ul>
      <ExpiryPicker days={days} onDays={setDays} t={t} />
      <Button size="sm" disabled={busy} onClick={create}>{t.newLink}</Button>
    </DialogFrame>
  );
}

function BulkShareDialog({ nodes, lang, t, onClose }) {
  const [days, setDays] = useState(7);
  const [links, setLinks] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function create() {
    setBusy(true);
    setErr('');
    const made = [];
    for (const file of nodes) {
      try {
        const { data } = await libraryAPI.createShare(file.id, days);
        made.push({ ...data, name: file.name });
      } catch (error) {
        setErr(libraryErrorText(error, t));
      }
    }
    if (made.length) setLinks(made);
    setBusy(false);
  }

  return (
    <DialogFrame title={t.share} onClose={onClose} closeLabel={t.close}>
      <p className="mb-3 text-xs leading-snug text-slate-500">{t.shareNote}</p>
      {err && <p role="alert" className="mb-2 text-xs text-brand-700">{err}</p>}
      {!links && (
        <>
          <ExpiryPicker days={days} onDays={setDays} t={t} />
          <Button size="sm" disabled={busy} onClick={create}>{t.newLink}</Button>
        </>
      )}
      {links && (
        <ul className="space-y-2">
          {links.map((link) => (
            <li key={link.id} className="min-w-0">
              <p className="truncate text-sm font-medium text-slate-800">{link.name}</p>
              <p className="text-xs text-emerald-700">{shareStatusLine(link, t, lang)}</p>
              {link.path && (
                <input readOnly value={shareUrl(link.path)} onFocus={(event) => event.target.select()} className="mt-1 w-full min-w-0 rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-600" />
              )}
            </li>
          ))}
        </ul>
      )}
    </DialogFrame>
  );
}

function MoveDialog({ ids, t, onClose, onDone, onError }) {
  const [folderId, setFolderId] = useState(null);
  const [crumb, setCrumb] = useState([]);
  const [folders, setFolders] = useState([]);
  const [busy, setBusy] = useState(false);

  async function load(id) {
    const { data } = await libraryAPI.list(id);
    setFolderId(data.parent?.id ?? null);
    setCrumb(data.breadcrumb || []);
    const blocked = new Set(ids);
    setFolders((data.nodes || []).filter((node) => node.kind === 'FOLDER' && !blocked.has(node.id)));
  }

  useEffect(() => { load(null).catch((error) => onError(libraryErrorText(error, t))); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function commit() {
    setBusy(true);
    try {
      for (const id of ids) await libraryAPI.move(id, folderId);
      onDone();
    } catch (error) {
      onError(libraryErrorText(error, t));
      setBusy(false);
    }
  }

  return (
    <DialogFrame title={t.move} onClose={onClose} closeLabel={t.close}>
      <div className="mb-2 flex min-w-0 flex-wrap items-center gap-1 text-xs text-slate-500">
        <button type="button" className="shrink-0 font-semibold text-brand-700" onClick={() => load(null)}>{t.root}</button>
        {crumb.map((crumbItem) => (
          <button key={crumbItem.id} type="button" className="max-w-[10rem] truncate font-semibold text-brand-700" onClick={() => load(crumbItem.id)}>
            / {crumbItem.name}
          </button>
        ))}
      </div>
      <ul className="mb-3 max-h-48 overflow-y-auto overflow-x-hidden rounded-xl border border-slate-200">
        {folderId != null && (
          <li>
            <button type="button" className="w-full px-3 py-2 text-left text-sm text-slate-600 hover:bg-slate-50" onClick={() => {
              const up = crumb.length > 1 ? crumb[crumb.length - 2].id : null;
              load(up);
            }}
            >
              ↑ {t.up}
            </button>
          </li>
        )}
        {folders.map((folder) => (
          <li key={folder.id} className="border-t border-slate-100">
            <button type="button" className="w-full truncate px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-50" onClick={() => load(folder.id)}>
              {folder.name}
            </button>
          </li>
        ))}
      </ul>
      <Button size="sm" disabled={busy} onClick={commit}>{t.moveHere}</Button>
    </DialogFrame>
  );
}

function NameDialog({ title, initial, submitLabel, hint, selectBasename = false, t, onClose, onSave }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const boxRef = useRef(null);
  useEffect(() => {
    const field = boxRef.current?.querySelector('input');
    if (!field) return;
    const dot = field.value.lastIndexOf('.');
    if (selectBasename && dot > 0) field.setSelectionRange(0, dot);
  }, [selectBasename]);
  return (
    <DialogFrame title={title} onClose={onClose} closeLabel={t.close}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError('');
          try {
            const message = await onSave(name);
            if (message) setError(message);
          } finally { setBusy(false); }
        }}
      >
        <div ref={boxRef}>
          <Input value={name} onChange={(event) => setName(event.target.value)} autoFocus maxLength={180} className="min-w-0" aria-label={t.fileName} />
        </div>
        {hint && <p className="mt-2 break-words text-[11px] leading-snug text-slate-500">{hint}</p>}
        {error && <p role="alert" className="mt-2 break-words text-xs text-brand-700">{error}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" type="submit" disabled={busy || !name.trim()}>{submitLabel || t.save}</Button>
          <Button size="sm" type="button" variant="secondary" onClick={onClose}>{t.cancel}</Button>
        </div>
      </form>
    </DialogFrame>
  );
}

function UploadProgress({ t, progress }) {
  const percent = Math.max(0, Math.min(100, Number(progress?.percent) || 0));
  const saving = progress?.phase === 'saving';
  const title = !progress
    ? t.uploading
    : saving
      ? (progress.into ? t.savingInto(progress.into) : t.savingDetail)
      : (progress.into ? t.uploadingInto(progress.into) : t.uploading);
  const fileLine = progress?.name
    ? (progress.count > 1 ? t.uploadFileProgress(progress.name, progress.index, progress.count) : progress.name)
    : '';
  const meter = saving ? (percent >= 100 ? t.saving : `${percent}% · ${t.saving}`) : `${percent}%`;
  return (
    <div className="mb-3 min-w-0 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p role="status" className="break-words text-xs font-medium leading-snug text-sky-900">{title}</p>
          {fileLine && <p className="mt-0.5 truncate text-[11px] text-sky-800" title={progress.name}>{fileLine}</p>}
        </div>
        <span className="shrink-0 pt-0.5 text-xs font-semibold tabular-nums text-sky-800">{meter}</span>
      </div>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-sky-100"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={meter}
        aria-label={title}
      >
        <div
          className={cx('h-full rounded-full bg-sky-500 transition-[width] duration-150 ease-out', saving && 'animate-pulse')}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

function InfoDialog({ node, lang, t, onClose }) {
  const rows = [
    [t.fileName, node.name],
    [t.type, node.kind === 'FOLDER' ? t.folder : node.typeLabel],
    [t.size, node.kind === 'FILE' ? formatBytes(node.size) : '—'],
    [t.uploadedBy, node.uploadedBy?.name || '—'],
    [t.when, fmtTime(node.createdAt, lang)],
  ];
  return (
    <DialogFrame title={t.info} onClose={onClose} closeLabel={t.close}>
      <dl className="space-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
            <dd className="break-words text-sm text-slate-800">{value || '—'}</dd>
          </div>
        ))}
      </dl>
    </DialogFrame>
  );
}

export function FilesBrowser({
  t,
  lang,
  onLang,
  onDashboard,
  status,
  loading,
  error,
  breadcrumb = [],
  nodes = [],
  filter,
  onFilter,
  selectedIds = [],
  onToggle,
  onToggleAll,
  onOpenFolder,
  onCrumb,
  onUploadClick,
  onDropFiles,
  onDownload,
  onShare,
  onMove,
  onDelete,
  onNewFolder,
  onRename,
  onAction,
  menuNodeId = null,
  uploading = false,
  uploadProgress = null,
  dropPreview = null,
}) {
  const [dragOverLive, setDragOverLive] = useState(false);
  const [dropFolderLive, setDropFolderLive] = useState(null);
  const dragDepth = useRef(0);
  const [menuPos, setMenuPos] = useState(null);
  const dragOver = dropPreview ? Boolean(dropPreview.over) : dragOverLive;
  const dropFolderId = dropPreview ? (dropPreview.folderId ?? null) : dropFolderLive;
  const canDrop = status?.reachable !== false && !uploading;
  const selected = new Set(selectedIds);
  const shown = useMemo(() => {
    const q = String(filter || '').trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter((node) => node.name.toLowerCase().includes(q));
  }, [nodes, filter]);
  const allChecked = shown.length > 0 && shown.every((node) => selected.has(node.id));
  const menuNode = nodes.find((node) => node.id === menuNodeId) || null;
  const fileSelected = nodes.some((node) => selected.has(node.id) && node.kind === 'FILE');
  const anySelected = selectedIds.length > 0;
  const single = selectedIds.length === 1 ? (nodes.find((node) => node.id === selectedIds[0]) || null) : null;
  const dropFolder = nodes.find((node) => node.id === dropFolderId && node.kind === 'FOLDER') || null;

  function onDragEnter(event) {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current += 1;
    if (canDrop) setDragOverLive(true);
  }

  function onDragOver(event) {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    if (!canDrop) {
      event.dataTransfer.dropEffect = 'none';
      return;
    }
    event.dataTransfer.dropEffect = 'copy';
    const folderId = folderIdFromDropTarget(event.target);
    setDropFolderLive((current) => (current === folderId ? current : folderId));
  }

  function onDragLeave(event) {
    if (!isFileDrag(event.dataTransfer)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) {
      setDragOverLive(false);
      setDropFolderLive(null);
    }
  }

  function onDrop(event) {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current = 0;
    const folderId = folderIdFromDropTarget(event.target);
    const collected = collectDrop(event.dataTransfer);
    setDragOverLive(false);
    setDropFolderLive(null);
    if (!canDrop) return;
    onDropFiles?.(collected, folderId);
  }

  function openMenu(node, event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const width = Math.min(224, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const estimated = Math.min(360, window.innerHeight * 0.7);
    let top = rect.bottom + 4;
    if (top + estimated > window.innerHeight - 8) top = Math.max(8, rect.top - estimated);
    setMenuPos({ top, left, width });
    onAction(node, 'menu');
  }

  const menuItems = menuNode ? [
    { key: 'download', label: t.download, disabled: menuNode.kind !== 'FILE' },
    { key: 'share', label: t.share, disabled: menuNode.kind !== 'FILE' },
    { key: 'star', label: menuNode.starred ? t.unstar : t.star },
    { key: 'rename', label: t.rename, gap: true },
    { key: 'copy', label: t.copy, gap: true },
    { key: 'move', label: t.move },
    { key: 'shares', label: t.shareManage, disabled: menuNode.kind !== 'FILE', gap: true },
    { key: 'info', label: t.info },
    { key: 'delete', label: t.delete, danger: true, gap: true },
  ] : [];

  return (
    <div
      data-files-page
      className={cx('min-h-screen overflow-x-hidden', dragOver ? 'bg-brand-50/60' : 'bg-slate-50')}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="mx-auto min-w-0 max-w-5xl overflow-x-hidden px-3 py-4 sm:px-4 sm:py-6">
        <div className="mb-3 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-brand-600">{t.eyebrow}</p>
            <h1 className="truncate text-xl font-bold text-slate-800 sm:text-2xl">{t.title}</h1>
            <p className="text-xs leading-snug text-slate-500">{t.subtitle}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <div className="flex overflow-hidden rounded-full border border-slate-200 bg-white text-xs font-semibold shadow-sm">
              {[{ k: 'en', l: 'EN' }, { k: 'zh', l: '中文' }].map((option) => (
                <button
                  key={option.k}
                  type="button"
                  onClick={() => onLang(option.k)}
                  className={cx('px-3 py-1.5', lang === option.k ? 'bg-brand-600 text-white' : 'text-slate-500 hover:bg-slate-50')}
                >
                  {option.l}
                </button>
              ))}
            </div>
            <Button variant="secondary" size="sm" onClick={onDashboard}>{t.dashboard}</Button>
          </div>
        </div>

        {status && !status.configured && (
          <p role="status" className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-snug text-amber-800">{t.unconfigured}</p>
        )}
        {status?.configured && status.reachable === false && (
          <p role="status" className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-snug text-amber-800">{t.offline}</p>
        )}
        {uploading && !error && <UploadProgress t={t} progress={uploadProgress} />}
        {error && <p role="alert" className="mb-3 break-words rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-xs text-brand-700">{error}</p>}

        <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
          <ToolbarButton primary onClick={onUploadClick} disabled={status?.reachable === false || uploading}>{t.upload}</ToolbarButton>
          <ToolbarButton disabled={!fileSelected} onClick={onDownload}>{t.download}</ToolbarButton>
          <ToolbarButton disabled={!fileSelected} onClick={onShare}>{t.share}</ToolbarButton>
          <ToolbarButton disabled={!anySelected} onClick={onMove}>{t.move}</ToolbarButton>
          <ToolbarButton disabled={!single || uploading} onClick={() => onRename?.(single)}>{t.rename}</ToolbarButton>
          <ToolbarButton disabled={!anySelected} onClick={onDelete}>{t.delete}</ToolbarButton>
          <ToolbarButton onClick={onNewFolder}>{t.newFolder}</ToolbarButton>
          {anySelected && <span className="text-[11px] text-slate-400">{t.selected(selectedIds.length)}</span>}
        </div>
        <p className="mb-2 min-w-0 break-words text-[11px] leading-snug text-slate-500">{t.dropHint}</p>

        <nav className="mb-2 flex min-w-0 items-center gap-1 overflow-hidden text-xs text-slate-500" aria-label={t.root}>
          <button type="button" className="shrink-0 font-semibold text-brand-700" onClick={() => onCrumb(null)}>{t.root}</button>
          {breadcrumb.map((crumb) => (
            <span key={crumb.id} className="flex min-w-0 items-center gap-1">
              <span className="shrink-0 text-slate-300">/</span>
              <button type="button" className="truncate font-semibold text-brand-700" onClick={() => onCrumb(crumb.id)}>{crumb.name}</button>
            </span>
          ))}
        </nav>

        <Input
          type="search"
          value={filter}
          onChange={(event) => onFilter(event.target.value)}
          placeholder={t.filter}
          aria-label={t.filter}
          className="mb-2 min-w-0"
        />

        {dragOver && (
          <p className="mb-2 min-w-0 break-words rounded-xl border border-dashed border-brand-300 bg-white px-3 py-1.5 text-center text-xs font-semibold leading-snug text-brand-800">
            {dropFolder ? t.dropReleaseInto(dropFolder.name) : t.drop}
          </p>
        )}

        <div
          className={cx(
            'min-w-0 overflow-hidden rounded-2xl border bg-white shadow-sm',
            dragOver && !dropFolder ? 'border-brand-400 bg-brand-50/80 ring-2 ring-brand-100' : 'border-slate-200',
          )}
        >
          <div className="flex min-w-0 items-center gap-2 border-b border-slate-100 px-2 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400 sm:px-3">
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0"
              checked={allChecked}
              aria-label={t.selectAll}
              onChange={() => onToggleAll(shown.map((node) => node.id), !allChecked)}
            />
            <span className="min-w-0 flex-1 truncate">{t.fileName}</span>
            <span className="hidden w-16 shrink-0 text-right sm:block">{t.size}</span>
            <span className="hidden w-28 shrink-0 text-right md:block">{t.uploadedBy}</span>
            <span className="hidden w-36 shrink-0 text-right lg:block">{t.when}</span>
            <span className="w-8 shrink-0" />
          </div>
          {loading && <p className="px-3 py-6 text-sm text-slate-400">{t.loading}</p>}
          {!loading && shown.length === 0 && (
            <p className="px-3 py-8 text-center text-sm text-slate-400">{filter ? t.noMatch : t.empty}</p>
          )}
          <ul>
            {shown.map((node) => (
              <li
                key={node.id}
                data-drop-folder={node.kind === 'FOLDER' ? String(node.id) : undefined}
                className={cx(
                  'flex min-w-0 items-center gap-2 border-b border-slate-100 px-2 py-2 last:border-b-0 sm:px-3',
                  selected.has(node.id) && dropFolderId !== node.id && 'bg-sky-50',
                  node.kind === 'FOLDER' && dropFolderId === node.id && 'bg-brand-50 ring-2 ring-inset ring-brand-400',
                )}
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0"
                  checked={selected.has(node.id)}
                  aria-label={node.name}
                  onChange={() => onToggle(node.id)}
                />
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-left"
                  onClick={() => (node.kind === 'FOLDER' ? onOpenFolder(node.id) : onToggle(node.id))}
                >
                  <span className="shrink-0 text-base" aria-hidden="true">{node.kind === 'FOLDER' ? '📁' : '📄'}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-slate-800" title={node.name}>{node.name}</span>
                    <span className="block truncate text-[11px] text-slate-400 sm:hidden">
                      {node.kind === 'FOLDER' ? t.folder : `${formatBytes(node.size)} · ${fmtTime(node.createdAt, lang)}`}
                    </span>
                  </span>
                </button>
                {node.kind === 'FOLDER' && dropFolderId === node.id && (
                  <span className="max-w-20 shrink-0 truncate text-[11px] font-semibold text-brand-700">{t.dropHere}</span>
                )}
                {node.starred && <span className="shrink-0 text-xs text-amber-500" aria-hidden="true">★</span>}
                <span className="hidden w-16 shrink-0 truncate text-right text-xs text-slate-500 sm:block">{node.kind === 'FILE' ? formatBytes(node.size) : ''}</span>
                <span className="hidden w-28 shrink-0 truncate text-right text-xs text-slate-500 md:block">{node.uploadedBy?.name || ''}</span>
                <span className="hidden w-36 shrink-0 truncate text-right text-xs text-slate-400 lg:block">{fmtTime(node.createdAt, lang)}</span>
                <button
                  type="button"
                  className="w-8 shrink-0 rounded-lg px-1 py-1 text-slate-500 hover:bg-slate-100"
                  aria-label={t.actions}
                  aria-haspopup="menu"
                  aria-expanded={menuNodeId === node.id}
                  onClick={(event) => openMenu(node, event)}
                >
                  ⋯
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {menuNode && (
        <>
          <button type="button" className="fixed inset-0 z-40 cursor-default" aria-label={t.close} onClick={() => onAction(null, 'menu')} />
          <div
            role="menu"
            className="fixed z-50 max-h-[70vh] max-w-[calc(100vw-1rem)] overflow-y-auto overflow-x-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
            style={menuPos || { top: 8, left: 8, width: 224 }}
          >
            {menuItems.map((item) => (
              <div key={item.key}>
                {item.gap && <div className="my-1 border-t border-slate-100" />}
                <button
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  className={cx(
                    'block w-full truncate px-3 py-2 text-left text-sm disabled:opacity-40',
                    item.danger ? 'text-brand-700 hover:bg-brand-50' : 'text-slate-700 hover:bg-slate-50',
                  )}
                  onClick={() => onAction(menuNode, item.key)}
                >
                  {item.label}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default function FilesPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [lang, setLang] = useFilesLang();
  const t = FILES_STRINGS[lang] || FILES_STRINGS.en;
  const rawFolder = params.get('folder');
  const parentId = rawFolder ? parseNodeId(rawFolder) : null;
  const [status, setStatus] = useState(null);
  const [listing, setListing] = useState({ breadcrumb: [], nodes: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [menuNodeId, setMenuNodeId] = useState(null);
  const [dialog, setDialog] = useState(null);
  const fileRef = useRef(null);
  const uploadLock = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);

  function goFolder(id) {
    const next = new URLSearchParams(params);
    if (id) next.set('folder', String(id));
    else next.delete('folder');
    setParams(next);
    setSelectedIds([]);
    setMenuNodeId(null);
    setFilter('');
  }

  async function reload({ keepError = false } = {}) {
    if (parentId === undefined) {
      setError(t.errMissing);
      setLoading(false);
      return false;
    }
    setLoading(true);
    try {
      const { data } = await libraryAPI.list(parentId);
      setListing({ breadcrumb: data.breadcrumb || [], nodes: data.nodes || [] });
      if (!keepError) setError('');
      return true;
    } catch (err) {
      setError(libraryErrorText(err, t));
      return false;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    libraryAPI.status().then((res) => setStatus(res.data)).catch(() => setStatus({ configured: false, reachable: false }));
  }, []);

  useEffect(() => { reload(); }, [parentId, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setMenuNodeId(null);
        setDialog(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const swallow = (event) => { event.preventDefault(); };
    window.addEventListener('dragover', swallow);
    window.addEventListener('drop', swallow);
    return () => {
      window.removeEventListener('dragover', swallow);
      window.removeEventListener('drop', swallow);
    };
  }, []);

  const selectedNodes = listing.nodes.filter((node) => selectedIds.includes(node.id));

  const copyOptions = () => ({
    maxBytes: MAX_LIBRARY_BYTES,
    isAllowed: isAllowedLibraryFile,
    messages: { type: t.errType, size: t.errSize, read: t.errRead },
  });

  async function runUpload({ files, pickerInput = null, targetId, extraFailures = [] }) {
    // One Open click must not start two uploads. A second change event in the
    // same turn finds the lock already set and does not start another request.
    if (uploadLock.current) return;
    const incoming = [...(files || [])];
    if (!incoming.length && !extraFailures.length) return;
    uploadLock.current = true;
    const failures = [...extraFailures];
    let copies = [];
    const into = targetId === parentId
      ? null
      : (listing.nodes.find((node) => node.id === targetId)?.name || null);
    try {
      // Copy while a picker input still points at the chosen files. No setState
      // before this: a render must not run until the bytes are in memory.
      if (pickerInput) {
        const picked = await consumePicker(pickerInput, copyOptions());
        copies = picked.copies;
        failures.push(...picked.failures);
      } else if (incoming.length) {
        const dropped = await classifyAndCopy(incoming, copyOptions());
        copies = dropped.copies;
        failures.push(...dropped.failures);
      }
      if (copies.length) {
        setUploading(true);
        setError('');
        const report = (index, event) => {
          const next = { ...describeLibraryProgress(copies, index, event), into };
          setUploadProgress((current) => (
            current
            && current.percent === next.percent
            && current.phase === next.phase
            && current.index === next.index
            && current.into === next.into
              ? current
              : next
          ));
        };
        for (let index = 0; index < copies.length; index += 1) {
          const file = copies[index];
          report(index, { loaded: 0, total: file.size || 0 });
          try {
            await libraryAPI.upload(file, targetId, (event) => report(index, event));
          } catch (err) {
            failures.push(libraryErrorText(err, t, { upload: true }));
          }
        }
      }
      const message = await settleUpload({
        failures,
        didUpload: copies.length > 0,
        reload: () => reload({ keepError: true }),
      });
      if (message !== null) setError(message);
    } finally {
      uploadLock.current = false;
      setUploading(false);
      setUploadProgress(null);
    }
  }

  function uploadFiles(fileList, pickerInput = null) {
    return runUpload({ files: fileList, pickerInput, targetId: parentId });
  }

  function uploadDropped(collected, targetId) {
    const droppedFiles = collected?.files || [];
    const extraFailures = collected?.directories?.length ? [t.errFolderDrop] : [];
    if (!droppedFiles.length && !extraFailures.length) {
      setError(t.errDropEmpty);
      return undefined;
    }
    return runUpload({ files: droppedFiles, targetId, extraFailures });
  }

  async function downloadNodes(nodes) {
    const files = nodes.filter((node) => node.kind === 'FILE');
    if (!files.length) {
      setError(t.foldersSkipped);
      return;
    }
    if (files.length !== nodes.length) setError(t.foldersSkipped);
    else setError('');
    for (const node of files) {
      try {
        const res = await libraryAPI.download(node.id);
        downloadBlob(res.data, node.name);
      } catch (err) {
        setError(libraryErrorText(err, t));
      }
    }
  }

  async function shareSelected(nodes) {
    const files = nodes.filter((node) => node.kind === 'FILE');
    if (!files.length) {
      setError(t.errFolder);
      return;
    }
    if (files.length === 1) {
      setDialog({ type: 'share', node: files[0] });
      return;
    }
    setDialog({ type: 'bulk-share', nodes: files });
  }

  async function removeNodes(nodes) {
    if (!nodes.length) return;
    if (!window.confirm(t.confirmDelete(nodes.length))) return;
    setError('');
    for (const node of nodes) {
      try {
        await libraryAPI.remove(node.id);
      } catch (err) {
        setError(libraryErrorText(err, t));
      }
    }
    setSelectedIds([]);
    setDialog(null);
    await reload();
  }

  async function onAction(node, action) {
    if (action === 'menu') {
      setMenuNodeId(node ? node.id : null);
      return;
    }
    setMenuNodeId(null);
    if (!node) return;
    if (action === 'download') return downloadNodes([node]);
    if (action === 'share' || action === 'shares') {
      if (node.kind !== 'FILE') return setError(t.errFolder);
      setDialog({ type: 'share', node });
      return;
    }
    if (action === 'star') {
      try {
        await libraryAPI.star(node.id);
        await reload();
      } catch (err) {
        setError(libraryErrorText(err, t));
      }
      return;
    }
    if (action === 'rename') {
      setDialog({ type: 'rename', node });
      return;
    }
    if (action === 'copy') {
      try {
        await libraryAPI.copy(node.id, parentId);
        await reload();
      } catch (err) {
        setError(libraryErrorText(err, t));
      }
      return;
    }
    if (action === 'move') {
      setDialog({ type: 'move', ids: [node.id] });
      return;
    }
    if (action === 'info') {
      setDialog({ type: 'info', node });
      return;
    }
    if (action === 'delete') return removeNodes([node]);
  }

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept={libraryAcceptAttr()}
        className="hidden"
        onChange={(event) => {
          const input = event.currentTarget;
          if (!input.files?.length) return;
          // Copy the bytes, then clear the input. The request sends a memory
          // file, so a later change to the disk timestamp cannot abort it.
          void uploadFiles(input.files, input);
        }}
      />
      <FilesBrowser
        t={t}
        lang={lang}
        onLang={setLang}
        onDashboard={() => navigate('/')}
        status={status}
        loading={loading}
        error={error}
        breadcrumb={listing.breadcrumb}
        nodes={listing.nodes}
        filter={filter}
        onFilter={setFilter}
        selectedIds={selectedIds}
        onToggle={(id) => setSelectedIds((cur) => (cur.includes(id) ? cur.filter((item) => item !== id) : [...cur, id]))}
        onToggleAll={(ids, on) => setSelectedIds(on ? ids : [])}
        onOpenFolder={goFolder}
        onCrumb={goFolder}
        onUploadClick={() => fileRef.current?.click()}
        uploading={uploading}
        uploadProgress={uploadProgress}
        onDropFiles={(collected, folderId) => uploadDropped(collected, folderId == null ? parentId : folderId)}
        onRename={(node) => setDialog({ type: 'rename', node })}
        onDownload={() => downloadNodes(selectedNodes)}
        onShare={() => shareSelected(selectedNodes)}
        onMove={() => selectedNodes.length && setDialog({ type: 'move', ids: selectedNodes.map((node) => node.id) })}
        onDelete={() => removeNodes(selectedNodes)}
        onNewFolder={() => setDialog({ type: 'folder' })}
        onAction={onAction}
        menuNodeId={menuNodeId}
      />
      {dialog?.type === 'share' && (
        <ShareDialog node={dialog.node} lang={lang} t={t} onClose={() => { setDialog(null); reload(); }} />
      )}
      {dialog?.type === 'move' && (
        <MoveDialog
          ids={dialog.ids}
          t={t}
          onClose={() => setDialog(null)}
          onError={setError}
          onDone={() => { setDialog(null); setSelectedIds([]); reload(); }}
        />
      )}
      {dialog?.type === 'rename' && (
        <NameDialog
          title={t.rename}
          initial={dialog.node.name}
          hint={libraryExtname(dialog.node.name) && dialog.node.kind === 'FILE'
            ? t.renameExt(libraryExtname(dialog.node.name))
            : t.renameHint}
          selectBasename={dialog.node.kind === 'FILE'}
          t={t}
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            const proposed = proposedLibraryName(dialog.node, name);
            if (!proposed.ok) return proposed.code === 'PATH' ? t.errPath : t.errName;
            try {
              await libraryAPI.rename(dialog.node.id, proposed.name);
            } catch (err) {
              return libraryErrorText(err, t);
            }
            setDialog(null);
            await reload();
            return '';
          }}
        />
      )}
      {dialog?.type === 'folder' && (
        <NameDialog
          title={t.newFolder}
          initial=""
          submitLabel={t.create}
          t={t}
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            try {
              await libraryAPI.createFolder({ name, parentId });
            } catch (err) {
              return libraryErrorText(err, t);
            }
            setDialog(null);
            await reload();
            return '';
          }}
        />
      )}
      {dialog?.type === 'info' && (
        <InfoDialog node={dialog.node} lang={lang} t={t} onClose={() => setDialog(null)} />
      )}
      {dialog?.type === 'bulk-share' && (
        <BulkShareDialog nodes={dialog.nodes} lang={lang} t={t} onClose={() => setDialog(null)} />
      )}
    </>
  );
}
