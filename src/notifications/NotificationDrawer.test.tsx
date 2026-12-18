import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { NotificationsProvider, useNotifications } from './NotificationsProvider'
import Notifications from '../components/Notifications'
import NotificationDrawer from './NotificationDrawer'
import { queueItemLabel, queueItemStatusText } from '../fitQueue'
import type { AIQueueItem, NotificationRow } from '../types'

const mockApi = {
  notificationsList: vi.fn(),
  notificationsAdd: vi.fn(),
  notificationsDismiss: vi.fn(),
  notificationsDismissMany: vi.fn(),
  notificationsDismissAll: vi.fn(),
  notificationsPurgeOldDismissed: vi.fn(),
  onNotificationsChanged: vi.fn(() => () => undefined),
  listAIQueue: vi.fn(),
  listJobs: vi.fn(),
  clearAIQueue: vi.fn(),
  retryAIQueueItem: vi.fn(),
  removeAIQueueItem: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  mockApi.notificationsList.mockResolvedValue({ rows: [] })
  mockApi.notificationsPurgeOldDismissed.mockResolvedValue({ deleted: 0 })
  mockApi.notificationsDismissMany.mockResolvedValue({ updated: 0 })
  mockApi.listAIQueue.mockResolvedValue([])
  mockApi.listJobs.mockResolvedValue([])
  // @ts-expect-error - test mock
  globalThis.window.api = mockApi
})

/**
 * A stored notification row.
 *
 * `group_key` is written by the main process at insert time
 * (electron/notificationGroup.ts) and the drawer only ever reads it, so
 * these fixtures carry an opaque string rather than re-deriving one — the
 * grouping itself is covered in grouping.test.ts and, on the write side,
 * in electron/notifications.test.ts.
 */
function row(over: Partial<NotificationRow> & { id: number; message: string }): NotificationRow {
  return {
    type: 'info',
    source: 'app',
    full_message: over.message,
    created_at: 1,
    dismissed_at: null,
    group_key: `info|app|${over.message}`,
    ...over,
  }
}

function item(overrides: Partial<AIQueueItem> = {}): AIQueueItem {
  return {
    id: 1,
    type: 'verify',
    jobId: 7,
    status: 'pending',
    attempts: 0,
    createdAt: 1,
    nextRetryAt: 0,
    ...overrides,
  }
}

function OpenButton() {
  const { open } = useNotifications()
  return <button onClick={open}>open</button>
}

async function openDrawer() {
  render(<NotificationsProvider><OpenButton /><NotificationDrawer /></NotificationsProvider>)
  fireEvent.click(screen.getByText('open'))
  return screen.findByTestId('notif-backdrop')
}

async function showQueueTab() {
  fireEvent.click(await screen.findByRole('tab', { name: /queue/i }))
}

describe('NotificationDrawer', () => {
  it('renders the empty state when the list is empty', async () => {
    await openDrawer()
    expect(await screen.findByText(/no notifications/i)).toBeInTheDocument()
  })

  it('renders one row per item in the list', async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [
      row({ id: 1, message: 'alpha', full_message: 'alpha long', created_at: 2 }),
      row({ id: 2, message: 'beta', full_message: 'beta long', type: 'error', source: 'ai', created_at: 1 }),
    ]})
    await openDrawer()
    expect(await screen.findByText('alpha')).toBeInTheDocument()
    expect(await screen.findByText('beta')).toBeInTheDocument()
  })

  it('clicking the body toggles expanded and shows the full message', async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [
      row({ id: 1, message: 'short', full_message: 'this is the long version' }),
    ]})
    await openDrawer()
    const body = await screen.findByText('short')
    expect(screen.queryByText('this is the long version')).not.toBeInTheDocument()
    fireEvent.click(body)
    expect(screen.getByText('this is the long version')).toBeInTheDocument()
  })

  it('clicking X calls dismiss', async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [row({ id: 42, message: 'a' })] })
    mockApi.notificationsDismiss.mockResolvedValue({ ok: true })
    await openDrawer()
    fireEvent.click(await screen.findByLabelText('Dismiss group'))
    expect(mockApi.notificationsDismissMany).toHaveBeenCalledWith({ ids: [42] })
  })

  it('clicking the backdrop calls close', async () => {
    await openDrawer()
    fireEvent.click(await screen.findByTestId('notif-backdrop'))
    expect(screen.queryByTestId('notif-backdrop')).not.toBeInTheDocument()
  })

  it('pressing Esc calls close', async () => {
    await openDrawer()
    expect(await screen.findByTestId('notif-backdrop')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('notif-backdrop')).not.toBeInTheDocument()
  })
})

