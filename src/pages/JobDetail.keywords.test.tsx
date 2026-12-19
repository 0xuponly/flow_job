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
  // Clears AUTO_REGEN_MIN_FIT, so the automatic repair sweep runs in the
  // cases that are about what it hands over. Gate cases override it.
  score: 0.9,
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

function renderDetail(jobOver: Partial<Job> = {}) {
  return render(
    <JobDetail
      job={{ ...JOB, ...jobOver }}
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

  it('a manual rebuild carries the document id and its review feedback', async () => {
    // Same context as the automatic lanes: replace this row in place and
    // answer the critique. It used to send neither, so the button wrote a
    // blind second version as a brand-new row.
    const tailorDocument = vi.fn(async (_req: Record<string, unknown>) => ({ queued: true }))
    installApi({
      tailorDocument,
      listDocuments: vi.fn(async () => [
        doc({ id: 9, verification_score: 61, verification_feedback: 'thin on evidence' })
      ]),
      // Held open: the mount sweep must not rewrite the document's local
      // score/feedback between render and click.
      verifyDocument: vi.fn(() => new Promise(() => undefined))
    })
    renderDetail()

    fireEvent.click(await screen.findByRole('button', { name: /Regenerate CV/i }))
    await waitFor(() => expect(tailorDocument).toHaveBeenCalled())

    expect(tailorDocument).toHaveBeenCalledWith({
      job_id: 1,
      document_type: 'cv',
      document_id: 9,
      reviewFeedback: 'thin on evidence'
    })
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
      // The repair carries the same context as the queue's rebuild: the row
      // to replace in place and the critique to answer. It used to stuff
      // both into `base_content`, which replaced the real base CV.
      expect(req).toMatchObject({ document_id: 9, reviewFeedback: 'weak' })
      expect(req).not.toHaveProperty('base_content')
    }
  })

  // The sweep is unattended spend, so it is fit-gated like the queue's
  // rebuild loop. A review still runs and its result still lands on the
  // document; only the repair ladder is skipped.
  async function sweepWith(jobOver: Partial<Job>, score: number) {
    const verify = vi.fn(async () => ({ kind: 'review', score, passed: score >= 70, feedback: 'weak' }))
    const autoTailorDocument = vi.fn(async (_req: Record<string, unknown>) => ({
      document_id: 9,
      content: 'CV'
    }))
    installApi({
      listDocuments: vi.fn(async () => [doc()]),
      verifyDocument: verify,
      autoTailorDocument
    })
    renderDetail(jobOver)
    await waitFor(() => expect(verify).toHaveBeenCalled())
    // Flush the post-review continuation before asserting a negative.
    await new Promise((r) => setTimeout(r, 0))
    return { verify, autoTailorDocument }
  }

  it('does not repair a failing review below the fit floor', async () => {
    const { autoTailorDocument } = await sweepWith({ score: 0.5 }, 40)
    expect(autoTailorDocument).not.toHaveBeenCalled()
  })

  it('does not repair a failing review for an unscored job', async () => {
    const { autoTailorDocument } = await sweepWith({ score: null }, 40)
    expect(autoTailorDocument).not.toHaveBeenCalled()
  })

  it('repairs a 75 review now that the sweep uses the pass bar', async () => {
    // 75 used to be "good enough" here (the old floor was 70) while the
    // queue kept regenerating anything under 80. The full ladder runs:
    // with the reviewer's own 70-based `passed` flag as the exit, the
    // loop would stop after one round.
    const { autoTailorDocument } = await sweepWith({ score: 0.9 }, 75)
    await waitFor(() => expect(autoTailorDocument).toHaveBeenCalledTimes(5))
  })
})
