import { describe, it, expect, vi, beforeEach } from 'vitest'

// Override the global electron mock to add safeStorage stubs. The
// secureStore layer calls safeStorage.isEncryptionAvailable /
// encryptString / decryptString; without these stubs the in-memory
// store can persist (writeFileSync) but the encrypted envelope would
// blow up. We force isEncryptionAvailable=false so secureStore falls
// back to its plaintext-DEK path, which still round-trips correctly
// via AES-256-GCM with the DEK itself.
vi.mock('electron', () => ({
  app: {
    getPath: (_key: string) => `/tmp/flow_job-test-${process.env.FLOW_JOB_TEST_RUN_ID ?? `pid${process.pid}`}`,
    getName: () => 'flow_job',
    getVersion: () => '0.0.0-test',
    on: () => undefined,
    whenReady: () => Promise.resolve(),
    isReady: () => true
  },
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: class {},
  session: { defaultSession: { webRequest: { onBeforeRequest: () => undefined } } },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8')
  }
}))

// Load the database AFTER the electron override above is in place.
import { existsSync, unlinkSync, mkdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { createJob, updateJob, getJob, listJobs, reloadStore, flushStore, getSettings, updateSettings, resetSettings, addAIQueueItem, updateAIQueueItem, getAIQueue, clearAIQueue, dedupeAIQueueItems, createDocument, deleteDocument, listJobDocuments, bumpDocumentAutoRegenAttempts, getDocumentAutoRegenAttempts, recomputeJobStatusFromDocs, updateDocumentVerification, migrateLinkedInCompanyLocationV1, migrateFabricatedScoresV1, bumpCvVersion, markResponse, recordJobResponse, listApplications, listInterviews } from './database'
import { computeOutcomeStats } from '../src/outcomeStats'
import { DEFAULT_SCAN_MIN_MATCH } from './jobSearch'
import { DEFAULT_EFFORT_DEFAULTS } from '../src/reasoningEffort'
import { PASSING_REVIEW_SCORE } from './types'
import type { CreateJobInput } from './types'

const baseInput: CreateJobInput = {
  title: 'Senior Engineer',
  company: 'Acme',
  location: 'Remote',
  url: 'https://example.com/job/1',
  description: 'JD'
}

const storeDir = `/tmp/flow_job-test-${process.env.FLOW_JOB_TEST_RUN_ID ?? `pid${process.pid}`}`
const storeFile = join(storeDir, 'apply-assistant-data.json')
const keyFile = join(storeDir, 'apply-assistant-key')

// With the coalescing delay at 0 the write runs on the promise chain, so a
// macrotask yield is what a real process boundary gives us for free.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  // Force a fresh in-memory store between tests. reloadStore() resets
  // the cached `store` and calls loadStore(), but loadStore() reads
  // from disk — if the previous test wrote to the store file,
  // subsequent reloadStore() picks the old data back up. Wipe the
  // persisted file (and the DEK file) so the next loadStore() falls
  // back to defaultStore() (empty jobs list).
  if (!existsSync(storeDir)) mkdirSync(storeDir, { recursive: true })
  for (const f of [storeFile, keyFile]) {
    if (existsSync(f)) unlinkSync(f)
  }
  reloadStore()
})

describe('write coalescing', () => {
  it('holds a burst of mutations until the delay passes, and flushStore writes them', () => {
    // The suite runs with an immediate write (delay 0); this test asks
    // for the production behavior explicitly.
    vi.stubEnv('FLOW_JOB_PERSIST_DELAY_MS', '250')
    try {
      const before = existsSync(storeFile) ? readFileSync(storeFile, 'utf8') : ''
      createJob(baseInput)
      // Debounced: nothing reached the file yet.
      expect(existsSync(storeFile) ? readFileSync(storeFile, 'utf8') : '').toBe(before)
      // The quit path forces the write.
      flushStore()
      expect(readFileSync(storeFile, 'utf8')).not.toBe(before)
      reloadStore()
      expect(listJobs()).toHaveLength(1)
    } finally {
      vi.stubEnv('FLOW_JOB_PERSIST_DELAY_MS', '0')
    }
  })
})

describe('createJob score default (regression: no 0.31 fabrication)', () => {  it('defaults score to null when the caller omits the field', () => {
    const { job } = createJob(baseInput)
    expect(job.score).toBeNull()
    expect(job.match_grade).toBeNull()
  })

  it('keeps score null when the caller explicitly passes score: null', () => {
    const { job } = createJob({ ...baseInput, score: null })
    expect(job.score).toBeNull()
    expect(job.match_grade).toBeNull()
  })

  it('preserves a caller-supplied numeric score', () => {
    const { job } = createJob({ ...baseInput, score: 0.82 })
    expect(job.score).toBe(0.82)
    // match_grade follows the supplied score (not a fabricated 0.31).
    expect(job.match_grade).toBe('A')
  })

  it('does not backfill score from a fabricated 0.31 placeholder', () => {
    const { job } = createJob(baseInput)
    // Belt-and-braces: assert against the exact buggy value as well.
    expect(job.score).not.toBe(0.31)
  })
})