describe('NotificationDrawer panel tabs', () => {
  it('opens on the notifications panel', async () => {
    await openDrawer()
    expect(screen.getByRole('tab', { name: /notifications/i })).toHaveAttribute('aria-selected', 'true')
  })

  it('shows the queue panel only after clicking the Queue tab', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, type: 'score_fit', jobId: 7 })])
    await openDrawer()
    // Notifications is the default view; the queue is not rendered yet.
    expect(screen.queryByText('Score fit')).not.toBeInTheDocument()
    expect(mockApi.listAIQueue).not.toHaveBeenCalled()

    await showQueueTab()
    expect(await screen.findByText('Score fit')).toBeInTheDocument()
    expect(mockApi.listAIQueue).toHaveBeenCalled()
  })

  it('switches back to the notifications panel', async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [
      row({ id: 1, message: 'a notification' }),
    ]})
    await openDrawer()
    await showQueueTab()
    await screen.findByText(/no queued tasks/i)

    fireEvent.click(screen.getByRole('tab', { name: /notifications/i }))
    expect(await screen.findByText('a notification')).toBeInTheDocument()
  })

  it('renders queued tasks in the order returned by the main process', async () => {
    // The main process already applies pick order (score_fit first,
    // then fit DESC). The panel must not re-sort — doing so in the
    // renderer is exactly the drift this design avoids.
    mockApi.listAIQueue.mockResolvedValue([
      item({ id: 1, type: 'score_fit', jobId: 7 }),
      item({ id: 2, type: 'verify', jobId: 8 }),
      item({ id: 3, type: 'tailor_job_docs', jobId: 9 }),
    ])
    await openDrawer()
    await showQueueTab()
    const labels = await screen.findAllByTestId('queue-task-label')
    expect(labels.map((el) => el.textContent)).toEqual([
      'Score fit',
      'Verify document',
      'Generate CV + cover letter',
    ])
  })

  it('shows the job id so a task can be traced back to its job', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, type: 'verify', jobId: 42 })])
    await openDrawer()
    await showQueueTab()
    expect(await screen.findByText(/job 42/i)).toBeInTheDocument()
  })

  it('shows the empty state when nothing is queued', async () => {
    mockApi.listAIQueue.mockResolvedValue([])
    await openDrawer()
    await showQueueTab()
    expect(await screen.findByText(/no queued tasks/i)).toBeInTheDocument()
  })

  it('shows a queued task count in the Queue tab', async () => {
    mockApi.listAIQueue.mockResolvedValue([
      item({ id: 1, type: 'score_fit', jobId: 7 }),
      item({ id: 2, type: 'verify', jobId: 8 }),
    ])
    await openDrawer()
    await showQueueTab()
    await screen.findByText('Score fit')
    expect(screen.getByRole('tab', { name: /queue/i })).toHaveTextContent('2')
  })

  it('shows the status line for a processing task', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, status: 'processing' })])
    await openDrawer()
    await showQueueTab()
    expect(await screen.findByText(/processing/i)).toBeInTheDocument()
  })

  it('shows a concise failure line for a failed task, not the provider error dump', async () => {
    // The stored error is the aggregated dump of every model tried. It is
    // the row's record of why and the log has the detail, but it is not
    // something a user can act on: the status line says what happened, the
    // Retry button is what they can do about it.
    mockApi.listAIQueue.mockResolvedValue([
      item({
        id: 1,
        status: 'failed',
        attempts: 3,
        autoRevives: 3,
        lastError: 'Tailored cv failed validation: All 10 configured AI models failed — errors: DeepSeek V4.1 Flash: rate limited (429)'
      })
    ])
    await openDrawer()
    await showQueueTab()
    expect(await screen.findByText(/failed \(3 attempts\)/i)).toBeInTheDocument()
    expect(screen.queryByText(/configured AI models failed/i)).toBeNull()
    expect(screen.queryByText(/rate limited/i)).toBeNull()
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument()
  })

  it('offers Retry for a failed task and for a waiting one that carries an error', async () => {
    mockApi.listAIQueue.mockResolvedValue([
      item({ id: 1, type: 'verify', jobId: 1, status: 'failed', autoRevives: 3 }),
      // Nothing went wrong yet: no button.
      item({ id: 2, type: 'verify', jobId: 2, status: 'pending' }),
      // Parked or waiting after an error: the user can re-ask for it now.
      item({ id: 3, type: 'verify', jobId: 3, status: 'pending', lastError: 'All configured AI models are rate limited' })
    ])
    await openDrawer()
    await showQueueTab()
    await screen.findByText(/failed/i)
    expect(screen.getAllByRole('button', { name: /retry/i })).toHaveLength(2)
  })

  it('retrying a failed task calls the retry API and refreshes the list', async () => {
    const retried = [item({ id: 1, type: 'verify', jobId: 1, status: 'pending' })]
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, type: 'verify', jobId: 1, status: 'failed' })])
    mockApi.retryAIQueueItem.mockResolvedValue(retried)
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /retry/i }))
    expect(mockApi.retryAIQueueItem).toHaveBeenCalledWith(1)
    // The response replaces the list — the task is no longer failed.
    await waitFor(() => {
      expect(screen.queryByText(/failed/i)).not.toBeInTheDocument()
    })
  })

  it('removing a task calls the remove API', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 5, type: 'verify', jobId: 1 })])
    mockApi.removeAIQueueItem.mockResolvedValue([])
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /remove/i }))
    expect(mockApi.removeAIQueueItem).toHaveBeenCalledWith(5)
    await waitFor(() => {
      expect(screen.getByText(/no queued tasks/i)).toBeInTheDocument()
    })
  })

  it('surfaces an error when a queue call fails', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, type: 'verify', jobId: 1, status: 'failed', autoRevives: 3 })])
    mockApi.retryAIQueueItem.mockResolvedValue({ error: 'boom' })
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /retry/i }))
    // The failed row survives the rejected call rather than vanishing.
    expect(await screen.findByText(/failed/i)).toBeInTheDocument()
  })

  it('hides the notifications-only Dismiss all control on the Queue tab', async () => {
    await openDrawer()
    expect(screen.getByRole('button', { name: /clear all notifications/i })).toBeInTheDocument()
    await showQueueTab()
    expect(screen.queryByRole('button', { name: /clear all notifications/i })).not.toBeInTheDocument()
  })

  it('closes on Escape from the Queue tab', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, type: 'verify', jobId: 1 })])
    await openDrawer()
    await showQueueTab()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('notif-backdrop')).not.toBeInTheDocument()
  })
})

