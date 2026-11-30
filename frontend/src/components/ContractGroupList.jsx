import { contractGroupTitle, PENDING_SERIAL_ZH } from '../utils/contractGroups'

// One box per customer + machine serial. The header carries the serial, or
// Pending / 待定 when nobody has entered one. Files in that box stay listed;
// the label is not a filter.
export default function ContractGroupList({
  groups,
  collapsed,
  onToggle,
  onAddFile,
  onOpenCustomer,
  renderRow,
}) {
  return (
    <div className="space-y-4">
      {groups.map((g) => {
        const isCollapsed = collapsed.has(g.key)
        const title = contractGroupTitle(g)
        const pending = !g.serial
        return (
          <section key={g.key} className="overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm">
            <div className={`flex items-center gap-2 bg-slate-100 px-3 py-2 ${isCollapsed ? '' : 'border-b border-slate-200'}`}>
              <button
                type="button"
                onClick={() => onToggle(g.key)}
                aria-expanded={!isCollapsed}
                title={title}
                className="flex min-w-0 flex-1 items-center gap-2 text-left transition hover:opacity-70"
              >
                <span className="text-xs text-slate-400">{isCollapsed ? '▸' : '▾'}</span>
                <span className="min-w-0 truncate text-sm font-bold text-slate-800">{g.name}</span>
                <span
                  className={`shrink-0 text-sm ${pending ? 'font-semibold text-slate-400' : 'font-bold text-slate-700'}`}
                  title={pending ? PENDING_SERIAL_ZH : g.serial}
                >
                  · {g.serialLabel}
                </span>
                <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-500">
                  {g.files.length}
                </span>
              </button>
              {g.customerId ? (
                <button
                  type="button"
                  onClick={() => onAddFile(g)}
                  title={`Add file for ${title}`}
                  aria-label={`Add file for ${title}`}
                  data-serial={g.serial || ''}
                  className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 shadow-sm transition hover:border-brand-300 hover:text-brand-700"
                >
                  ＋ Add file
                </button>
              ) : null}
              {g.customerId ? (
                <button
                  type="button"
                  onClick={() => onOpenCustomer(g.customerId)}
                  title={`Open ${g.name}`}
                  aria-label={`Open ${g.name}`}
                  className="shrink-0 text-xs font-semibold text-slate-400 transition hover:text-brand-600"
                >
                  ↗
                </button>
              ) : null}
            </div>
            {!isCollapsed && (
              <ul className="divide-y divide-slate-100">
                {g.files.map((f) => renderRow(f, { showCustomer: false, boxed: false }))}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}