describe('updateJob preserves null score (regression: no 0.31 fallback)', () => {
  it('leaves score null when the caller omits the field on update', () => {
    const { job: created } = createJob(baseInput)
    expect(created.score).toBeNull()

    // Simulate the no-CV path of scoreOneJobInBackground: stamp
    // fit_score_version + explanation, but do NOT pass score. The row
    // must keep score null.
    const updated = updateJob(created.id, {
      fit_rationale: 'No base CV configured.',
      fit_score_version: 0,
      fit_source: 'heuristic',
      fit_last_error: 'No base CV configured.'
    })
    expect(updated.score).toBeNull()
    expect(updated.fit_source).toBe('heuristic')
    expect(updated.fit_rationale).toBe('No base CV configured.')
    expect(updated.fit_score_version).toBe(0)
    expect(updated.fit_last_error).toBe('No base CV configured.')
  })

  it('still lets updateJob set a real score when the caller wants one', () => {
    const { job: created } = createJob(baseInput)
    const updated = updateJob(created.id, { score: 0.5 })
    expect(updated.score).toBe(0.5)
    expect(updated.match_grade).toBe('C')
  })
})

describe('scan-created job stays unscored until real scoring lands', () => {
  // Mirrors jobSearch.ts's call site: the scan persists with score=null
  // (pre-filter path) and a later scoring pass updates the row. We
  // assert that no createJob invocation can lock in a 0.31 between
  // those two steps.
  it('scan-style createJob persists score=null; a follow-up LLM result can update it', () => {
    const { job: created } = createJob({
      ...baseInput,
      score: null,
      fit_rationale: 'Pre-filtered by heuristic (low keyword overlap)',
      fit_breakdown: null,
      fit_score_version: null,
      fit_source: 'heuristic',
      fit_last_error: null
    })
    expect(created.score).toBeNull()
    expect(created.fit_source).toBe('heuristic')

    // Simulate the queue scorer resolving later with a real LLM score.
    const rescored = updateJob(created.id, {
      score: 0.74,
      fit_rationale: 'Strong match on most requirements.',
      fit_breakdown: { matched_skills: ['typescript'], missing_skills: [], experience_years_match: true },
      fit_score_version: 3,
      fit_source: 'llm',
      fit_last_error: null
    })
    expect(rescored.score).toBe(0.74)
    expect(rescored.fit_source).toBe('llm')
    expect(rescored.match_grade).toBe('B')
  })

  it('lists unscored jobs correctly after multiple createJob calls', () => {
    createJob({ ...baseInput, title: 'Role A', url: 'https://example.com/job/2' })
    createJob({ ...baseInput, title: 'Role B', url: 'https://example.com/job/3' })
    const all = listJobs()
    expect(all).toHaveLength(2)
    for (const j of all) {
      expect(j.score).toBeNull()
    }
  })

  it('returns the just-created job with score=null when fetched by id', () => {
    const { job } = createJob(baseInput)
    const fetched = getJob(job.id)
    expect(fetched?.score).toBeNull()
  })
})
// The queue is wiped by the Clear Queue button, and the count it
// returns is what the success toast tells the user. Nothing else
// exercises the real delete — aiQueue.test.ts mocks ./database
// wholesale — so without this a `clearAIQueue` that returned 0 without
// emptying anything would pass the entire suite.
describe('clearAIQueue (real store)', () => {
  function seed() {
    const pending = addAIQueueItem({ type: 'score_fit', jobId: 1 })
    addAIQueueItem({ type: 'verify', jobId: 2 })
    const failed = addAIQueueItem({ type: 'tailor_job_docs', jobId: 3 })
    updateAIQueueItem(failed.id, { status: 'failed', attempts: 3 })
    const running = addAIQueueItem({ type: 'verify', jobId: 4 })
    updateAIQueueItem(running.id, { status: 'processing' })
    return { pending, failed, running }
  }

  it('removes rows in every status, not just pending ones', () => {
    seed()
    expect(getAIQueue()).toHaveLength(4)
    clearAIQueue()
    // "Whatever its status" is the documented contract; a
    // pending-only clear would leave the other three behind.
    expect(getAIQueue()).toEqual([])
  })

  it('reports the number of rows it removed', () => {
    seed()
    expect(clearAIQueue()).toBe(4)
  })

  it('reports zero and does not throw on an already-empty queue', () => {
    expect(clearAIQueue()).toBe(0)
    expect(getAIQueue()).toEqual([])
  })

  it('leaves a queue that is repopulated afterwards intact', () => {
    seed()
    clearAIQueue()
    addAIQueueItem({ type: 'score_fit', jobId: 9 })
    expect(getAIQueue()).toHaveLength(1)
  })
})

describe('updateAIQueueItem reports whether the row existed', () => {
  it('returns true when the row was patched', () => {
    const row = addAIQueueItem({ type: 'score_fit', jobId: 1 })
    expect(updateAIQueueItem(row.id, { status: 'processing' })).toBe(true)
  })

  it('returns false for a row that no longer exists', () => {
    // This is the signal the processor uses to detect work that was
    // cleared out from under a mid-flight pass.
    const row = addAIQueueItem({ type: 'score_fit', jobId: 1 })
    clearAIQueue()
    expect(updateAIQueueItem(row.id, { status: 'processing' })).toBe(false)
  })
})