describe('NotificationDrawer queue polling', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
  afterEach(() => vi.useRealTimers())

  it('refreshes the queue periodically while the panel is open', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, type: 'score_fit', jobId: 7 })])
    await openDrawer()
    await showQueueTab()
    await screen.findByText('Score fit')
    const callsAfterOpen = mockApi.listAIQueue.mock.calls.length

    await vi.advanceTimersByTimeAsync(10000)
    expect(mockApi.listAIQueue.mock.calls.length).toBeGreaterThan(callsAfterOpen)
  })

  it('does not poll before the Queue tab is opened', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, type: 'score_fit', jobId: 7 })])
    await openDrawer()
    await vi.advanceTimersByTimeAsync(30000)
    expect(mockApi.listAIQueue).not.toHaveBeenCalled()
  })

  it('stops polling once the drawer is closed', async () => {
    mockApi.listAIQueue.mockResolvedValue([item({ id: 1, type: 'score_fit', jobId: 7 })])
    await openDrawer()
    await showQueueTab()
    await screen.findByText('Score fit')
    const calls = mockApi.listAIQueue.mock.calls.length

    fireEvent.keyDown(document, { key: 'Escape' })
    await vi.advanceTimersByTimeAsync(30000)
    expect(mockApi.listAIQueue.mock.calls.length).toBe(calls)
  })
})

