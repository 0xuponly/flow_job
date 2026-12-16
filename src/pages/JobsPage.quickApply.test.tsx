import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { render, act, screen, waitFor } from '@testing-library/react'
import JobsPage from './JobsPage'
import { api } from '../api'

// jsdom doesn't implement ResizeObserver; JobsPage's sticky-header effect
// constructs one.
beforeAll(() => {
  ;(globalThis as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const job = (id: number) => ({
  id,
  title: `Engineer ${id}`,
  company: 'Acme',
  location: 'Vancouver, BC, CA',
  status: 'new',
  score: 0.5,
  date_posted: null,
  last_updated: '2026-01-01',
  salary_range: null,
  url: `https://example.com/${id}`,
  description: 'desc',
  source: 'LinkedIn',
  notes: ''
})

const doc = (id: number, jobId: number, type: 'cv' | 'cover_letter') => ({
  id,
  job_id: jobId,
  type,
  title: `Doc ${id}`,
  content: 'x'
})

vi.mock('../api', () => {
  const noopAsync = async () => null
  const noopSubscribe = () => () => {}
  return {
    api: {
      listJobs: vi.fn(async () => [job(1)]),
      searchJobs: vi.fn(async () => []),
      backfillJobDates: vi.fn(async () => 0),
      getSettings: vi.fn(async () => ({ base_cv: 'My base CV' })),
      listDocuments: vi.fn(async () => []),
      onJobScoreUpdated: noopSubscribe,
      onJobImported: noopSubscribe,
      dedupeJobs: vi.fn(async () => ({ removedIds: [] })),
      tailorQuickApply: vi.fn(async () => ({ queued: true })),
      updateJob: noopAsync,
      deleteJob: noopAsync
    }
  }
})

async function renderPage() {
  await act(async () => {
    render(<JobsPage />)
  })
}

describe('JobsPage Quick Apply availability', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('greys out Quick Apply when the job already has a CV and a cover letter', async () => {
    vi.mocked(api.listDocuments).mockResolvedValue([
      doc(10, 1, 'cv'),
      doc(11, 1, 'cover_letter')
    ] as never)
    await renderPage()

    await waitFor(() => expect(screen.getByLabelText('Quick Apply')).toBeDisabled())
  })

  it('stays enabled with only one of the two documents', async () => {
    vi.mocked(api.listDocuments).mockResolvedValue([doc(10, 1, 'cv')] as never)
    await renderPage()

    await waitFor(() => expect(api.listDocuments).toHaveBeenCalled())
    expect(screen.getByLabelText('Quick Apply')).toBeEnabled()
  })

  it('ignores documents that belong to another job', async () => {
    vi.mocked(api.listDocuments).mockResolvedValue([
      doc(10, 2, 'cv'),
      doc(11, 2, 'cover_letter')
    ] as never)
    await renderPage()

    await waitFor(() => expect(api.listDocuments).toHaveBeenCalled())
    expect(screen.getByLabelText('Quick Apply')).toBeEnabled()
  })
})