// The Queue panel showed three score_fit rows for one job: enqueue()'s
// guard only matched `pending`, so an enqueue landing while an identical
// item was `processing` added another row. The guard is now widened, but
// rows already written stay written — this is the one-shot repair.
describe('dedupeAIQueueItems (real store)', () => {
  function seed() {
    const a = addAIQueueItem({ type: 'score_fit', jobId: 1 })
    const b = addAIQueueItem({ type: 'score_fit', jobId: 1 })
    const c = addAIQueueItem({ type: 'score_fit', jobId: 1 })
    addAIQueueItem({ type: 'score_fit', jobId: 2 })
    addAIQueueItem({ type: 'verify', jobId: 1, documentId: 9 })
    return { a, b, c }
  }

  it('collapses three rows of the same work down to one', () => {
    seed()
    expect(getAIQueue()).toHaveLength(5)
    dedupeAIQueueItems()
    expect(getAIQueue()).toHaveLength(3)
  })

  it('removes exactly the redundant count', () => {
    seed()
    expect(dedupeAIQueueItems().removed).toBe(2)
  })

  it('leaves distinct work alone', () => {
    seed()
    dedupeAIQueueItems()
    const remaining = getAIQueue()
    // job 2's score_fit, and the verify for a document.
    expect(remaining.some((q) => q.type === 'score_fit' && q.jobId === 2)).toBe(true)
    expect(remaining.some((q) => q.type === 'verify' && q.jobId === 1)).toBe(true)
  })

  it('keeps the in-flight row rather than a failed one', () => {
    const { a, b } = seed()
    updateAIQueueItem(b.id, { status: 'processing' })
    updateAIQueueItem(a.id, { status: 'failed' })
    dedupeAIQueueItems()
    const kept = getAIQueue().filter((q) => q.type === 'score_fit' && q.jobId === 1)
    expect(kept).toHaveLength(1)
    // Throwing away the in-flight request would waste work already paid for.
    expect(kept[0].status).toBe('processing')
  })

  it('keeps the row with the most attempts when statuses tie', () => {
    const { a, b } = seed()
    updateAIQueueItem(a.id, { attempts: 4 })
    updateAIQueueItem(b.id, { attempts: 1 })
    dedupeAIQueueItems()
    const kept = getAIQueue().filter((q) => q.type === 'score_fit' && q.jobId === 1)
    expect(kept).toHaveLength(1)
    expect(kept[0].attempts).toBe(4)
  })

  it('treats different jobIds as different work', () => {
    addAIQueueItem({ type: 'score_fit', jobId: 1 })
    addAIQueueItem({ type: 'score_fit', jobId: 2 })
    expect(dedupeAIQueueItems().removed).toBe(0)
  })

  it('runs only once, so later legitimate rows are never collapsed', () => {
    seed()
    dedupeAIQueueItems()
    // A fresh duplicate created afterwards must survive a second call.
    addAIQueueItem({ type: 'score_fit', jobId: 3 })
    addAIQueueItem({ type: 'score_fit', jobId: 3 })
    expect(dedupeAIQueueItems().removed).toBe(0)
  })

  it('does not throw on an empty queue', () => {
    expect(dedupeAIQueueItems().removed).toBe(0)
    expect(getAIQueue()).toEqual([])
  })

  it('keeps the pending row over a failed one', () => {
    // The duplicate class the v1 pass could not see: `enqueue` matched
    // pending and processing only, so a failed row stayed put and the
    // next enqueue for the same work added a second, visible, row. The
    // one that can still run wins.
    const a = addAIQueueItem({ type: 'verify', jobId: 1, documentId: 9 })
    const b = addAIQueueItem({ type: 'verify', jobId: 1, documentId: 9 })
    updateAIQueueItem(a.id, { status: 'failed', attempts: 5 })
    expect(b.status).toBe('pending')
    dedupeAIQueueItems()
    const kept = getAIQueue().filter((q) => q.documentId === 9)
    expect(kept).toHaveLength(1)
    expect(kept[0].status).toBe('pending')
  })

  it('breaks a full tie on the lowest id, so the choice is deterministic', () => {
    // The third key of the survivor rule, and the only one that was not
    // pinned: without it the winner of an otherwise identical pair
    // depended on sort stability.
    const a = addAIQueueItem({ type: 'score_fit', jobId: 1 })
    const b = addAIQueueItem({ type: 'score_fit', jobId: 1 })
    updateAIQueueItem(b.id, { attempts: 2 })
    updateAIQueueItem(b.id, { attempts: 0 })
    dedupeAIQueueItems()
    expect(getAIQueue().map((q) => q.id)).toEqual([a.id])
  })

  it('reconciles duplicates in a store the v1 pass already collapsed', () => {
    // The user-visible duplicate: a store that has been running long
    // enough to have been through the pending/processing repair went on
    // collecting duplicates, because `failed` was still outside the
    // guard. A v1 flag alone would skip this store forever, which is
    // exactly why the second pass has its own gate.
    updateSettings({ queue_dedup_v1: '1' })
    addAIQueueItem({ type: 'verify', jobId: 1, documentId: 9 })
    addAIQueueItem({ type: 'verify', jobId: 1, documentId: 9 })
    addAIQueueItem({ type: 'score_fit', jobId: 1 })
    addAIQueueItem({ type: 'score_fit', jobId: 1 })
    expect(getAIQueue()).toHaveLength(4)

    expect(dedupeAIQueueItems().removed).toBe(2)
    expect(getAIQueue()).toHaveLength(2)
    expect(getSettings().queue_dedup_v2).toBe('1')
  })

  it('runs only once under the second gate, so later legitimate rows survive', () => {
    // The repair is one-shot in both runs: a duplicate that appears
    // after it has run (only reachable by writing `ai_queue` directly)
    // must not be collapsed out from under a running session.
    addAIQueueItem({ type: 'score_fit', jobId: 1 })
    dedupeAIQueueItems()
    addAIQueueItem({ type: 'score_fit', jobId: 3 })
    addAIQueueItem({ type: 'score_fit', jobId: 3 })
    expect(dedupeAIQueueItems().removed).toBe(0)
    // Both job-3 rows are still there: the gate held.
    expect(getAIQueue()).toHaveLength(3)
  })

  it('records the first pass on a store that has never been through either', () => {
    // A store written before either flag existed carries neither, so
    // running the v2 pass records both — otherwise a future pass keyed
    // on v1 would re-run on every startup for no reason.
    expect(getSettings().queue_dedup_v1).toBe('')
    dedupeAIQueueItems()
    expect(getSettings().queue_dedup_v1).toBe('1')
    expect(getSettings().queue_dedup_v2).toBe('1')
  })
})