describe('queue task formatting', () => {
  it('labels every queue type the main process can emit', () => {
    const types: AIQueueItem['type'][] = [
      'generate_cv', 'generate_cover_letter', 'regenerate_section',
      'verify', 'tailor_job_docs', 'score_fit',
    ]
    for (const type of types) {
      const label = queueItemLabel(item({ type, sectionName: 'summary' }))
      expect(label, `type ${type} needs a label`).toBeTruthy()
      expect(label).not.toMatch(/undefined/)
    }
  })

  it('includes the section name for a section regeneration', () => {
    expect(queueItemLabel(item({ type: 'regenerate_section', sectionName: 'summary' })))
      .toContain('summary')
  })

  it('describes a pending task as pending', () => {
    expect(queueItemStatusText(item())).toBe('Pending')
  })

  it('describes an in-flight task as processing', () => {
    expect(queueItemStatusText(item({ status: 'processing' }))).toMatch(/processing/i)
  })

  it('reports the attempt count for a task with no recovery budget left', () => {
    expect(queueItemStatusText(item({ status: 'failed', attempts: 4, autoRevives: 3 })))
      .toContain('Failed (4 attempts)')
  })

  it('counts down to the next retry for a backing-off task', () => {
    const now = 1_000_000
    const text = queueItemStatusText(item({ attempts: 2, nextRetryAt: now + 30_000 }), now)
    expect(text).toBe('Retry in 30s (attempt 2)')
  })

  it('never reports a negative wait for a task whose retry time has passed', () => {
    const now = 1_000_000
    const text = queueItemStatusText(item({ attempts: 1, nextRetryAt: now - 5_000 }), now)
    expect(text).toBe('Retry in 0s (attempt 1)')
  })
})

describe('queue task automatic recovery', () => {
  const now = 1_700_000_000_000

  it('offers an automatic retry for a failed task with budget left', () => {
    const text = queueItemStatusText(
      item({ status: 'failed', attempts: 5, autoRevives: 0, nextRetryAt: now + 1_800_000 }), now
    )
    expect(text).toMatch(/auto-retry/i)
    expect(text).toMatch(/30m/)
  })

  it('marks the automatic retry as best effort rather than promised', () => {
    // Revival only happens if a queue pass actually reaches the row: the
    // app has to be running, and the row has to still be there. A label
    // that reads as a guarantee turns any one of those into an apparent
    // lie about the app.
    const text = queueItemStatusText(
      item({ status: 'failed', attempts: 5, autoRevives: 1, nextRetryAt: now + 1_800_000 }), now
    )
    expect(text).toMatch(/best effort/i)
    expect(text).not.toMatch(/^retrying automatically/i)
  })

  it('flags a task that has spent its revive budget as needing attention', () => {
    const text = queueItemStatusText(
      item({ status: 'failed', attempts: 5, autoRevives: 3, nextRetryAt: 0 }), now
    )
    expect(text).toMatch(/needs attention/i)
    expect(text).not.toMatch(/auto-retry/i)
  })

  it('shows a revived task as recovered rather than plain pending', () => {
    const text = queueItemStatusText(item({ attempts: 0, autoRevives: 1 }), now)
    expect(text).toMatch(/recovered/i)
    expect(text).toMatch(/round 2/i)
  })

  it('keeps a fresh task reading as simply pending', () => {
    expect(queueItemStatusText(item({ attempts: 0 }), now)).toBe('Pending')
  })

  it('renders an hours-long wait in hours', () => {
    const text = queueItemStatusText(
      item({ status: 'failed', attempts: 5, autoRevives: 1, nextRetryAt: now + 7_200_000 }), now
    )
    expect(text).toMatch(/2h/)
  })

  it('renders a due task as due for an automatic retry', () => {
    const text = queueItemStatusText(
      item({ status: 'failed', attempts: 5, autoRevives: 1, nextRetryAt: now - 1 }), now
    )
    expect(text).toMatch(/auto-retry due/i)
    expect(text).toMatch(/best effort/i)
  })
})

describe('queue task wait formatting at real cooldowns', () => {
  const now = 1_700_000_000_000
  const failed = (extra: Partial<AIQueueItem>) =>
    item({ status: 'failed', attempts: 5, autoRevives: 0, nextRetryAt: now, ...extra })

  it('shows a four-hour cooldown in hours, not seconds', () => {
    // 4h as "14400s" was the failure mode when the cooldown was tuned;
    // formatWait has to scale with whatever the constant becomes.
    const text = queueItemStatusText(failed({ nextRetryAt: now + 4 * 60 * 60 * 1000 }), now)
    expect(text).toBe('Auto-retry in 4h (best effort)')
  })

  it('shows a one-hour cooldown in hours', () => {
    expect(queueItemStatusText(failed({ nextRetryAt: now + 60 * 60 * 1000 }), now))
      .toBe('Auto-retry in 1h (best effort)')
  })

  it('rounds a partial hour up so it never reads as already due', () => {
    expect(queueItemStatusText(failed({ nextRetryAt: now + 90 * 60 * 1000 }), now))
      .toBe('Auto-retry in 2h (best effort)')
  })
})

