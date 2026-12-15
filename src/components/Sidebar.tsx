import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Page, QueueRunningItem } from '../types'
import { queueItemLabel } from '../fitQueue'
import { usePersistedState } from '../persistedState'
import RefreshIcon from './RefreshIcon'
import ThemeToggle from '../theme/ThemeToggle'
import Tooltip from './Tooltip'
import { useNotifications } from '../notifications/NotificationsProvider'
import { OPEN_NOTIFICATION_CENTER_EVENT } from '../notifications/record'
import BellIcon from '../notifications/BellIcon'

interface Props {
  current: Page
  onNavigate: (page: Page) => void
}

const NAV_ITEMS: { id: Page; label: string; icon: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: '◉' },
  { id: 'scanjobs', label: 'Scan Jobs', icon: '⟐' },
  { id: 'jobs', label: 'My Jobs', icon: '◎' },
  { id: 'queue', label: 'Apply Queue', icon: '✉' },
  { id: 'pipeline', label: 'Pipeline', icon: '▤' },
  { id: 'documents', label: 'Documents', icon: '▣' },
  { id: 'followups', label: 'Follow-ups', icon: '↻' },
  { id: 'interviews', label: 'Interviews', icon: '◷' },
  { id: 'settings', label: 'Settings', icon: '⚙' }
]

/**
 * The tooltip for a running queue: what the work is, then the job it is for.
 *
 * One line, because the tooltip is one line of text - so more than one
 * running row is summarised rather than listed: the first row in full and
 * the count of the rest. Empty parts are dropped rather than rendered as
 * dangling separators (a deleted job has no title).
 */
function runningLabel(items: QueueRunningItem[]): string {
  const first = items[0]
  if (!first) return ''
  const line = [queueItemLabel(first), first.jobTitle, first.jobCompany, first.jobLocation]
    .filter(Boolean)
    .join(' - ')
  return items.length > 1 ? `${line} (+${items.length - 1} more)` : line
}

