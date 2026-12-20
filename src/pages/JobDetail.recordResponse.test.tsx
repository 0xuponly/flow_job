/**
 * Recording an employer's response from the job page.
 *
 * The outcome funnel is only as real as `response_at`, and this modal is
 * the one place a person can state it. What these pin:
 *
 *  - a kind maps to BOTH the job status and the application status, and
 *    the response timestamp is stamped through `queueMarkResponse`
 *    (the same IPC the apply queue uses), so the funnel and the pipeline
 *    cannot disagree about whether the employer answered;
 *  - the interview's scheduled time is its own input. The response is
 *    when the employer answered; the interview is when it happens, and a
 *    response today may schedule one next week. Reusing the response date
 *    would silently book the interview in the past;
 *  - the button survives a first response (the `follow_up` state) so a
 *    screen can be followed by an interview, and disappears once the
 *    pipeline is in a later state where the response is already known.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import JobDetail from './JobDetail'
import type { Job } from '../types'

function noop(): void {}

function job(over: Partial<Job> = {}): Job {
  return {
    id: 1,
    title: 'Alpha Engineer',
    company: 'AlphaCo',
    location: 'Berlin',
    status: 'applied',
    description: 'React and TypeScript.',
    response_at: null,
    created_at: new Date().toISOString(),
    url: 'https://example.com/job/1',
    ...over
  } as Job
}

function installApi(overrides: Record<string, unknown>): void {
  const api: Record<string, unknown> = {
    getOrCreateApplication: vi.fn(async () => ({ id: 1, job_id: 1, notes: null })),
    listDocuments: vi.fn(async () => []),
    getJob: vi.fn(async () => job()),
    updateApplication: vi.fn(async () => ({ id: 1 })),
    updateJob: vi.fn(async () => job()),
    queueMarkResponse: vi.fn(async () => undefined),
    createInterview: vi.fn(async () => ({ id: 1 })),
    verifyDocument: vi.fn(async () => ({ kind: 'review', score: 90, passed: true, feedback: 'ok' })),
    tailorDocument: vi.fn(async () => ({ queued: true })),
    extractJobKeywords: vi.fn(async () => ({ keywords: [], refinedByLlm: false, unknownPhrases: [] })),
    refineJobKeywords: vi.fn(async () => ({ keywords: [], refinedByLlm: false, unknownPhrases: [] })),
    listBlacklistedCompanies: vi.fn(async () => []),
    notificationsAdd: vi.fn(async () => ({ id: 1 })),
    notificationsList: vi.fn(async () => ({ rows: [] })),
    ...overrides
  }
  for (const [button, automatic] of [
    ['verifyDocument', 'autoVerifyDocument'],
    ['tailorDocument', 'autoTailorDocument']
  ] as const) {
    if (!(automatic in overrides)) api[automatic] = api[button]
  }
  ;(window as unknown as { api: unknown }).api = api
}

function renderDetail(over: Partial<Job> = {}) {
  return render(
    <JobDetail
      job={job(over)}
      onBack={noop}
      onUpdate={noop}
      onDelete={noop}
      filteredJobIds={[1]}
      onNavigateSibling={noop}
    />
  )
}

async function openResponseModal(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Record response' }))
}

beforeAll(() => {
  ;(globalThis as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => cleanup())
afterEach(() => cleanup())

describe('recording a response', () => {
  it('records a rejection as a status change plus a response timestamp', async () => {
    const updateJob = vi.fn(async () => job())
    const queueMarkResponse = vi.fn(async () => undefined)
    const updateApplication = vi.fn(async () => ({ id: 1 }))
    installApi({
      updateJob,
      queueMarkResponse,
      updateApplication,
      getOrCreateApplication: vi.fn(async () => ({ id: 7, job_id: 1, notes: 'Applied via portal' }))
    })
    renderDetail()
    await openResponseModal()

    fireEvent.change(screen.getByLabelText('Response kind'), { target: { value: 'rejected' } })
    fireEvent.change(screen.getByLabelText('Response date'), { target: { value: '2026-03-04' } })
    fireEvent.change(screen.getByLabelText('Response note'), { target: { value: 'Position filled' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save response' }))

    await waitFor(() => expect(updateJob).toHaveBeenCalledWith(1, { status: 'rejected' }))
    // Local midnight, because the date input is a local calendar day; the
    // bare `YYYY-MM-DD` parse would be UTC and could display as the day before.
    expect(queueMarkResponse).toHaveBeenCalledWith(1, new Date('2026-03-04T00:00:00').getTime())
    // The application's notes are the running history, so the response note
    // is appended rather than replacing what the apply step wrote.
    expect(updateApplication).toHaveBeenCalledWith(7, {
      status: 'rejected',
      notes: 'Applied via portal\nPosition filled'
    })
  })

  it('schedules an interview at its own time, not at the response date', async () => {
    const createInterview = vi.fn(async () => ({ id: 5 }))
    const queueMarkResponse = vi.fn(async () => undefined)
    installApi({ createInterview, queueMarkResponse })
    renderDetail()
    await openResponseModal()

    fireEvent.change(screen.getByLabelText('Response kind'), { target: { value: 'interview' } })
    fireEvent.change(screen.getByLabelText('Response date'), { target: { value: '2026-03-04' } })
    // The response arrived in March; the interview is booked for April.
    fireEvent.change(screen.getByLabelText('Interview time'), { target: { value: '2026-04-12T15:30' } })
    fireEvent.change(screen.getByLabelText('Response note'), { target: { value: 'Panel interview' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save response' }))

    await waitFor(() =>
      expect(createInterview).toHaveBeenCalledWith(
        1,
        new Date('2026-04-12T15:30').toISOString(),
        'video',
        60,
        undefined,
        undefined,
        'Panel interview'
      )
    )
    // The response itself is still stamped with the day it was received.
    expect(queueMarkResponse).toHaveBeenCalledWith(1, new Date('2026-03-04T00:00:00').getTime())
  })

  it('keeps the button reachable after a first response while still in follow-up', async () => {
    const responseAt = new Date('2026-02-02T10:00:00').getTime()
    installApi({ getJob: vi.fn(async () => job({ status: 'follow_up', response_at: responseAt })) })
    renderDetail({ status: 'follow_up', response_at: responseAt })

    expect(await screen.findByRole('button', { name: 'Record response' })).toBeInTheDocument()
  })

  it('disables save while the writes are in flight', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    installApi({ updateJob: vi.fn(() => held.then(() => job())) })
    renderDetail()
    await openResponseModal()

    fireEvent.click(screen.getByRole('button', { name: 'Save response' }))
    // A second click while the first is still writing would stamp the
    // response twice and append the note twice.
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()

    release()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Saving…' })).not.toBeInTheDocument())
  })

  it('shows the recorded response and hides the button once the pipeline moved past follow-up', async () => {
    const responseAt = new Date('2026-02-02T10:00:00').getTime()
    const stored = job({ status: 'offer', response_at: responseAt })
    installApi({ getJob: vi.fn(async () => stored) })
    renderDetail({ status: 'offer', response_at: responseAt })

    expect(
      await screen.findByText(`Response received ${new Date(responseAt).toLocaleDateString()}`)
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record response' })).not.toBeInTheDocument()
  })
})