describe('Clear queue', () => {
  const threeTasks = [
    item({ id: 1, type: 'score_fit', jobId: 7 }),
    item({ id: 2, type: 'verify', jobId: 8 }),
    item({ id: 3, type: 'tailor_job_docs', jobId: 9 }),
  ]

  const realConfirm = window.confirm
  afterEach(() => {
    // vi.clearAllMocks() does NOT undo a direct property assignment, so
    // without this every later test in the file inherited a stubbed
    // confirm (and the file failed under --sequence.shuffle).
    window.confirm = realConfirm
  })

  function stubConfirm(result: boolean) {
    const spy = vi.fn(() => result)
    window.confirm = spy as unknown as typeof window.confirm
    return spy
  }

  beforeEach(() => {
    mockApi.clearAIQueue = vi.fn().mockResolvedValue({ removed: 3, queue: [] })
    // @ts-expect-error - test mock
    globalThis.window.api = mockApi
  })

  it('is only offered on the Queue tab', async () => {
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    await openDrawer()
    expect(screen.queryByRole('button', { name: /clear queue/i })).not.toBeInTheDocument()
    await showQueueTab()
    expect(await screen.findByRole('button', { name: /clear queue/i })).toBeInTheDocument()
  })

  it('does nothing without asking first', async () => {
    // Stubbed explicitly: without this the test passed only because
    // jsdom's unimplemented confirm() returns undefined, and it fails
    // under --sequence.shuffle by inheriting another test's stub.
    const confirmSpy = stubConfirm(false)
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /clear queue/i }))
    // The dialog is what gates it, and declining is what stops it.
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(mockApi.clearAIQueue).not.toHaveBeenCalled()
    expect(await screen.findByText('Score fit')).toBeInTheDocument()
  })

  it('states the count so the user confirms a size, not just an action', async () => {
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    const confirmSpy = stubConfirm(false)
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /clear queue/i }))
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('3 queued tasks'))
  })

  it('clears exactly once when confirmed', async () => {
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    stubConfirm(true)
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /clear queue/i }))
    await waitFor(() => expect(mockApi.clearAIQueue).toHaveBeenCalledTimes(1))
  })

  it('ignores a second click while the clear is in flight', async () => {
    let resolve!: (v: { removed: number; queue: AIQueueItem[] }) => void
    mockApi.clearAIQueue = vi.fn(() => new Promise((r) => { resolve = r }))
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    stubConfirm(true)
    await openDrawer()
    await showQueueTab()
    const btn = await screen.findByRole('button', { name: /clear queue/i })
    fireEvent.click(btn)
    await waitFor(() => expect(btn).toBeDisabled())
    fireEvent.click(btn)
    expect(mockApi.clearAIQueue).toHaveBeenCalledTimes(1)
    resolve({ removed: 3, queue: [] })
  })

  it('empties the panel from the response rather than guessing', async () => {
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    stubConfirm(true)
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /clear queue/i }))
    expect(await screen.findByText(/no queued tasks/i)).toBeInTheDocument()
    expect(screen.queryByText('Score fit')).not.toBeInTheDocument()
  })

  it('is disabled when there is nothing to clear', async () => {
    mockApi.listAIQueue.mockResolvedValue([])
    await openDrawer()
    await showQueueTab()
    const btn = await screen.findByRole('button', { name: /clear queue/i })
    expect(btn).toBeDisabled()
  })

  it('keeps the queue visible when the clear call fails', async () => {
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    mockApi.clearAIQueue = vi.fn().mockRejectedValue(new Error('ipc down'))
    stubConfirm(true)
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /clear queue/i }))
    // A failed clear must not blank the panel and imply success.
    expect(await screen.findByText('Score fit')).toBeInTheDocument()
  })

  it('tells the user how many tasks were removed, from the main process count', async () => {
    // The rendered list is polled and can be stale, so the announced
    // number has to come from the response, not queue.length.
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    mockApi.clearAIQueue = vi.fn().mockResolvedValue({ removed: 1, queue: [] })
    stubConfirm(true)
    render(
      <NotificationsProvider>
        <Notifications />
        <OpenButton />
        <NotificationDrawer />
      </NotificationsProvider>
    )
    fireEvent.click(screen.getByText('open'))
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /clear queue/i }))
    expect(await screen.findByText('Cleared 1 queued task.')).toBeInTheDocument()
  })

  it('reports the failure rather than silently doing nothing', async () => {
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    mockApi.clearAIQueue = vi.fn().mockRejectedValue(new Error('ipc down'))
    stubConfirm(true)
    render(
      <NotificationsProvider>
        <Notifications />
        <OpenButton />
        <NotificationDrawer />
      </NotificationsProvider>
    )
    fireEvent.click(screen.getByText('open'))
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /clear queue/i }))
    expect(await screen.findByText('Could not clear the queue')).toBeInTheDocument()
  })

  it('recovers the button after a failed clear', async () => {
    mockApi.listAIQueue.mockResolvedValue(threeTasks)
    mockApi.clearAIQueue = vi.fn().mockRejectedValue(new Error('ipc down'))
    stubConfirm(true)
    await openDrawer()
    await showQueueTab()
    fireEvent.click(await screen.findByRole('button', { name: /clear queue/i }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /clear queue/i })).not.toBeDisabled()
    })
  })
})