// The grouping key was a `|`-delimited concatenation
// (`${type}|${jobId}|${documentId ?? ''}|${sectionName ?? ''}`) while a
// field-wise comparator sat right above it, unused. Two rows that
// stringify identically are not the same work, and the repair pass
// deletes the loser of such a pair without asking.
describe('dedupeAIQueueItems groups by field-wise equality, not a string key', () => {
  it('keeps an empty sectionName distinct from an absent one', () => {
    // Both render as `...|4|` in the old key, so the repair pass treated
    // them as one piece of work and dropped a row. `sameWork` — the
    // comparator the key was supposed to be — says '' is not null.
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: '' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4 })
    expect(getAIQueue()).toHaveLength(2)
    expect(dedupeAIQueueItems().removed).toBe(0)
    expect(getAIQueue()).toHaveLength(2)
  })

  it('still collapses a true duplicate of an empty sectionName', () => {
    // The counterpart to the test above: the empty/absent distinction
    // must not weaken the dedupe itself. Two rows naming the same work
    // are one piece of work whatever the spelling.
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: '' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: '' })
    expect(dedupeAIQueueItems().removed).toBe(1)
  })

  it('keeps distinct section names that contain the field separator', () => {
    // Section names come from the model's document outline, where a
    // heading like "Experience | Education" is entirely plausible. A key
    // that concatenates fields with '|' has to survive that spelling.
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: 'Experience | Education' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: 'Experience' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: 'Education' })
    expect(dedupeAIQueueItems().removed).toBe(0)
    expect(getAIQueue()).toHaveLength(3)
  })

  it('collapses rows whose pipe-bearing section name is genuinely identical', () => {
    const a = addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: 'Experience | Education' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: 'Experience | Education' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: 'Experience' })
    expect(dedupeAIQueueItems().removed).toBe(1)
    const kept = getAIQueue().filter((q) => q.sectionName === 'Experience | Education')
    expect(kept.map((q) => q.id)).toEqual([a.id])
  })

  it('treats a pipe-bearing section name on a different document as different work', () => {
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: '4|Summary' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 44, sectionName: 'Summary' })
    expect(dedupeAIQueueItems().removed).toBe(0)
  })

  it('collapses a three-row bucket of one work item down to the single winner', () => {
    // A bucket is formed by comparing each row against the bucket's
    // first member, so this is the transitive case: three rows of one
    // work item must end up as one bucket, not three singletons.
    const a = addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: '' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: '' })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: '' })
    expect(dedupeAIQueueItems().removed).toBe(2)
    expect(getAIQueue().map((q) => q.id)).toEqual([a.id])
  })

  it('keeps the blank-headed and section-less rows as two work items', () => {
    // ...while the two spellings stay apart even inside the same job:
    // they are two rows, and the winner pick runs once per bucket.
    const a = addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4, sectionName: '' })
    const b = addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4 })
    addAIQueueItem({ type: 'regenerate_section', jobId: 1, documentId: 4 })
    expect(dedupeAIQueueItems().removed).toBe(1)
    expect(getAIQueue().map((q) => q.id)).toEqual([a.id, b.id])
  })
})

// The auto review→regenerate budget. `bumpDocumentAutoRegenAttempts`
// used to answer 0 for a document that is not there, which the loop read
// as a full budget and rebuilt anyway — a delete landing mid-LLM-call
// produced a regeneration item pointing at a row the user had removed.
describe('bumpDocumentAutoRegenAttempts', () => {
  function seedDoc() {
    const { job } = createJob(baseInput)
    return { job, doc: createDocument('cover_letter', 'Cover Letter', 'ORIGINAL', job.id) }
  }

  it('counts up on an existing document', () => {
    const { doc } = seedDoc()
    expect(bumpDocumentAutoRegenAttempts(doc.id)).toBe(1)
    expect(bumpDocumentAutoRegenAttempts(doc.id)).toBe(2)
    expect(getDocumentAutoRegenAttempts(doc.id)).toBe(2)
  })

  it('returns null, not 0, once the document is gone', () => {
    const { doc } = seedDoc()
    bumpDocumentAutoRegenAttempts(doc.id)
    deleteDocument(doc.id)
    // 0 would read as "no regenerations yet" — a fresh budget — for a
    // document that no longer exists.
    expect(bumpDocumentAutoRegenAttempts(doc.id)).toBeNull()
  })

  it('keeps reporting null for a document that never existed', () => {
    expect(bumpDocumentAutoRegenAttempts(987654)).toBeNull()
  })

  it('does not write a counter onto a deleted document', () => {
    const { job, doc } = seedDoc()
    expect(listJobDocuments(job.id).map((d) => d.id)).toEqual([doc.id])
    deleteDocument(doc.id)
    bumpDocumentAutoRegenAttempts(doc.id)
    // The bump is a no-op on a missing row: no counter anywhere, and
    // nothing put back.
    expect(listJobDocuments(job.id)).toEqual([])
  })
})