export default function Sidebar({ current, onNavigate }: Props) {
  const [scanning, setScanning] = useState(false)
  // Module-scope count of in-flight recomputeFit calls. The JobDetail
  // page dispatches `app:fit-progress` events with delta ±1 on click /
  // resolution. Multiple concurrent clicks stack — the indicator stays
  // visible until the count returns to zero.
  const [fitPending, setFitPending] = useState(0)
  // The AI queue rows running right now. Polled like the scan status beside
  // it: the queue lives in the main process with no push channel to the
  // renderer, and a few seconds of lag is fine for an activity dot that stays
  // on screen for minutes at a time.
  const [queueRunning, setQueueRunning] = useState<QueueRunningItem[]>([])
  const { open, hasUnread, readFailed } = useNotifications()
  const [collapsed, setCollapsed] = usePersistedState<boolean>('sidebarCollapsed', false)

  useEffect(() => {
    let mounted = true
    const check = () => {
      api.getScanStatus().then((s) => {
        if (mounted) setScanning(!!s.scanning)
      }).catch(() => {})
    }
    check()
    const interval = setInterval(check, 3000)
    return () => {
      mounted = false
      clearInterval(interval)
    }
  }, [])

  useEffect(() => {
    let mounted = true
    const check = () => {
      api.aiQueueRunning().then((running) => {
        if (mounted) setQueueRunning(Array.isArray(running) ? running : [])
      }).catch(() => {})
    }
    check()
    const interval = setInterval(check, 3000)
    return () => {
      mounted = false
      clearInterval(interval)
    }
  }, [])

  // The drawer opens from a toast's "View" button, and the toast is raised
  // deep inside a page that has no route to `open()`. Sidebar owns the only
  // `open` in the tree, so it is the one listening for the request. Same
  // arrangement as `app:navigate` in App.tsx.
  useEffect(() => {
    const onOpenCenter = () => open()
    window.addEventListener(OPEN_NOTIFICATION_CENTER_EVENT, onOpenCenter)
    return () => window.removeEventListener(OPEN_NOTIFICATION_CENTER_EVENT, onOpenCenter)
  }, [open])

  useEffect(() => {
    const onFitProgress = (e: Event) => {
      const detail = (e as CustomEvent<{ delta: number }>).detail
      if (!detail || typeof detail.delta !== 'number') return
      setFitPending((n) => Math.max(0, n + detail.delta))
    }
    window.addEventListener('app:fit-progress', onFitProgress)
    return () => window.removeEventListener('app:fit-progress', onFitProgress)
  }, [])

  return (
    <aside className={`sidebar${collapsed ? ' sidebar--collapsed' : ''}`}>
      <div className="sidebar-logo">
        {collapsed ? (
          <>
            F<span>J</span>
          </>
        ) : (
          <>
            Flow<span>Job</span>
          </>
        )}
      </div>
      <nav>
        {NAV_ITEMS.map((item) => (
          <Tooltip key={item.id} label={item.label} disabled={!collapsed}>
            <button
              className={`nav-item ${current === item.id ? 'active' : ''}`}
              onClick={() => onNavigate(item.id)}
            >
              <span>{item.icon}</span>
              <span className="nav-label">{item.label}</span>
            </button>
          </Tooltip>
        ))}
      </nav>
      {scanning && (
        <Tooltip label="A job scan is currently running" disabled={!collapsed}>
          <div
            className="sidebar-scan-indicator"
            onClick={() => onNavigate('scanjobs')}
          >
            <span className="scan-pulse" />
            Scanning…
          </div>
        </Tooltip>
      )}
      {queueRunning.length > 0 && (
        <Tooltip label={runningLabel(queueRunning)} disabled={!collapsed}>
          <div
            className="sidebar-scan-indicator"
            onClick={() => onNavigate('queue')}
          >
            <span className="scan-pulse" />
            Processing…
          </div>
        </Tooltip>
      )}
      {fitPending > 0 && (
        <Tooltip label={`${fitPending} fit recompute${fitPending === 1 ? '' : 's'} in progress`} disabled={!collapsed}>
          <div
            className="sidebar-scan-indicator"
            onClick={() => onNavigate('jobs')}
          >
            <span className="scan-pulse" />
            Calculating Fit…
          </div>
        </Tooltip>
      )}
      <div className="sidebar-bottom-actions">
        <Tooltip label="Add job by URL">
          <button
            type="button"
            className="sidebar-action"
            aria-label="Add job by URL"
            onClick={() => api.openQuickAddWindow()}
          >
            <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
              <path d="M12 6v12" />
            </svg>
          </button>
        </Tooltip>
        <Tooltip label={readFailed ? 'Notification center — could not be read' : 'Notification center'}>
          <button
            type="button"
            className="sidebar-action"
            // The dot and the ring are both `aria-hidden` on the icon, so
            // without this the button would read identically whether the
            // centre is fine, full, or broken. The failure is the one state a
            // screen-reader user otherwise has no way to learn about at all.
            aria-label={readFailed ? 'Open notification center — could not be read' : 'Open notification center'}
            onClick={open}
          >
            <BellIcon size={16} badge={hasUnread} alert={readFailed} />
          </button>
        </Tooltip>
        <ThemeToggle className="sidebar-action" />
        <Tooltip label="Refresh current page">
          <button
            className="sidebar-action"
            aria-label="Refresh current page"
            onClick={() => window.dispatchEvent(new CustomEvent('app:refresh'))}
          >
            <RefreshIcon size={16} />
          </button>
        </Tooltip>
        <Tooltip label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
          <button
            className="sidebar-action"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? (
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 6l6 6-6 6" />
              </svg>
            ) : (
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 6l-6 6 6 6" />
              </svg>
            )}
          </button>
        </Tooltip>
      </div>
    </aside>
  )
}