describe('QueuePanel job labelling', () => {
  beforeEach(() => {
    mockApi.listAIQueue.mockResolvedValue([])
  })

  it('shows the job title and company instead of a bare id', async () => {
    mockApi.listAIQueue.mockResolvedValue([
      { ...item({ id: 1, type: 'score_fit', jobId: 42 }), jobTitle: 'Senior Engineer', jobCompany: 'Acme' }
    ])
    await openDrawer()
    await showQueueTab()
    expect(await screen.findByText('Senior Engineer - Acme')).toBeInTheDocument()
    expect(screen.queryByText(/Job 42/)).not.toBeInTheDocument()
  })

  it('falls back to the job id when the job has been deleted', async () => {
    mockApi.listAIQueue.mockResolvedValue([
      { ...item({ id: 1, type: 'score_fit', jobId: 42 }), jobTitle: null, jobCompany: null }
    ])
    await openDrawer()
    await showQueueTab()
    expect(await screen.findByText(/Job 42/)).toBeInTheDocument()
  })

  it('falls back to the id when the job exists but has no title', async () => {
    mockApi.listAIQueue.mockResolvedValue([
      { ...item({ id: 1, jobId: 42 }), jobTitle: '', jobCompany: '' }
    ])
    await openDrawer()
    await showQueueTab()
    expect(await screen.findByText(/Job 42/)).toBeInTheDocument()
  })
})