// The same latent bug the docs backlog sweep had, in the STATUS path.
// `recomputeJobStatusFromDocs` computed hasCv / hasCl with a bare
// `some(d => d.type === 'cv')`, so a document row flagged `is_base` —
// the marker for "this is the user's master CV, not something generated
// for this job" — satisfied it, and `nextStatusFromDocs` moved the job to
// 'reviewing' with nothing generated for it. A base row carrying the
// job_id (which `createDocument`'s signature permits) is the reachable
// case; the filter is the same one `listJobDocuments` already applies.
describe('recomputeJobStatusFromDocs does not count a base CV as generated', () => {
  function seedJob() {
    return createJob(baseInput).job
  }

  it('stays sourced when the only CV is the base CV and the CL is missing', () => {
    const job = seedJob()
    createDocument('cv', 'Base CV', 'MASTER', job.id, true)
    expect(recomputeJobStatusFromDocs(job.id)).toBe('sourced')
    expect(getJob(job.id)!.status).toBe('sourced')
  })

  it('does not reach reviewing when both documents are base rows', () => {
    const job = seedJob()
    createDocument('cv', 'Base CV', 'MASTER', job.id, true)
    createDocument('cover_letter', 'Base CL', 'MASTER', job.id, true)
    expect(recomputeJobStatusFromDocs(job.id)).toBe('sourced')
    expect(getJob(job.id)!.status).toBe('sourced')
  })

  it('still counts generated documents: the pair reaches tailoring, not sourced', () => {
    // The other half: the filter must not be so broad that a job whose
    // docs really were generated can never leave 'sourced'. Unscored is
    // below the review bar, so the derived status is 'tailoring'.
    const job = seedJob()
    createDocument('cv', 'Tailored CV', 'x', job.id)
    createDocument('cover_letter', 'Tailored CL', 'x', job.id)
    expect(recomputeJobStatusFromDocs(job.id)).toBe('tailoring')
    expect(getJob(job.id)!.status).toBe('tailoring')
  })

  it('reaches reviewing once both generated documents clear the review bar', () => {
    const job = seedJob()
    const cv = createDocument('cv', 'Tailored CV', 'x', job.id)
    const cl = createDocument('cover_letter', 'Tailored CL', 'x', job.id)
    updateDocumentVerification(cv.id, PASSING_REVIEW_SCORE, 'ok')
    updateDocumentVerification(cl.id, PASSING_REVIEW_SCORE, 'ok')
    expect(recomputeJobStatusFromDocs(job.id)).toBe('reviewing')
    expect(getJob(job.id)!.status).toBe('reviewing')
  })

  it('reads the NEWEST document of each type, so a stale passing score cannot mask a rebuild', () => {
    const job = seedJob()
    const oldCv = createDocument('cv', 'Old CV', 'x', job.id)
    const cl = createDocument('cover_letter', 'CL', 'x', job.id)
    updateDocumentVerification(oldCv.id, 95, 'ok')
    updateDocumentVerification(cl.id, 95, 'ok')
    expect(recomputeJobStatusFromDocs(job.id)).toBe('reviewing')

    // A regenerated CV is a new, unscored row. The old row's 95 must not
    // speak for it.
    createDocument('cv', 'Rebuilt CV', 'x', job.id)
    expect(recomputeJobStatusFromDocs(job.id)).toBe('tailoring')
    expect(getJob(job.id)!.status).toBe('tailoring')
  })

  it('never lets a base CV stand in for a generated one, even scored', () => {
    const job = seedJob()
    const base = createDocument('cv', 'Base CV', 'MASTER', job.id, true)
    const cv = createDocument('cv', 'Tailored CV', 'x', job.id)
    const cl = createDocument('cover_letter', 'Tailored CL', 'x', job.id)
    updateDocumentVerification(base.id, 95, 'ok')
    updateDocumentVerification(cv.id, 95, 'ok')
    updateDocumentVerification(cl.id, 95, 'ok')
    expect(recomputeJobStatusFromDocs(job.id)).toBe('reviewing')
    deleteDocument(cv.id)
    // The master CV is scored and the cover letter passes, so if the base
    // row counted the job would still read 'reviewing'. It must not: the
    // generated CV is gone, so the pair is incomplete ('tailoring').
    expect(recomputeJobStatusFromDocs(job.id)).toBe('tailoring')
    expect(getJob(job.id)!.status).toBe('tailoring')
  })
})

describe('scan_min_match default (the scan match floor)', () => {
  // The floor was a hardcoded 0.25 in jobSearch.ts until the previous
  // commit made it a filter; this commit made it a setting. The default
  // has to stay 0.25 so an upgrade does not silently change how much a
  // scan admits, and 0.25 is asserted there too so the two cannot drift.
  it('defaults to 0.25, the value the hardcoded floor used', () => {
    expect(getSettings().scan_min_match).toBe(0.25)
    expect(DEFAULT_SCAN_MIN_MATCH).toBe(0.25)
  })

  it('round-trips a user-set threshold', () => {
    const updated = updateSettings({ scan_min_match: 0.6 })
    expect(updated.scan_min_match).toBe(0.6)
    expect(getSettings().scan_min_match).toBe(0.6)
  })

  it('restores the default on reset', () => {
    updateSettings({ scan_min_match: 0.9 })
    expect(resetSettings().scan_min_match).toBe(0.25)
  })
})

