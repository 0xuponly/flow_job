/**
 * The Keywords card: ATS chips when the profile has them, legacy chips
 * otherwise.
 *
 * The design's fallback rule is "empty ATS set: consumers fall back to
 * the legacy keywords list". The legacy list used to sit behind a
 * collapsed <details> unconditionally, so "fallback" would have meant
 * "hidden until the user opens a disclosure". These pin that it is
 * rendered directly when there is no ATS set, and that the disclosure
 * only exists alongside the ATS panel.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import JobDetail from './JobDetail'
import type { Job, KeywordResult } from '../types'

function noop(): void {}

const JOB = {
  id: 1,
  title: 'Alpha Engineer',
  company: 'AlphaCo',
  location: 'Berlin',
  status: 'applied',
  description: 'React and TypeScript.',
  created_at: new Date().toISOString(),
  url: 'https://example.com/job/1'
} as Job

function installApi(overrides: Record<string, unknown>): void {
  const api: Record<string, unknown> = {
    getOrCreateApplication: vi.fn(async () => ({ id: 1, job_id: 1 })),
    listDocuments: vi.fn(async () => []),
    getJob: vi.fn(async () => JOB),
    updateApplication: vi.fn(async () => ({ id: 1 })),
    updateJob: vi.fn(async () => JOB),
    verifyDocument: vi.fn(async () => ({ kind: 'review', score: 90, passed: true, feedback: 'ok' })),
    tailorDocument: vi.fn(async () => ({ queued: true })),
    extractJobKeywords: vi.fn(async () => ({ keywords: [], refinedByLlm: false, unknownPhrases: [] })),
    // Held open forever: the rule-only result is what these cases pin,
    // and a refinement landing mid-test would swap it out from under them.
    refineJobKeywords: vi.fn(() => new Promise(() => undefined)),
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

function renderDetail() {
  return render(
    <JobDetail
      job={JOB}
      onBack={noop}
      onUpdate={noop}
      onDelete={noop}
      filteredJobIds={[1]}
      onNavigateSibling={noop}
    />
  )
}

const AWS = { phrase: 'aws', weight: 0.9, category: 'hard' as const, source: 'body' as const }

function result(over: Partial<KeywordResult>): KeywordResult {
  return { keywords: [AWS], refinedByLlm: false, unknownPhrases: [], ...over }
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

describe('the Keywords card', () => {
  it('shows the ATS panel and keeps the legacy chips behind a disclosure', async () => {
    installApi({
      extractJobKeywords: vi.fn(async () => result({
        ats: {
          title: 'Engineer',
          keywords: [
            { phrase: 'python', category: 'skill', must: true, credential: false, weight: 0.8, variants: ['python'], sources: ['body'] }
          ]
        }
      }))
    })
    renderDetail()

    expect(await screen.findByLabelText('ATS keywords')).toBeInTheDocument()
    expect(screen.getByText(/All extracted phrases/)).toBeInTheDocument()
  })

  it('renders the legacy chips directly when the ATS set is empty', async () => {
    installApi({
      extractJobKeywords: vi.fn(async () => result({}))
    })
    renderDetail()

    // Scoped to the chip: the same phrase also appears in the Keyword
    // gaps list, which is a different card.
    const chip = await screen.findByText('aws', { selector: '.chip' })
    // No disclosure wrapper: the fallback is the visible list, not a
    // collapsed one the user has to open.
    expect(chip.closest('details')).toBeNull()
    expect(screen.queryByText(/All extracted phrases/)).not.toBeInTheDocument()
  })
})

/**
 * The ATS profile is derived in the main process, from the whole job
 * description, and it is the only list that knows which phrases are
 * credentials. The page used to pre-filter a legacy 10-phrase list and
 * hand it over as `topKeywords`, which switched that derivation off on
 * every UI path. These pin that the page hands over nothing.
 */
describe('tailoring keyword handoff', () => {
  function doc(over: Partial<Record<string, unknown>> = {}) {
    return {
      id: 9,
      job_id: 1,
      type: 'cv',
      title: 'CV',
      content: 'CV',
      verification_score: null,
      created_at: new Date().toISOString(),
      ...over
    }
  }

  it('does not pre-filter keywords for a manual tailor', async () => {
    const tailorDocument = vi.fn(async (_req: Record<string, unknown>) => ({ queued: true }))
    installApi({ tailorDocument })
    renderDetail()

    fireEvent.click(await screen.findByRole('button', { name: /Tailor CV/i }))
    await waitFor(() => expect(tailorDocument).toHaveBeenCalled())

    expect(tailorDocument).toHaveBeenCalledWith({ job_id: 1, document_type: 'cv' })
  })

  it('does not pre-filter keywords for the automatic repair sweep', async () => {
    const autoTailorDocument = vi.fn(async (_req: Record<string, unknown>) => ({
      document_id: 9,
      content: 'CV'
    }))
    installApi({
      listDocuments: vi.fn(async () => [doc()]),
      verifyDocument: vi.fn(async () => ({ kind: 'review', score: 40, passed: false, feedback: 'weak' })),
      autoTailorDocument
    })
    renderDetail()

    await waitFor(() => expect(autoTailorDocument).toHaveBeenCalled())
    for (const [req] of autoTailorDocument.mock.calls) {
      expect(req).not.toHaveProperty('topKeywords')
    }
  })
})