describe('QueuePanel windowed rendering', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...item({ id: i + 1, type: 'verify' as const, jobId: i + 1 }),
      jobTitle: `Role ${i + 1}`,
      jobCompany: `Co ${i + 1}`
    }))

  /**
   * The panel's paging control, found by its label text.
   *
   * `queryByRole('button', { name })` rebuilds the whole accessibility tree
   * and recomputes an accessible name for every element; on a rendered queue
   * that costs ~99ms per call against ~2ms here. The paging tests below sit
   * on 150- and 880-row queues and call this in a loop, so the role query was
   * most of their runtime and most of their risk against the 5s test timeout.
   * The control's accessible name is asserted directly by role in the rest of
   * this file, on the small queues where that is cheap.
   */
  function pagingControl(label: RegExp): HTMLButtonElement | null {
    for (const button of Array.from(document.querySelectorAll('button'))) {
      if (label.test(button.textContent ?? '')) return button
    }
    return null
  }

  async function findPagingControl(label: RegExp): Promise<HTMLButtonElement> {
    // The queue tab renders asynchronously after the tab click, so wait for
    // the control the same way `findByRole` did before this was a text query.
    await waitFor(() => expect(pagingControl(label)).not.toBeNull())
    return pagingControl(label) as HTMLButtonElement
  }

  beforeEach(() => {
    mockApi.listAIQueue.mockResolvedValue([])
  })

  it('does not put hundreds of rows in the DOM at once', async () => {
    // 880 rows re-render on every 10s poll; a full list teardown and
    // rebuild on the main thread is what made the panel janky.
    mockApi.listAIQueue.mockResolvedValue(many(880))
    await openDrawer()
    await showQueueTab()
    await screen.findByText('Role 1 - Co 1')
    const rendered = screen.getAllByTestId('queue-task')
    expect(rendered.length).toBeLessThan(200)
    expect(rendered.length).toBeGreaterThan(0)
  })

  it('says how many tasks are not on screen yet', async () => {
    mockApi.listAIQueue.mockResolvedValue(many(880))
    await openDrawer()
    await showQueueTab()
    expect(await screen.findByText(/show 8\d\d more/i)).toBeInTheDocument()
  })

  it('reveals the next page when asked', async () => {
    mockApi.listAIQueue.mockResolvedValue(many(880))
    await openDrawer()
    await showQueueTab()
    await screen.findByText('Role 1 - Co 1')
    const before = screen.getAllByTestId('queue-task').length
    fireEvent.click(await findPagingControl(/show \d+ more/i))
    const after = screen.getAllByTestId('queue-task').length
    expect(after).toBeGreaterThan(before)
  })

  it('reaches the last row after paging through', async () => {
    // 150 rather than 880: this asserts the paging reaches the end, and
    // mounting 880 rows in jsdom costs ~14s on its own.
    mockApi.listAIQueue.mockResolvedValue(many(150))
    await openDrawer()
    await showQueueTab()
    await screen.findByText('Role 1 - Co 1')
    for (let i = 0; i < 10; i++) {
      const btn = pagingControl(/show \d+ more/i)
      if (!btn) break
      fireEvent.click(btn)
    }
    expect(await screen.findByText('Role 150 - Co 150')).toBeInTheDocument()
  })

  it('offers no paging control when everything fits', async () => {
    mockApi.listAIQueue.mockResolvedValue(many(3))
    await openDrawer()
    await showQueueTab()
    expect(pagingControl(/show \d+ more/i)).toBeNull()
  })

  it('collapses the window back down when the queue shrinks', async () => {
    mockApi.listAIQueue.mockResolvedValue(many(880))
    await openDrawer()
    await showQueueTab()
    await screen.findByText('Role 1 - Co 1')
    fireEvent.click(await findPagingControl(/show \d+ more/i))
    expect(screen.getAllByTestId('queue-task').length).toBeGreaterThan(60)

    // Switching away and back re-fetches; the store now has 3 items.
    mockApi.listAIQueue.mockResolvedValue(many(3))
    fireEvent.click(screen.getByRole('tab', { name: /notifications/i }))
    fireEvent.click(screen.getByRole('tab', { name: /queue/i }))
    expect(await screen.findByText('Role 3 - Co 3')).toBeInTheDocument()
    // And the paging control is gone, since everything now fits.
    expect(pagingControl(/show \d+ more/i)).toBeNull()
  })

  it('gives the paging control an accessible name', async () => {
    // The tests above reach the control by label text instead of through the
    // accessibility tree, which is only safe while something still holds it
    // to being reachable by name. Three rows: no paging needed.
    mockApi.listAIQueue.mockResolvedValue(many(3))
    await openDrawer()
    await showQueueTab()
    await screen.findByText('Role 1 - Co 1')
    expect(screen.queryByRole('button', { name: /show \d+ more/i })).not.toBeInTheDocument()

    // 90 rows: one page, one click from the end, so both controls exist at
    // once once the window has grown past the first page.
    mockApi.listAIQueue.mockResolvedValue(many(90))
    fireEvent.click(screen.getByRole('tab', { name: /notifications/i }))
    fireEvent.click(screen.getByRole('tab', { name: /queue/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Show 30 more' }))
    expect(screen.getByRole('button', { name: 'Show fewer' })).toBeInTheDocument()
  })
})

describe('job completion rollup', () => {
  const ROLLUP = 'success|ai|jobs'

  function completion(id: number, jobId: number, message: string, createdAt: number): NotificationRow {
    return row({
      id,
      message,
      type: 'success',
      source: 'ai',
      group_key: `success|ai|job ${jobId}`,
      parent_group_key: ROLLUP,
      created_at: createdAt,
    })
  }

  it('shows one Tasks finished line, and the job stacks only after expanding it', async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [
      completion(1, 7, 'Staff Engineer - Acme', 1),
      completion(2, 8, 'Designer - Globex', 2),
    ]})
    await openDrawer()

    expect(await screen.findByText('Tasks finished')).toBeInTheDocument()
    // The per-job lines are inside the rollup, not on the top-level list.
    expect(screen.queryByText('Staff Engineer - Acme')).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Tasks finished'))
    expect(await screen.findByText('Staff Engineer - Acme')).toBeInTheDocument()
    expect(screen.getByText('Designer - Globex')).toBeInTheDocument()
  })

  it('says Task finished when the rollup holds one job', async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [completion(1, 7, 'Staff Engineer - Acme', 1)] })
    await openDrawer()
    expect(await screen.findByText('Task finished')).toBeInTheDocument()
  })

  it('dismissing the rollup dismisses every occurrence inside it', async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [
      completion(1, 7, 'Staff Engineer - Acme', 1),
      completion(2, 7, 'Staff Engineer - Acme', 2),
      completion(3, 8, 'Designer - Globex', 3),
    ]})
    mockApi.notificationsDismissMany.mockResolvedValue({ updated: 3 })
    await openDrawer()

    fireEvent.click(await screen.findByLabelText('Dismiss all job completion notifications'))
    // Every id, in the drawer's own newest-first order - the set is what
    // matters, the order is just where they were found.
    const { ids } = mockApi.notificationsDismissMany.mock.calls[0][0]
    expect([...ids].sort()).toEqual([1, 2, 3])
  })
})