describe('reasoning effort defaults (Settings > Effort)', () => {
  it('ships the per-call-site defaults for a store that never had the key', () => {
    expect(getSettings().reasoning_effort_defaults).toEqual(DEFAULT_EFFORT_DEFAULTS)
  })

  it('keeps an explicitly empty map instead of re-defaulting it', async () => {
    // "No bounds" is a choice, not a missing value: once the user has said
    // it, a reload must not quietly put the shipped defaults back.
    updateSettings({ reasoning_effort_defaults: {} })
    await flush()
    reloadStore()
    expect(getSettings().reasoning_effort_defaults).toEqual({})
  })

  it('drops levels no provider knows rather than forwarding them', async () => {
    updateSettings({ reasoning_effort_defaults: { cv: 'ultra', verify: 'medium' } as never })
    await flush()
    reloadStore()
    expect(getSettings().reasoning_effort_defaults).toEqual({ verify: 'medium' })
  })
})

describe('career intent settings', () => {
  it('defaults to no intent, which turns every intent feature off', () => {
    const s = getSettings()
    expect(s.target_titles).toBe('')
    expect(s.salary_floor).toBe(0)
    expect(s.salary_currency).toBe('')
  })

  it('round-trips the intent keys through updateSettings', () => {
    updateSettings({ target_titles: 'Staff Engineer\nEngineering Manager', salary_floor: 180000, salary_currency: 'USD' })
    const s = getSettings()
    expect(s.target_titles).toBe('Staff Engineer\nEngineering Manager')
    expect(s.salary_floor).toBe(180000)
    expect(s.salary_currency).toBe('USD')
  })

  it('normalises an unreadable floor to 0 and a bad currency to empty', async () => {
    // updateSettings writes the raw values; normalisation happens on load.
    // Flush the queued write first (delay 0 still runs on the promise
    // chain), or the reload would read the pre-update file and this would
    // pass without the normaliser doing anything.
    updateSettings({ salary_floor: -5, salary_currency: 'dollars' })
    await flush()
    reloadStore()
    const s = getSettings()
    expect(s.salary_floor).toBe(0)
    expect(s.salary_currency).toBe('')
  })

  it('keeps valid intent values across a reload, rounding the floor', async () => {
    // The positive path: a normaliser that reset unconditionally (or a
    // currency regex narrowed past real codes) must fail here, not just
    // on the invalid inputs above.
    updateSettings({ target_titles: 'Staff Engineer', salary_floor: 100000.6, salary_currency: 'USD' })
    await flush()
    reloadStore()
    const s = getSettings()
    expect(s.target_titles).toBe('Staff Engineer')
    expect(s.salary_floor).toBe(100001)
    expect(s.salary_currency).toBe('USD')
  })

  it.each([NaN, Infinity])('normalises a non-finite floor (%s) to 0', async (floor) => {
    updateSettings({ salary_floor: floor })
    await flush()
    reloadStore()
    expect(getSettings().salary_floor).toBe(0)
  })

  it('backfills a store written before the intent keys existed', async () => {
    // updateSettings ignores `undefined`, so it cannot simulate a missing
    // key: delete the keys from the live settings and persist that, which
    // is exactly the shape of a pre-upgrade store.
    const raw = getSettings() as unknown as Record<string, unknown>
    delete raw.target_titles
    delete raw.salary_floor
    delete raw.salary_currency
    updateSettings({})
    await flush()
    reloadStore()
    const s = getSettings()
    expect(s.target_titles).toBe('')
    expect(s.salary_floor).toBe(0)
    expect(s.salary_currency).toBe('')
  })

  it('drops a non-string target_titles to empty', async () => {
    updateSettings({ target_titles: 123 as never })
    await flush()
    reloadStore()
    expect(getSettings().target_titles).toBe('')
  })

  it('leaves cv_version and the Clear-queue tombstone untouched when intent changes', () => {
    // Intent edits change how FUTURE scores are judged, never the verdicts
    // already stored: re-scoring is an explicit user action (Recompute
    // Fit), not a side effect of saving a goal. The tombstone is the other
    // half of the same promise - it records a Clear press, and editing a
    // goal has no business undoing it.
    createJob(baseInput)
    // A fresh store has no cv_version until something writes one, so give
    // it a real value first - comparing undefined to undefined would pass
    // without proving anything.
    bumpCvVersion()
    clearAIQueue()
    const before = getSettings()
    updateSettings({
      target_titles: 'Staff Engineer',
      salary_floor: 150000,
      salary_currency: 'EUR'
    })
    const after = getSettings()
    expect(typeof before.cv_version).toBe('number')
    expect(after.cv_version).toBe(before.cv_version)
    expect(after.queue_cleared_at).toBe(before.queue_cleared_at)
    expect(after.queue_cleared_max_job_id).toBe(before.queue_cleared_max_job_id)
    // Not vacuous: the clear really wrote a tombstone for the job above.
    expect(after.queue_cleared_at).toBeGreaterThan(0)
    expect(after.queue_cleared_max_job_id).toBeGreaterThan(0)
  })
})

