import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { render, act, fireEvent, screen, waitFor } from '@testing-library/react'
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

const baseJob = (id: number, title: string) => ({
  id,
  title,
  company: 'Acme',
  location: 'Vancouver, CA',
  status: 'new',
  score: 0.5,
  date_posted: null,
  last_updated: '2026-01-01',
  salary_range: null,
  url: `https://example.com/${id}`,
  description: 'desc',
  source: 'CryptoJobsList',
  notes: ''
})

// Only what this page touches on mount and during an import. JobDetail is
// never rendered here: a batch import does not auto-open a job.
vi.mock('../api', () => {
  const noopAsync = async () => null
  const noopSubscribe = () => () => {}
  return {
    api: {
      listJobs: vi.fn(async () => [baseJob(1, 'Existing')]),
      searchJobs: vi.fn(async () => []),
      backfillJobDates: vi.fn(async () => 0),
      getSettings: vi.fn(async () => ({ base_cv: '' })),
      listDocuments: vi.fn(async () => []),
      onJobScoreUpdated: noopSubscribe,
      onJobImported: noopSubscribe,
      dedupeJobs: vi.fn(async () => ({ removedIds: [] })),
      importJobFromUrl: vi.fn(),
      deleteJobs: vi.fn(async () => undefined),
      cancelImport: vi.fn(async () => undefined),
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

function openLinkModal() {
  fireEvent.click(screen.getAllByRole('button', { name: /add from link/i })[0])
  return screen.getByPlaceholderText(/linkedin\.com\/jobs\/view/) as HTMLInputElement
}

describe('JobsPage add-from-link batch import', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('imports each space-separated URL in order and closes when all succeed', async () => {
    let nextId = 100
    vi.mocked(api.importJobFromUrl).mockImplementation(async () => ({
      job: baseJob(nextId++, 'Imported') as never,
      wasBlacklisted: false
    }))
    await renderPage()

    const input = openLinkModal()
    fireEvent.change(input, {
      target: { value: 'https://example.com/a https://example.com/b' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add job' }))

    await waitFor(() => expect(api.importJobFromUrl).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.importJobFromUrl).mock.calls.map(([u]) => u)).toEqual([
      'https://example.com/a',
      'https://example.com/b'
    ])
    await waitFor(() => expect(screen.queryByText('Add job from link')).not.toBeInTheDocument())
  })

  it('keeps the failed URL in the field and shows its error', async () => {
    vi.mocked(api.importJobFromUrl).mockImplementation(async (url: string) => {
      if (url.endsWith('/bad')) throw new Error('Job already exists. (Engineer @ Acme)')
      return { job: baseJob(101, 'Imported') as never, wasBlacklisted: false }
    })
    await renderPage()

    const input = openLinkModal()
    fireEvent.change(input, {
      target: { value: 'https://example.com/good https://example.com/bad' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add job' }))

    expect(
      await screen.findByText(/https:\/\/example\.com\/bad: Job already exists/)
    ).toBeTruthy()
    // The successful one is gone from the field; the failed one stays for
    // a retry.
    expect(input).toHaveValue('https://example.com/bad')
    expect(api.importJobFromUrl).toHaveBeenCalledTimes(2)
  })
})