describe('how long ago', () => {
  const NOW = new Date('2026-12-15T12:00:00Z').getTime()

  // The clock is fixed rather than faked: the drawer reads Date.now() at
  // mount and on its minute tick, and no timer behaviour is under test -
  // only what a given distance from now is called.
  function mockClock(): void {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
  }

  afterEach(() => vi.restoreAllMocks())

  it('shows time ago while collapsed, and the exact time once expanded', async () => {
    mockClock()
    const created = NOW - (2 * 3_600_000 + 14 * 60_000)
    mockApi.notificationsList.mockResolvedValue({ rows: [
      row({ id: 1, message: 'alpha', full_message: 'alpha long', created_at: created }),
    ]})
    await openDrawer()

    expect(await screen.findByText(/2 hours and 14 mins ago/)).toBeInTheDocument()
    // The summary dropped the exact timestamp; expanding is what brings it back.
    expect(screen.queryByText(new Date(created).toLocaleString())).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('alpha'))
    expect(screen.getByText(new Date(created).toLocaleString())).toBeInTheDocument()
  })

  it('rounds to just now, mins, hours and days', async () => {
    mockClock()
    mockApi.notificationsList.mockResolvedValue({ rows: [
      row({ id: 1, message: 'a', created_at: NOW - 30_000 }),
      row({ id: 2, message: 'b', created_at: NOW - 60_000 }),
      row({ id: 3, message: 'c', created_at: NOW - 5 * 60_000 }),
      row({ id: 4, message: 'd', created_at: NOW - 3_600_000 }),
      row({ id: 5, message: 'e', created_at: NOW - 3 * 86_400_000 }),
    ]})
    await openDrawer()

    expect(await screen.findByText(/just now/)).toBeInTheDocument()
    expect(screen.getByText(/1 min ago/)).toBeInTheDocument()
    expect(screen.getByText(/5 mins ago/)).toBeInTheDocument()
    expect(screen.getByText(/1 hour ago/)).toBeInTheDocument()
    expect(screen.getByText(/3 days ago/)).toBeInTheDocument()
  })
})

describe('the fit orb', () => {
  const JOB = { job_id: 7, job_title: 'Staff Engineer', job_company: 'Acme', job_location: null }

  function jobRow(): NotificationRow {
    return row({
      id: 1,
      message: 'Staff Engineer - Acme',
      type: 'success',
      source: 'ai',
      group_key: 'success|ai|job 7',
      job: JOB,
    })
  }

  it("shows the job table's orb beside the job name, coloured by its score", async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [jobRow()] })
    mockApi.listJobs.mockResolvedValue([{ id: 7, score: 0.85 }])
    await openDrawer()

    await screen.findByText('Staff Engineer - Acme')
    const orb = document.querySelector('.fit-dot')
    expect(orb).not.toBeNull()
    // 0.85 lands in the green band, same thresholds as JobsPage.
    expect(orb).toHaveStyle({ background: '#22c55e', width: '8px', height: '8px', borderRadius: '50%' })
  })

  it('shows no orb for an unscored job', async () => {
    mockApi.notificationsList.mockResolvedValue({ rows: [jobRow()] })
    mockApi.listJobs.mockResolvedValue([{ id: 7, score: null }])
    await openDrawer()

    await screen.findByText('Staff Engineer - Acme')
    expect(document.querySelector('.fit-dot')).toBeNull()
  })
})