describe('stale posting limit (stale_posting_days)', () => {
  // The posting-age gate for AUTOMATIC tailoring. 30 days is the default a
  // store written before the key existed resolves to, so an upgrade starts
  // skipping clearly old postings instead of silently keeping the old
  // "everything is fresh" behaviour.
  it('defaults to 30 days', () => {
    expect(getSettings().stale_posting_days).toBe(30)
  })

  it('round-trips a user-set limit', () => {
    updateSettings({ stale_posting_days: 14 })
    expect(getSettings().stale_posting_days).toBe(14)
  })

  it('keeps 0, the explicit "off"', async () => {
    // 0 is a legitimate choice (never stale), not an unreadable value: the
    // normaliser must not "help" by putting the default back.
    updateSettings({ stale_posting_days: 0 })
    await flush()
    reloadStore()
    expect(getSettings().stale_posting_days).toBe(0)
  })

  it('normalises a negative value to the default, not to off', async () => {
    // A negative limit is nonsense, and clamping it to 0 would quietly turn
    // the gate OFF - the one direction a corrupt value must never take.
    updateSettings({ stale_posting_days: -5 })
    await flush()
    reloadStore()
    expect(getSettings().stale_posting_days).toBe(30)
  })

  it.each([NaN, Infinity, -Infinity])('normalises a non-finite value (%s) to the default', async (value) => {
    updateSettings({ stale_posting_days: value })
    await flush()
    reloadStore()
    expect(getSettings().stale_posting_days).toBe(30)
  })

  it('drops a non-number to the default', async () => {
    updateSettings({ stale_posting_days: '30' as never })
    await flush()
    reloadStore()
    expect(getSettings().stale_posting_days).toBe(30)
  })

  it('clamps a huge value to a year', async () => {
    updateSettings({ stale_posting_days: 10_000 })
    await flush()
    reloadStore()
    expect(getSettings().stale_posting_days).toBe(365)
  })

  it('rounds a fractional value', async () => {
    updateSettings({ stale_posting_days: 7.6 })
    await flush()
    reloadStore()
    expect(getSettings().stale_posting_days).toBe(8)
  })

  it('backfills a store written before the key existed', async () => {
    // updateSettings ignores `undefined`, so it cannot simulate a missing
    // key: delete it from the live settings and persist that, which is
    // exactly the shape of a pre-upgrade store.
    const raw = getSettings() as unknown as Record<string, unknown>
    delete raw.stale_posting_days
    updateSettings({})
    await flush()
    reloadStore()
    expect(getSettings().stale_posting_days).toBe(30)
  })
})

describe('migrateLinkedInCompanyLocationV1', () => {
  it('splits the location out of a LinkedIn company imported before the og:title fix', () => {
    const { job } = createJob({
      ...baseInput,
      company: 'BMO Capital Markets — Toronto, Ontario, Canada',
      location: '',
      url: 'https://ca.linkedin.com/jobs/view/1'
    })
    // The old import stored the whole tail as the company, no location.
    expect(job.company).toContain('Toronto')
    expect(job.location).toBeNull()

    expect(migrateLinkedInCompanyLocationV1()).toEqual({ updated: 1 })

    const fixed = getJob(job.id)!
    // The persistence boundary already normalized the company on insert
    // (BMO is not in the curated acronym set), so the split keeps it.
    expect(fixed.company).toBe('Bmo Capital Markets')
    // Same writer as a fresh import: 3-part input, known region + country.
    expect(fixed.location).toBe('Toronto, ON, CA')

    // Gated: a second run is a no-op.
    expect(migrateLinkedInCompanyLocationV1()).toEqual({ updated: 0 })
  })

  it('leaves non-LinkedIn rows and rows that already have a location alone', () => {
    const other = createJob({
      ...baseInput,
      company: 'Acme — Toronto, Ontario, Canada',
      location: '',
      url: 'https://example.com/job/1'
    }).job
    const located = createJob({
      ...baseInput,
      company: 'Acme — Toronto, Ontario, Canada',
      location: 'Toronto, ON',
      url: 'https://www.linkedin.com/jobs/view/2'
    }).job
    const otherCompany = other.company
    const locatedCompany = located.company

    expect(migrateLinkedInCompanyLocationV1()).toEqual({ updated: 0 })
    expect(getJob(other.id)!.company).toBe(otherCompany)
    expect(getJob(located.id)!.company).toBe(locatedCompany)
  })
})

describe('migrateFabricatedScoresV1', () => {
  it('clears the legacy 0.31 placeholder and its fit bookkeeping', () => {
    const { job } = createJob({
      ...baseInput,
      score: 0.31,
      fit_rationale: 'Heuristic score based on keyword overlap.',
      fit_breakdown: { matched_skills: [], missing_skills: [], experience_years_match: null },
      fit_score_version: 0,
      fit_source: 'heuristic',
      fit_last_error: 'All models rate limited (429)'
    })
    expect(job.score).toBe(0.31)
    expect(job.match_grade).toBe('D')

    expect(migrateFabricatedScoresV1()).toEqual({ cleared: 1 })

    const fixed = getJob(job.id)!
    expect(fixed.score).toBeNull()
    expect(fixed.match_grade).toBeNull()
    expect(fixed.fit_rationale).toBeNull()
    expect(fixed.fit_breakdown).toBeNull()
    // Cleared so the backlog re-seeds the job instead of treating it as
    // scored against the current CV.
    expect(fixed.fit_score_version).toBeNull()
    expect(fixed.fit_source).toBeNull()
    // A failure note is not a verdict - kept so the user still knows why.
    expect(fixed.fit_last_error).toBe('All models rate limited (429)')

    // Gated: a second run is a no-op.
    expect(migrateFabricatedScoresV1()).toEqual({ cleared: 0 })
  })

  it('keeps a real LLM verdict that happens to be 0.31, and any other score', () => {
    const llm = createJob({
      ...baseInput,
      score: 0.31,
      fit_source: 'llm',
      fit_score_version: 2
    }).job
    const other = createJob({
      ...baseInput,
      title: 'Other Role',
      url: 'https://example.com/job/2',
      score: 0.74
    }).job

    expect(migrateFabricatedScoresV1()).toEqual({ cleared: 0 })
    expect(getJob(llm.id)!.score).toBe(0.31)
    expect(getJob(other.id)!.score).toBe(0.74)
  })
})

