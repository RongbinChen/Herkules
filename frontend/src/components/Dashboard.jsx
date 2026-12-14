import { Fragment, useState, useEffect, useLayoutEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { eventsAPI, followUpsAPI, usersAPI } from '../api/api'
import { listProjectThreads } from '../api/chinabidding'
import { Button, Card } from './ui'
import UserManagementModal from './UserManagementModal'
import { visitReportRemindLocation } from '../utils/remindAnchor'
import { FollowUpStatusSection } from './DashboardFollowUps'
import AskAiUpgradeBanner from './AskAiUpgradeBanner'

// Lifecycle stage → compact badge for the Watching panel.
const WATCH_STAGES = {
  TENDER: { en: 'Tender', cls: 'bg-sky-50 text-sky-600' },
  CHANGE: { en: 'Change', cls: 'bg-slate-100 text-slate-500' },
  EVALUATION: { en: 'Evaluation', cls: 'bg-indigo-50 text-indigo-600' },
  AWARD: { en: 'Award', cls: 'bg-emerald-50 text-emerald-600' },
}

// One watched project row: stage, name, purchaser, deadline. Click → tracking board.
function WatchingRow({ t }) {
  const navigate = useNavigate()
  const stage = WATCH_STAGES[t.currentStage] || null
  const deadline = t.deadline ? new Date(t.deadline) : null
  const overdue = deadline && deadline < new Date()
  // At EVALUATION the date is the end of the public-notice window — the last
  // day to file a complaint, not a bid deadline. Same field, different meaning.
  const dueLabel = t.currentStage === 'EVALUATION' ? 'Complaint until' : 'Deadline'
  return (
    <li>
      <button
        // threadKey, not projectCode: the tracking page groups by threadKey and
        // its search box never looked at projectCode, so this used to land on an
        // empty list. projectCode is also unreliable here — when the detail page
        // yields no bidding number it falls back to the URL slug, which matches
        // nothing anywhere ("263250845-BidResult").
        onClick={() => navigate(`/chinabidding/tracking?q=${encodeURIComponent(t.threadKey || t.projectName || '')}`)}
        className="flex w-full items-start gap-x-3 py-2.5 text-left transition hover:bg-brand-50/50"
      >
        {stage ? (
          <span className={`min-w-[5.5rem] shrink-0 rounded px-1.5 py-0.5 text-center text-[11px] font-bold ${stage.cls}`}>
            {stage.en}{t.retendered ? ' ↻' : ''}
          </span>
        ) : (
          <span className="min-w-[5.5rem] shrink-0" aria-hidden="true" />
        )}
        {/* Two lines: the project on top, the customer under it. On one line the
            customer sat after the project name and a long name pushed it out of
            the row entirely — the one thing you need to recognise the project. */}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-start gap-x-3 gap-y-1">
            {/* Phone: the deadline takes the line above, so the project name gets
                the full width instead of a squeezed column. ≥sm they share one. */}
            <span className="basis-full text-sm font-medium text-slate-700 line-clamp-2 sm:min-w-0 sm:flex-1 sm:basis-0 sm:line-clamp-1" title={t.projectName}>
              {t.projectName}
            </span>
            {deadline && (
              <span className={`order-first shrink-0 rounded px-1.5 py-0.5 text-[11px] font-bold sm:order-none ${overdue ? 'bg-slate-100 text-slate-400' : 'bg-amber-50 text-amber-600'}`}>
                {dueLabel} {deadline.toISOString().slice(0, 10)}
              </span>
            )}
          </span>
          {t.purchaser && (
            <span className="mt-0.5 block truncate text-xs text-slate-400" title={t.purchaser}>{t.purchaser}</span>
          )}
        </span>
      </button>
    </li>
  )
}

const MODULES = [
  {
    path: '/calendar',
    icon: '📅',
    title: 'Calendar',
    desc: 'Create, view and manage your schedule',
    badge: 'bg-sky-50 text-sky-600 ring-sky-100',
  },
  {
    path: '/hotprojects',
    icon: '🔥',
    title: 'Hot Projects',
    desc: 'Internal open & potential projects tracking (confidential)',
    badge: 'bg-orange-50 text-orange-600 ring-orange-100',
  },
  {
    // Sits right after Hot Projects on purpose: that module ends when a deal is
    // won, and this one starts there.
    path: '/followups',
    icon: '📌',
    title: 'Project Follow-up',
    desc: 'Order execution: L/C dates, payments, acceptance & contacts — with email reminders',
    badge: 'bg-amber-50 text-amber-600 ring-amber-100',
  },
  {
    path: '/visit-reports',
    icon: '📝',
    title: 'Visit Reports',
    desc: 'Turn on-site notes & photos into AI-structured visit reports',
    badge: 'bg-rose-50 text-rose-600 ring-rose-100',
  },
  {
    path: '/customers',
    icon: '🤝',
    title: 'Customers',
    desc: 'Manage customers, tiers, tags and map',
    badge: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
  },
  {
    // Visible to everyone: the PIN is the gate, not the tile. Hiding the
    // entrance would only mean people never learn the module exists.
    path: '/contracts',
    icon: '📁',
    title: 'Contracts',
    desc: 'Commercial contracts, technical agreements, quotations, FAT & FAC — behind a team PIN',
    badge: 'bg-slate-100 text-slate-600 ring-slate-200',
  },
  {
    path: '/contract-compare',
    icon: '📑',
    title: 'Compare contracts',
    desc: 'Compare two Word or PDF contracts and download an English report. No team PIN.',
    badge: 'bg-teal-50 text-teal-700 ring-teal-100',
  },
  {
    path: '/files',
    icon: '🗂️',
    title: 'Files',
    desc: 'Shared drawings and documents. The files stay on the DGX; a link shares one file.',
    badge: 'bg-cyan-50 text-cyan-700 ring-cyan-100',
  },
  {
    path: '/trips',
    icon: '🗺️',
    title: 'Trips',
    desc: 'Auto-generate site-visit itineraries with map, shareable with anyone',
    badge: 'bg-indigo-50 text-indigo-600 ring-indigo-100',
  },
  {
    // Bid Opening lives under ChinaBidding as a tab, but it is a destination in
    // its own right — people come to record or look up an opening result, not
    // to browse scraped tenders. Sitting next to ChinaBidding keeps that
    // relationship visible.
    path: '/chinabidding/bidopen',
    icon: '🔨',
    title: 'Bid Opening',
    desc: 'Record and compare bid opening results, shareable with anyone',
    badge: 'bg-violet-50 text-violet-600 ring-violet-100',
  },
  {
    path: '/chinabidding',
    icon: '📋',
    title: 'ChinaBidding',
    desc: 'Scrape and analyze China bidding projects',
    badge: 'bg-amber-50 text-amber-600 ring-amber-100',
  },
]

// One due reminder. The title, customer, and date read as the item, and Done
// stays the primary action. Postpone, no-timeframe, delete, and the visit
// report are the same list in both layouts: inline ghost buttons from md up
// (there is room beside the title), and a single overflow menu below that so
// a phone row does not become a second toolbar.
export function ReminderRow({ ev, onResolved }) {
  const navigate = useNavigate()
  const menuBtnRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [pickDate, setPickDate] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuUp, setMenuUp] = useState(false)
  const overdue = new Date(ev.start) < new Date()
  const dateLabel = new Date(ev.start).toISOString().slice(0, 10)

  const resolve = async (action, newDate) => {
    setBusy(true)
    try {
      await eventsAPI.resolveReminder(ev.id, { action, newDate })
      onResolved(ev.id)
    } catch {
      window.alert('Action failed, please retry')
    } finally { setBusy(false) }
  }

  // One source for both presentations. Inline clicks and menu clicks call the
  // same handlers; the menu only closes itself first.
  const actions = [
    ...(ev.visitReportId ? [{
      key: 'report',
      label: 'Open visit report',
      run: () => navigate(visitReportRemindLocation(ev)),
    }] : []),
    {
      key: 'postpone',
      label: 'Postpone',
      run: () => setPickDate(true),
    },
    {
      key: 'hold',
      label: 'No timeframe',
      title: 'Keep the reminder without a due date — it leaves this list but stays on record (on hold)',
      run: () => resolve('hold'),
    },
    {
      key: 'delete',
      label: 'Delete',
      danger: true,
      run: () => {
        if (window.confirm('Delete this reminder?')) resolve('delete')
      },
    },
  ]

  useLayoutEffect(() => {
    if (!menuOpen) return undefined
    const rect = menuBtnRef.current?.getBoundingClientRect()
    if (rect) {
      const spaceBelow = window.innerHeight - rect.bottom
      // Open upward when the list is near the bottom of the screen and there
      // is more room above the button than below it.
      setMenuUp(spaceBelow < 220 && rect.top > spaceBelow)
    }
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      setMenuOpen(false)
      setMenuUp(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])

  const closeMenu = () => {
    setMenuOpen(false)
    setMenuUp(false)
  }
  const menuItem = 'flex min-h-9 w-full items-center px-3 text-left text-sm text-slate-700 transition hover:bg-slate-50 disabled:opacity-50'
  const menuDanger = 'flex min-h-9 w-full items-center px-3 text-left text-sm font-medium text-red-600 transition hover:bg-red-50 disabled:opacity-50'
  // Quiet text buttons. Done stays the only filled control; Delete keeps the
  // same danger color it has in the menu.
  const inlineBtn = 'inline-flex h-8 items-center whitespace-nowrap rounded-lg px-2 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-200 disabled:opacity-50'
  const inlineDanger = 'inline-flex h-8 items-center whitespace-nowrap rounded-lg px-2 text-xs font-medium text-red-600 transition hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:opacity-50'

  return (
    <li className={`relative py-3 ${menuOpen ? 'z-30' : ''}`}>
      <div className="flex items-start gap-2 md:items-center md:gap-3">
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 break-words text-sm font-medium leading-5 text-slate-800" title={ev.title}>
            {ev.title}
          </p>
          {ev.customer?.name && (
            <p className="mt-0.5 truncate text-xs text-slate-500" title={ev.customer.name}>{ev.customer.name}</p>
          )}
          <p className="mt-1 text-xs leading-4 text-slate-400">
            <time dateTime={dateLabel}>{dateLabel}</time>
            {overdue && <span className="font-medium text-rose-600"> · overdue</span>}
          </p>
        </div>
        <div className="hidden shrink-0 items-center gap-0.5 md:flex" role="group" aria-label="Reminder actions">
          {actions.map((action) => (
            <Fragment key={action.key}>
              {action.danger && <span className="mx-1.5 h-4 w-px shrink-0 bg-slate-200" aria-hidden="true" />}
              <button
                type="button"
                disabled={busy}
                title={action.title}
                onClick={action.run}
                className={action.danger ? inlineDanger : inlineBtn}
              >
                {action.label}
              </button>
            </Fragment>
          ))}
        </div>
        <div className="relative flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => resolve('done')}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-200 disabled:opacity-50"
          >
            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
            </svg>
            Done
          </button>
          <button
            ref={menuBtnRef}
            type="button"
            disabled={busy}
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
            className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-200 disabled:opacity-50 md:hidden ${menuOpen ? 'bg-slate-100 text-slate-800' : ''}`}
          >
            <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="4.5" cy="10" r="1.35" />
              <circle cx="10" cy="10" r="1.35" />
              <circle cx="15.5" cy="10" r="1.35" />
            </svg>
          </button>
          {menuOpen && (
            <div
              role="menu"
              aria-label="Reminder actions"
              className={`absolute right-0 z-30 w-52 max-w-[calc(100vw-2.5rem)] overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl md:hidden ${menuUp ? 'bottom-full mb-1' : 'top-full mt-1'}`}
            >
              {actions.map((action) => (
                <Fragment key={action.key}>
                  {action.danger && <div className="my-1 border-t border-slate-100" />}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy}
                    title={action.title}
                    onClick={() => { closeMenu(); action.run() }}
                    className={action.danger ? menuDanger : menuItem}
                  >
                    {action.label}
                  </button>
                </Fragment>
              ))}
            </div>
          )}
        </div>
      </div>
      {menuOpen && <div className="fixed inset-0 z-20 md:hidden" onClick={closeMenu} />}
      {pickDate && (
        <label className="mt-2.5 flex min-w-0 items-center gap-2 text-xs font-medium text-slate-500">
          <span className="shrink-0">Postpone to</span>
          <input
            type="date"
            autoFocus
            disabled={busy}
            aria-label="Postpone to"
            className="h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 text-slate-700 sm:h-9 sm:max-w-[11rem] sm:flex-none"
            onChange={(e) => { if (e.target.value) resolve('postpone', e.target.value) }}
            onBlur={() => setPickDate(false)}
          />
        </label>
      )}
    </li>
  )
}

export default function Dashboard() {
  const navigate = useNavigate()
  const { user, logout, updateUser } = useAuth()
  const isAdmin = user?.isAdmin === true
  const [reminders, setReminders] = useState([])
  const [followUps, setFollowUps] = useState({ items: [], total: 0 })
  const [watching, setWatching] = useState([])
  const [users, setUsers] = useState([])
  const [userManagerOpen, setUserManagerOpen] = useState(false)

  useEffect(() => {
    eventsAPI.dueReminders().then((r) => setReminders(r.data || [])).catch(() => {})
    followUpsAPI.dashboard()
      .then((r) => setFollowUps({
        items: Array.isArray(r.data?.items) ? r.data.items : [],
        total: r.data?.total || 0,
      }))
      .catch(() => {})
    listProjectThreads({ ourStatus: 'WATCHING' }).then((t) => setWatching(t || [])).catch(() => {})
  }, [])

  useEffect(() => {
    if (!isAdmin || !userManagerOpen) return
    usersAPI.getAll().then((r) => setUsers(r.data || [])).catch(() => setUsers([]))
  }, [isAdmin, userManagerOpen])

  const onResolved = (id) => setReminders((prev) => prev.filter((e) => e.id !== id))

  async function handleCreateUser(payload) {
    await usersAPI.create(payload)
    const response = await usersAPI.getAll()
    setUsers(response.data || [])
  }

  async function handleUpdateUser(userId, payload) {
    const response = await usersAPI.update(userId, payload)
    const list = await usersAPI.getAll()
    setUsers(list.data || [])
    if (user?.id === userId) {
      updateUser({
        ...user,
        name: response.data.name,
        email: response.data.email,
        isAdmin: response.data.isAdmin,
      })
    }
  }

  async function handleDeleteUser(targetUser) {
    await usersAPI.delete(targetUser.id)
    const response = await usersAPI.getAll()
    setUsers(response.data || [])
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Brand accent bar */}
      <div className="h-1 w-full bg-brand-600" />

      {/* Top bar */}
      <header className="border-b border-slate-200 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-[1100px] items-center justify-between px-4 py-3 sm:px-6">
          {/* Sized by height, not by a fixed container width. The two marks have
              very different aspect ratios (395x97 and 261x48), so the old
              w-48 + max-w-[44%] pair silently squashed WALDRICH below the shared
              h-5 — they were not even the same height on screen. */}
          <div className="flex shrink-0 items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-sm">
            <img src="/brand/hrc.png" alt="HERKULES" className="h-5 w-auto object-contain sm:h-9" />
            <div className="h-5 w-px shrink-0 bg-slate-200 sm:h-9" />
            <img src="/brand/wasi.png" alt="WALDRICH SIEGEN" className="h-5 w-auto object-contain sm:h-9" />
          </div>
          <div className="flex items-center gap-3">
            {isAdmin && (
              <Button variant="secondary" size="sm" pill onClick={() => setUserManagerOpen(true)}>
                Manage staff
              </Button>
            )}
            {user?.name && <span className="hidden text-sm text-slate-500 sm:inline">{user.name}</span>}
            <Button variant="secondary" size="sm" onClick={logout}>Sign out</Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1100px] px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-6 sm:mb-8">
          <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700">
            <span className="h-1.5 w-1.5 rounded-full bg-brand-600" />
            Herkules China · Sales Workspace
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
            {user?.name ? `Welcome back, ${user.name.split(' ')[0]}` : 'Welcome'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">Select a module to get started.</p>
        </div>

        <AskAiUpgradeBanner />

        {/* Due reminders — owner decides: done / postpone / delete */}
        {reminders.length > 0 && (
          <section className="relative mb-6 rounded-2xl border border-slate-200 bg-white shadow-sm sm:mb-8" aria-labelledby="due-reminders-heading">
            <div className="absolute bottom-4 left-0 top-4 w-1 rounded-r-full bg-amber-400" aria-hidden="true" />
            <div className="py-4 pl-5 pr-4 sm:py-5 sm:pl-6 sm:pr-5">
              <div className="mb-1 flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 ring-1 ring-amber-100">
                    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l2.5 1.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  </span>
                  <h2 id="due-reminders-heading" className="text-sm font-semibold leading-snug text-slate-900">
                    Reminders due — your decision
                  </h2>
                </div>
                <span className="mt-1 inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-amber-50 px-2 text-xs font-semibold text-amber-700 ring-1 ring-amber-100">
                  {reminders.length}
                </span>
              </div>
              <ul className="divide-y divide-slate-100">
                {reminders.map((ev) => <ReminderRow key={ev.id} ev={ev} onResolved={onResolved} />)}
              </ul>
            </div>
          </section>
        )}

        <FollowUpStatusSection items={followUps.items} total={followUps.total} />

        {/* Watching projects — the bids we're actively monitoring, front and center */}
        {watching.length > 0 && (
          <div className="mb-6 rounded-2xl border-2 border-brand-200 bg-white px-4 py-3 shadow-sm sm:mb-8">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-800">
                👁 Watching Projects
                <span className="ml-2 rounded-full bg-brand-100 px-2.5 py-0.5 text-xs font-bold text-brand-700">{watching.length}</span>
              </h2>
              <button
                onClick={() => navigate('/chinabidding/tracking?ourStatus=WATCHING')}
                className="text-xs font-semibold text-brand-600 hover:underline"
              >
                View all →
              </button>
            </div>
            <ul className="divide-y divide-slate-100">
              {watching.slice(0, 5).map((t) => <WatchingRow key={t.threadKey} t={t} />)}
            </ul>
            {watching.length > 5 && (
              <div className="pt-1 text-xs text-slate-400">+{watching.length - 5} more — View all</div>
            )}
          </div>
        )}

        {/* Unified command search launcher */}
        <button
          onClick={() => navigate('/search')}
          className="mb-6 flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-left shadow-sm transition hover:border-brand-300 hover:shadow-md sm:mb-8"
        >
          <svg className="h-5 w-5 shrink-0 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z" />
          </svg>
          <span className="text-sm text-slate-400">
            ✦ Ask AI — 客户 / 招投标 / 开标 / 热点 / 拜访 / 出差 / 日历 / 跟进 / 合同(PIN)
            {' '}<code className="rounded bg-slate-100 px-1 font-mono text-brand-700">/customer</code>
            {' '}<code className="rounded bg-slate-100 px-1 font-mono text-slate-500">/project</code>
            {' '}<code className="rounded bg-slate-100 px-1 font-mono text-slate-500">/report</code>
            {' '}<code className="rounded bg-slate-100 px-1 font-mono text-slate-500">/followup</code>
            {' '}<code className="rounded bg-slate-100 px-1 font-mono text-slate-500">/trip</code>
            {' '}<code className="rounded bg-slate-100 px-1 font-mono text-slate-500">/hot</code>
          </span>
        </button>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {MODULES.map((m) => (
            <Card
              key={m.path}
              as="button"
              hover
              onClick={() => navigate(m.path)}
              className="group flex items-start gap-4 p-5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-200 hover:border-brand-200"
            >
              <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-2xl ring-1 ${m.badge}`}>
                {m.icon}
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1 font-semibold text-slate-800">
                  {m.title}
                  <span className="text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand-600">→</span>
                </span>
                <span className="mt-1 block text-sm leading-snug text-slate-500">{m.desc}</span>
              </span>
            </Card>
          ))}
        </div>
      </main>

      <UserManagementModal
        isOpen={userManagerOpen}
        onClose={() => setUserManagerOpen(false)}
        users={users}
        currentUser={user}
        onCreateUser={handleCreateUser}
        onUpdateUser={handleUpdateUser}
        onDeleteUser={handleDeleteUser}
      />
    </div>
  )
}