describe('markResponse is set-once', () => {
  it('keeps the first answer when a second response arrives', () => {
    // The funnel counts jobs that answered; a later interview must not move
    // the date forward and make the first answer look slower than it was.
    const { job } = createJob(baseInput)
    markResponse(job.id, 1_000)
    markResponse(job.id, 2_000)
    expect(getJob(job.id)!.response_at).toBe(1_000)
  })

  it('accepts an earlier stamp, so a backdated answer wins', () => {
    const { job } = createJob(baseInput)
    markResponse(job.id, 2_000)
    markResponse(job.id, 1_000)
    expect(getJob(job.id)!.response_at).toBe(1_000)
  })
})

describe('recordJobResponse', () => {
  it('records the answer in one write: status, first response, application and note', () => {
    const { job } = createJob(baseInput)
    const updated = recordJobResponse({
      jobId: job.id,
      kind: 'screen',
      at: 1_000,
      note: 'Recruiter called'
    })

    expect(updated.status).toBe('follow_up')
    expect(updated.response_at).toBe(1_000)
    const apps = listApplications().filter((a) => a.job_id === job.id)
    expect(apps).toHaveLength(1)
    expect(apps[0].status).toBe('follow_up')
    expect(apps[0].notes).toBe('Recruiter called')
  })

  it('does not move the first response or duplicate the note on a second answer', () => {
    // screen, then interview: the pipeline advances, the first-answer date
    // stays, and the same note is not appended twice (a retry or a double
    // click is the same answer).
    const { job } = createJob(baseInput)
    recordJobResponse({ jobId: job.id, kind: 'screen', at: 1_000, note: 'Recruiter called' })
    recordJobResponse({ jobId: job.id, kind: 'interview', at: 2_000, note: 'Recruiter called' })

    const fresh = getJob(job.id)!
    expect(fresh.status).toBe('interviewing')
    expect(fresh.response_at).toBe(1_000)
    const app = listApplications().find((a) => a.job_id === job.id)!
    expect(app.notes).toBe('Recruiter called')
  })

  it('schedules an interview at its own time, with the note attached', () => {
    const { job } = createJob(baseInput)
    recordJobResponse({
      jobId: job.id,
      kind: 'interview',
      at: 1_000,
      interviewAt: 9_000,
      note: 'Panel'
    })

    const [interview] = listInterviews()
    expect(interview.scheduled_at).toBe(new Date(9_000).toISOString())
    expect(interview.type).toBe('video')
    expect(interview.duration_minutes).toBe(60)
    expect(interview.notes).toBe('Panel')
  })

  it('books one interview per (application, time), so a retried IPC is not a second interview', () => {
    const { job } = createJob(baseInput)
    recordJobResponse({ jobId: job.id, kind: 'interview', at: 1_000, interviewAt: 9_000 })
    // The reply was lost and the renderer sent the same answer again.
    recordJobResponse({ jobId: job.id, kind: 'interview', at: 1_000, interviewAt: 9_000 })
    expect(listInterviews()).toHaveLength(1)

    // A different time is a reschedule, and is a real second booking.
    recordJobResponse({ jobId: job.id, kind: 'interview', at: 1_000, interviewAt: 10_000 })
    expect(listInterviews()).toHaveLength(2)
  })

  it('lands in the outcome funnel: a screen is applied and responded, not interviewed', () => {
    // The seam between the store write and the derived stats: record through
    // the real store, then compute over the rows it produced.
    const { job } = createJob(baseInput)
    recordJobResponse({ jobId: job.id, kind: 'screen', at: 1_000 })

    const stats = computeOutcomeStats(listJobs(), listApplications(), listInterviews())
    expect(stats.byGrade[0]).toMatchObject({ applied: 1, responded: 1, interviewed: 0 })
  })

  it('lands in the outcome funnel: an interview is also interviewed', () => {
    const { job } = createJob(baseInput)
    recordJobResponse({ jobId: job.id, kind: 'interview', at: 1_000, interviewAt: 9_000 })

    const stats = computeOutcomeStats(listJobs(), listApplications(), listInterviews())
    expect(stats.byGrade[0]).toMatchObject({ applied: 1, responded: 1, interviewed: 1 })
  })

  it('marks the status user-owned so the document recompute cannot undo it', () => {
    // updateJob sets manual_status for the same reason; bypassing it here
    // would let a later review of the CV flip "rejected" back to "ready".
    const { job } = createJob(baseInput)
    recordJobResponse({ jobId: job.id, kind: 'rejected', at: 1_000 })
    expect(getJob(job.id)!.manual_status).toBe(1)
  })

  it('rejects a job that no longer exists instead of writing an orphan application', () => {
    expect(() => recordJobResponse({ jobId: 999_999, kind: 'offer', at: 1_000 })).toThrow('Job not found')
    expect(listApplications().filter((a) => a.job_id === 999_999)).toHaveLength(0)
  })
})
