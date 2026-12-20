import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api'
import Modal from '../components/Modal'
import { LocationAutocomplete } from '../components/LocationAutocomplete'
import { KeywordGapsPanel } from '../components/KeywordGapsPanel'
import { KeywordUnknownList } from '../components/KeywordUnknownList'
import { AtsKeywordPanel } from '../components/AtsKeywordPanel'
import RuleCheckList from '../components/RuleCheckList'
import { extractRulesFromFeedback } from '../documentRules'
import { notify } from '../components/Notifications'
import type { Application, Document, Job, JobStatus, KeywordCategory, KeywordResult, RecordJobResponseInput } from '../types'
import { AUTO_REGEN_MIN_FIT, PASSING_REVIEW_SCORE, STATUS_COLORS, STATUS_LABELS } from '../types'
import { EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_LABELS, WORK_MODES, formatEmploymentType } from '../employmentType'
import { enqueueFitRecompute, isJobInFitQueue } from '../fitQueue'
import { prefillFromEmail } from '../outcomeStats'
import { toastErrorSummary, errorText } from '../aiErrorSummary'
import { jobContext, openNotificationCenter, recordNotification, reportFailure } from '../notifications/record'
import { formatJobDate } from '../utils'

interface Props {
  job: Job
  onBack: () => void
  onUpdate: (job: Job) => void
  onDelete: (id: number) => void
  // Sibling navigation: step through the jobs in the My Jobs
  // filtered list. JobsPage owns the list and the fetch; this page
  // just decides which ids are prev/next relative to the open job.
  filteredJobIds: number[]
  onNavigateSibling: (id: number) => void
}

// Display labels for the four keyword categories. Mirrors the map in
// KeywordGapsPanel.tsx — kept local so JobDetail can render the
// "all keywords" grouped chip block without forcing that component to
// export its internal label table.
const CATEGORY_LABELS: Record<KeywordCategory, string> = {
  hard: 'Hard Skills',
  soft: 'Soft Skills',
  cert: 'Certifications',
  seniority: 'Seniority Cues'
}

// The one sentence a content-review failure is reported with. Two call
// sites used to build it inline (the document sweep and the Review
// button) and were free to drift; more to the point it is now the toast
// AND the notification-center `message`, and if those two strings ever
// differ the center will show the user one error while the toast
// apologises for another.
function contentReviewFailed(error: unknown): string {
  return `Content review failed: ${toastErrorSummary(errorText(error))}`
}

/**
 * Which document an occurrence belongs to. The type alone is not enough:
 * two failures on the same type (the sweep regenerates into a new row and
 * retries) would otherwise render as two indistinguishable entries in the
 * expanded group.
 */
function docLabel(doc: Document): string {
  return `${doc.type === 'cv' ? 'CV' : 'Cover letter'} #${doc.id}`
}

// The kinds a response can be. The kind → pipeline status mapping lives in
// the main process (`recordJobResponse`), which owns the write; the page only
// needs the labels and the form.
const RESPONSE_KINDS: RecordJobResponseInput['kind'][] = ['rejected', 'screen', 'interview', 'offer']

type ResponseKind = RecordJobResponseInput['kind']

// '' is the placeholder, not a kind: the modal opens with nothing chosen so a
// rejection is never recorded as a screen just because screen was first.
type ResponseKindChoice = ResponseKind | ''

const RESPONSE_KIND_LABELS: Record<ResponseKind, string> = {
  rejected: 'Rejected',
  screen: 'Screen or recruiter call',
  interview: 'Interview',
  offer: 'Offer'
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

// <input type="date"> / <input type="datetime-local"> speak LOCAL wall-clock
// strings. toISOString() would shift the value across midnight for anyone
// not on UTC, so the controls are filled from local fields instead.
function localDateValue(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function localDateTimeValue(d: Date): string {
  return `${localDateValue(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

// An interview is a future event, so its default is an hour out rather than
// the instant the response is being recorded.
function defaultInterviewTime(): string {
  return localDateTimeValue(new Date(Date.now() + 60 * 60 * 1000))
}

// A date input is a local calendar day, so it is parsed as local midnight.
// `new Date('YYYY-MM-DD')` is UTC and would render as the previous day for
// users west of it. A cleared field falls back to now: the date is optional,
// but the response timestamp is the point of the form.
function dateInputToMs(value: string): number {
  return value ? new Date(`${value}T00:00:00`).getTime() : Date.now()
}

export default function JobDetail({ job, onBack, onUpdate, onDelete, filteredJobIds, onNavigateSibling }: Props) {
  const [application, setApplication] = useState<Application | null>(null)
  const [documents, setDocuments] = useState<Document[]>([])
  const [tailoring, setTailoring] = useState<'cv' | 'cover_letter' | null>(null)
  // Re-render trigger: the fit queue is module-scope, so we subscribe
  // to its `app:fit-pending-jobs` event to refresh the per-button
  // "in queue for this job" state. isJobInFitQueue is a Set lookup;
  // we just need a counter to make React notice the change.
  const [, setFitQueueTick] = useState(0)
  const [companyBlacklisted, setCompanyBlacklisted] = useState(false)
  const [blacklistBusy, setBlacklistBusy] = useState(false)
  const [showApply, setShowApply] = useState(false)
  const [applyMethod, setApplyMethod] = useState('Email')
  const [contactEmail, setContactEmail] = useState('')
  const [contactName, setContactName] = useState('')
  // Record-response form. Local state, like the apply modal: the write is the
  // single `jobs:recordResponse` IPC, and `load()` re-reads the result.
  const [showResponse, setShowResponse] = useState(false)
  const [responseKind, setResponseKind] = useState<ResponseKindChoice>('')
  const [responseDate, setResponseDate] = useState(localDateValue(new Date()))
  const [responseNote, setResponseNote] = useState('')
  // The pasted email is kept only so the textarea stays a textarea (the user
  // can fix a typo); the form's real state is the kind and note it seeds.
  const [pastedEmail, setPastedEmail] = useState('')
  // The note value the last paste wrote. A later paste may replace the note
  // only while it is still empty or still exactly this value - once the user
  // edits it, the note is theirs.
  const lastPrefillNote = useRef<string | null>(null)
  // The interview's own clock, separate from the response date: the answer
  // arrives today, the interview may be next week.
  const [interviewAt, setInterviewAt] = useState(defaultInterviewTime())
  const [savingResponse, setSavingResponse] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState(job.title)
  const [editCompany, setEditCompany] = useState(job.company)
  const [editLocation, setEditLocation] = useState(job.location ?? '')
  const [editDesc, setEditDesc] = useState(job.description ?? '')
  const [editNotes, setEditNotes] = useState(job.notes ?? '')
  const [editSalaryRange, setEditSalaryRange] = useState(job.salary_range ?? '')
  const [editRequirements, setEditRequirements] = useState(job.requirements ?? '')
  const [editApplicationRequirements, setEditApplicationRequirements] = useState(job.application_requirements ?? '')
  const [editHiringManager, setEditHiringManager] = useState(job.hiring_manager ?? '')
  const [editEmploymentType, setEditEmploymentType] = useState(job.employment_type ?? '')
  const [editWorkMode, setEditWorkMode] = useState(job.work_mode ?? '')
  const [editSource, setEditSource] = useState(job.source ?? '')
  const [editApplicationDeadline, setEditApplicationDeadline] = useState(
    job.application_deadline ? job.application_deadline.slice(0, 10) : ''
  )
  const [editUrl, setEditUrl] = useState(job.url ?? '')
  const [viewDoc, setViewDoc] = useState<Document | null>(null)
  const [docTitle, setDocTitle] = useState('')
  const [docContent, setDocContent] = useState('')
  const [savingDoc, setSavingDoc] = useState(false)
  const [exportingDoc, setExportingDoc] = useState(false)
  const [regeneratingSection, setRegeneratingSection] = useState<string | null>(null)
  // Subscribe to the fit queue's per-job pending events so the
  // recompute-fit button shows its own spinner when this job is in
  // the queue (queued or actively running). Multiple JobDetail tabs
  // each get their own subscription; cleanup runs on unmount.
  useEffect(() => {
    const onPending = () => setFitQueueTick((n) => n + 1)
    window.addEventListener('app:fit-pending-jobs', onPending)
    return () => window.removeEventListener('app:fit-pending-jobs', onPending)
  }, [])
  const fitInQueue = isJobInFitQueue(job.id)

  // Announce "the user is currently viewing this job" so the fit
  // queue can suppress its "fit computed" toast while the user is
  // already on the detail page. Emit on mount and whenever the
  // viewed job changes; clear on unmount. Other components (the
  // queue) listen for app:viewedJob to decide whether to show the
  // "click to open" toast or skip it entirely.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('app:viewedJob', { detail: { jobId: job.id } }))
    return () => {
      window.dispatchEvent(new CustomEvent('app:viewedJob', { detail: { jobId: null } }))
    }
  }, [job.id])
  const [reviewing, setReviewing] = useState<'cv' | 'cover_letter' | null>(null)
  const [selectedSection, setSelectedSection] = useState('')
  const [regenContext, setRegenContext] = useState('')
  const [descriptionExpanded, setDescriptionExpanded] = useState(false)
  // Measured line-height (px) for the description card. The child
  // DescriptionCard measures the actual rendered line-height from a
  // hidden sentinel that mirrors the card's text styles, then calls
  // onLineHeightMeasured. We mirror it into a CSS custom property so
  // the child can reference it via var(--desc-line-height) in its
  // max-height / fade-out gradient without prop-drilling.
  const handleLineHeightMeasured = useCallback((px: number) => {
    document.documentElement.style.setProperty('--desc-line-height', `${px}px`)
  }, [])

  useEffect(() => {
    load()
  }, [job.id])

  // Sidebar refresh button: re-run load() to pick up latest job,
  // application, and documents from the store. Same pattern as
  // JobsPage's app:refresh handler.
  //
  // Through a ref, because `load` closes over `job.id` and `currentJob`
  // and this component is not remounted when the user navigates to a
  // sibling job — JobsPage swaps `selectedJob` in place. A listener
  // registered with `[]` therefore captured the FIRST job opened, and a
  // refresh re-ran the whole verification sweep for a job the user was no
  // longer looking at. Harmless while the sweep only produced toasts;
  // now that it writes durable records citing a job, it would attribute
  // one job's failures to another — which is a fabricated field, the one
  // thing this app does not do.
  const loadRef = useRef(load)
  // Assigned during render rather than in an effect, which is a full
  // render behind. No current dispatch site lands in that window — the
  // Sidebar's refresh is its own click, so the next task has already
  // flushed — but the assignment is idempotent and reads only its own
  // argument, so StrictMode's double render is harmless and there is no
  // reason to leave a known-stale read in place.
  loadRef.current = load
  useEffect(() => {
    const onRefresh = () => { void loadRef.current() }
    window.addEventListener('app:refresh', onRefresh)
    return () => window.removeEventListener('app:refresh', onRefresh)
  }, [])

  // Local mirror of the job prop. The parent owns navigation (it decides
  // whether JobDetail is shown at all), but it intentionally does NOT push
  // in-place mutations back into the `job` prop on the next render — that
  // would race with the user's Back button. Instead, the parent propagates
  // list-state changes only. We mirror the latest job locally so that an
  // action like Save Edits or Recompute Fit updates the page immediately
  // (title, description, score, etc.) without waiting for the user to
  // navigate away and back.
  const [currentJob, setCurrentJob] = useState<Job>(job)
  useEffect(() => {
    setCurrentJob(job)
    // Keep the edit form in sync with the latest saved values so that if
    // the user re-enters edit mode after a save, the fields show what was
    // just persisted (not the values they had typed before saving).
    if (!editing) {
      setEditTitle(job.title)
      setEditCompany(job.company)
      setEditLocation(job.location ?? '')
      setEditDesc(job.description ?? '')
      setEditNotes(job.notes ?? '')
      setEditSalaryRange(job.salary_range ?? '')
      setEditRequirements(job.requirements ?? '')
      setEditApplicationRequirements(job.application_requirements ?? '')
      setEditHiringManager(job.hiring_manager ?? '')
      setEditEmploymentType(job.employment_type ?? '')
      setEditWorkMode(job.work_mode ?? '')
      setEditSource(job.source ?? '')
      setEditApplicationDeadline(job.application_deadline ? job.application_deadline.slice(0, 10) : '')
      setEditUrl(job.url ?? '')
    }
  }, [job, editing])

  // Structured keyword extraction result for the "all keywords by
  // category" grouped chip block and the KeywordGapsPanel.
  //
  // Two-stage IPC (v3):
  //   1. `extractJobKeywords` returns the rule-only result synchronously
  //      (~5ms) so the chips and gaps panel render immediately. This is
  //      always the v2 behavior — the keyword panel is part of the page
  //      and must not depend on an LLM being available.
  //   2. `refineJobKeywords` runs the v3 LLM orchestrator in the
  //      background. On success, the result replaces the rule-only one
  //      (LLM's recall + unknown-phrase list). On failure, the rule-only
  //      result stands.
  //
  // Re-fetches whenever the underlying job description changes (the only
  // path that can shift category/weight).
  const [structuredResult, setStructuredResult] = useState<KeywordResult | null>(null)
  useEffect(() => {
    let cancelled = false
    api.extractJobKeywords(job.id).then((r) => {
      if (cancelled) return
      setStructuredResult(r)
    }).catch((err) => {
      if (cancelled) return
      // Non-fatal: the page still renders without the chip block +
      // gaps panel. Surface as a toast so the user knows the UI is
      // missing one of its affordances rather than failing silently.
      reportFailure({
        source: 'ai',
        message: `Keyword extraction failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
        fullMessage: errorText(err),
        job: jobContext(currentJob),
      })
    })
    return () => { cancelled = true }
  }, [job.id, currentJob.description])

  // Fire-and-forget LLM refinement. If the LLM is unavailable, slow, or
  // rate-limited, the rule-only result from `extractJobKeywords` stands.
  // The unknown-phrase list surfaces when the LLM call completes.
  useEffect(() => {
    let cancelled = false
    api.refineJobKeywords(job.id).then((r) => {
      if (cancelled) return
      setStructuredResult(r)
    }).catch(() => {
      // Silent: the rule-only result is already rendered.
    })
    return () => { cancelled = true }
  }, [job.id, currentJob.description])

  // Surface the fit-scorer failure as a toast when the page opens with one
  // already set AND there's no prior score to fall back on. If a prior
  // score/rationale/breakdown are present, the card is the source of truth
  // and we don't add a toast on top.
  const fitErrorToasted = useRef(false)
  useEffect(() => {
    if (fitErrorToasted.current) return
    const err = job.fit_last_error
    if (err && job.score == null) {
      // The stored fit_last_error is a multi-line dump (one line per
      // attempted model with full provider error JSON). For the toast
      // we want the summary only — the first line, with any trailing
      // ":" stripped so the toast ends with a sentence terminator.
      // The full text is still in currentJob.fit_last_error if you
      // need to inspect it (e.g. via a future "details" affordance).
      reportFailure({
        source: 'ai',
        message: `Fit score unavailable: ${toastErrorSummary(err)}`,
        fullMessage: err,
        job: jobContext(currentJob),
        ttl: 12000,
      })
      fitErrorToasted.current = true
    }
  }, [job.id, job.fit_last_error, job.score])

  // Reflect the current blacklist status of this job's company.
  useEffect(() => {
    let cancelled = false
    if (!job.company) {
      setCompanyBlacklisted(false)
      return
    }
    api.listBlacklistedCompanies().then((list) => {
      if (cancelled) return
      const lc = job.company!.toLowerCase()
      setCompanyBlacklisted(list.some((c) => c.toLowerCase() === lc))
    })
    return () => { cancelled = true }
  }, [job.id, job.company])

  async function handleToggleBlacklist() {
    if (!job.company || blacklistBusy) return
    setBlacklistBusy(true)
    try {
      if (companyBlacklisted) {
        await api.removeBlacklistedCompany(job.company)
        setCompanyBlacklisted(false)
        notify(`${currentJob.company} removed from blacklist.`, 'info')
      } else {
        if (!confirm(`Stop sourcing new jobs from ${currentJob.company}?`)) return
        await api.addBlacklistedCompany(job.company)
        setCompanyBlacklisted(true)
        notify(`${currentJob.company} blacklisted — future scans will skip them.`, 'info')
      }
    } catch (err) {
      reportFailure({
        source: 'app',
        message: `Blacklist update failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
        fullMessage: errorText(err),
        job: jobContext(currentJob),
      })
    } finally {
      setBlacklistBusy(false)
    }
  }

  async function load() {
    // Never rejects. Every caller floats this promise — the mount effect
    // ignores its return value and `app:refresh` does `void load()` — so
    // a throw out of here was an unhandled rejection with no owner, and
    // the first thing it could throw on was the fetch that picks up the
    // new job status AFTER the sweep has already done its work. That is
    // the defect this whole function is being restructured around: the
    // expensive part (talking to the model pool) ran first and its
    // failures were held in a local array until an unrelated network call
    // had returned, so a rejection there threw away every one of them.
    try {
      await runLoad()
    } catch (err) {
      // Only reachable from the two fetches that produce the page itself.
      // The sweep's own failures are recorded inside the loop, so by the
      // time anything reaches here they are already durable.
      reportFailure({
        source: 'app',
        message: `Could not load job: ${errorText(err)}`,
        fullMessage: errorText(err),
        job: jobContext(job),
      })
    }
  }

  async function runLoad() {
    let [app, docs] = await Promise.all([
      api.getOrCreateApplication(job.id),
      api.listDocuments(job.id)
    ])
    docs = docs.filter((d) => d.job_id === job.id)
    setApplication(app)
    setDocuments(docs)

    // Step 1: verify any documents still missing a verification score (retry on low score)
    //
    // The sweep speaks ONCE. It used to call `notify` per document, from
    // one tick, on mount and again after every Generate — so one generate
    // click produced one toast per unreviewed document, and the toast
    // funnel's byte-equality dedupe could not save it because each
    // document's error text differs (`12 errors: 11 rate limited, 1 other.`
    // vs `... 10 rate limited, 2 other.`): each document is a separate
    // rotation over independent providers, so the bucket counts move. Ten
    // toasts, ten different sentences, nothing to collapse.
    //
    // So the per-document detail goes to the notification center, where it
    // is grouped, expandable and dismissable, and the toast names the count
    // and points there. The sweep is still how the user learns a review
    // failed — that is not what changed.
    const swept = docs.filter((d) => d.verification_score == null)
    // One citation for the whole sweep, taken from `job` — the prop this
    // `load` closure was created for, which is the job whose documents are
    // being swept. Derived once here rather than per failure so it cannot
    // drift mid-loop, and derived from `job` rather than `currentJob`
    // because `setCurrentJob` runs in a separate effect and does not land
    // until a re-render, so `currentJob` still holds the PREVIOUS job for
    // the whole sweep on sibling navigation. A record citing the wrong job
    // is a fabricated field in the one row meant to be the durable answer.
    const citation = jobContext(job)
    let failures = 0
    // The first failure's error, kept so the single-document case can
    // still say what went wrong rather than a count of one. Only the
    // first is ever read: the aggregate wording covers the rest, and
    // holding all of them would be the array this function just got rid of.
    let firstFailure: unknown = null
    let queued = 0
    for (const doc of swept) {
      try {
        const outcome = await ensureDocVerified(doc)
        const verified = outcome.doc
        if (verified) {
          docs = docs.map((d) => (d.type === doc.type ? verified : d))
          setDocuments(docs)
        }
        if (outcome.queued) queued++
      } catch (err) {
        // Recorded HERE, where the failure is known, and not at the end of
        // the sweep. Holding it in `failures` until after the re-fetch
        // below meant the record depended on that call returning: if it
        // rejected, every failure the sweep had just discovered was
        // discarded along with the whole sweep, silently, and the user was
        // told nothing at all. A re-fetch is not part of producing a
        // failure, so it must not be in the path of recording one.
        //
        // Through `recordNotification` and NOT `reportFailure`: this is
        // the per-document detail, and `reportFailure` toasts as well as
        // records, so calling it per failure would put N toasts back on
        // screen — the exact flood this sweep was restructured to remove.
        // The one toast that does happen is below, naming the count.
        void recordNotification({
          type: 'error',
          source: 'ai',
          message: contentReviewFailed(err),
          // The raw error, not the summary: this is the per-model rotation
          // `toastErrorSummary` threw away, and on the manual path there is
          // no queue row's `lastError` holding it anywhere else.
          fullMessage: `${docLabel(doc)}\n${errorText(err)}`,
          job: citation,
        })
        failures++
        if (failures === 1) firstFailure = err
      }
    }
    // Note: status transitions off document changes are owned by the backend
    // (recomputeJobStatusFromDocs in electron/database.ts). The frontend
    // re-fetches the job below to pick up the new status.
    //
    // Which is all this call is for, and which is why it is allowed to
    // fail on its own terms: it picks up a status the BACKEND already
    // transitioned. Every failure above is in the store by now, and none of
    // them is waiting on this. A rejected re-fetch must not become a
    // silent failure of its own either — it is a real thing that went
    // wrong and the user is owed to hear it — so it is caught here and
    // reported rather than thrown, which is what used to swallow the sweep.
    try {
      const refreshed = await api.getJob(job.id)
      if (refreshed) {
        setCurrentJob(refreshed)
        onUpdate(refreshed)
      }
    } catch (err) {
      reportFailure({
        source: 'app',
        message: `Could not refresh job status: ${errorText(err)}`,
        fullMessage: errorText(err),
        job: citation,
      })
    }

    announceSweep(swept.length, failures, firstFailure, queued)
  }

  /**
   * One sweep, one toast. See `runLoad()` for what this replaced.
   *
   * Records are written in the sweep loop, at the point each failure is
   * known, so this function only speaks. That split is the mechanism and
   * not an organisational preference: the record must not be downstream of
   * anything that can fail, and a toast is downstream of the whole sweep by
   * definition because it reports how the sweep went.
   *
   * Failures win over queued work, because a failure is the thing the user
   * has to act on and a queued request is visible in two places already
   * (the queue tab, and the document's own "Pending review…" state). When
   * the sweep managed to queue something but nothing failed, it still says
   * so — with a count, so two documents queued read as two and not as the
   * two near-identical sentences the old per-document pings produced.
   */
  function announceSweep(
    sweptCount: number,
    failures: number,
    firstFailure: unknown,
    queued: number
  ): void {
    if (failures > 0) {
      const many = failures > 1
      const message = many
        ? `Content review failed on ${failures} of ${sweptCount} document${sweptCount === 1 ? '' : 's'} — every error is in the notification center.`
        : contentReviewFailed(firstFailure)
      notify({ message, type: 'error', action: { label: 'View', onClick: openNotificationCenter } })
      return
    }
    if (queued > 0) {
      const noun = queued === 1 ? 'review' : 'reviews'
      notify(
        `AI is rate-limited — ${queued} ${noun} added to the queue. Will retry automatically.`,
        'info'
      )
    }
  }

  // The AUTOMATIC half of this page's document work, and it is worth being
  // precise about why, because this function used to be the reason opening a
  // job page spent the user's budget.
  //
  // It is not a gesture. It runs on mount (`useEffect(() => { load() },
  // [job.id])`), on the sidebar's Refresh, and after every Generate / Apply /
  // status change — nobody pressed anything for any of those. So it asks for
  // the review through `autoVerifyDocument` / `autoTailorDocument` rather than
  // `verifyDocument` / `tailorDocument`, which are the buttons' channels. The
  // main process runs the same work for both pairs through one shared
  // function per intent; what the CHANNEL decides is everything else. The
  // buttons' calls skip the daily spend cap and their queue rows carry a
  // one-shot grant, while these spend the app's budget and their rows obey
  // the `auto_queue_verify_*` / `auto_queue_cv` switches. Sharing a channel
  // meant every page open armed a grant nobody asked for — five opens, five
  // uncapped requests on a ledger already over its cap, on the reviewer's
  // measurement.
  //
  // Nothing a person was waiting on is lost by this: the Review and
  // Regenerate buttons keep their own uncapped path, and a document nobody
  // asked to review is the app's own business. It is also more truthful
  // about the setting: "auto-queue reviews" off now really does stop the app
  // reviewing on its own, instead of being overruled by a page load.
  async function ensureDocVerified(doc: Document): Promise<{ doc: Document | null; queued: boolean }> {
    let queued = false
    const v = await api.autoVerifyDocument(job.id, doc.id, doc.type)
    if ('queued' in v) {
      // Reported by the caller, once for the whole sweep, instead of from
      // here. This function used to `notify` directly, which is how two
      // documents in one tick produced '…verification added to queue.' AND
      // '…regeneration added to queue.' — two visible toasts from one mount
      // with nothing for the dedupe to collapse.
      //
      // Counted only when this sweep ADDED the row: `queued` is false when
      // the `auto_queue_verify_*` switch refused it or when the work was
      // already queued, and announcing either as "added to the queue" would
      // be the app telling the user about work it did not do.
      queued = v.queued === true
      return { doc: null, queued }
    }
    if (v.kind === 'skip') {
      // Don't carry over a stale verification_score into a skip state — clear
      // it on the local doc so the render code falls back to "Pending review…"
      // and doesn't keep showing a misleading 100/100 ✓.
      return { doc: { ...doc, verification_score: null, verification_feedback: v.feedback }, queued }
    }
    if (v.score >= PASSING_REVIEW_SCORE) {
      return { doc: { ...doc, verification_score: v.score, verification_feedback: v.feedback }, queued }
    }
    // The repair ladder is unattended spend, so it only runs for a job the
    // candidate would pursue: a real fit score at or above the floor. No
    // score means "not assessed", which does not clear the bar. The
    // reviewed document keeps its score either way; a person pressing
    // Regenerate is never gated.
    if (job.score == null || job.score * 100 < AUTO_REGEN_MIN_FIT) {
      return { doc: { ...doc, verification_score: v.score, verification_feedback: v.feedback }, queued }
    }
    let prevFeedback = v.feedback
    let bestId = doc.id
    let bestScore = v.score
    let attempts = 0
    const MAX_ATTEMPTS = 5
    while (attempts < MAX_ATTEMPTS) {
      attempts++
      // The automatic channel, like the review above: this loop is the
      // sweep's own repair ladder, reached because a review scored under
      // the pass bar, and nobody pressed Regenerate. Same five-rounds
      // shape, app's budget.
      //
      // Same context shape as the queue's own rebuild: the row to replace
      // in place, and the critique to answer. This used to stuff both into
      // `base_content`, which REPLACES the real base CV in the prompt - so
      // the writer lost the candidate's actual background and never got a
      // review section at all.
      const r = await api.autoTailorDocument({
        job_id: job.id,
        document_type: doc.type,
        document_id: bestId,
        reviewFeedback: prevFeedback
      })
      if ('queued' in r) {
        // AI is rate-limited; bail with the best score we've seen so far.
        // The previous document keeps whatever score was last persisted.
        // Counted, not announced: see `announceSweep`. Counted only if this
        // call added the row, for the reason given above.
        queued = r.queued === true
        break
      }
      bestId = r.document_id
      const app = await api.getOrCreateApplication(job.id)
      await api.updateApplication(app.id, {
        [doc.type === 'cv' ? 'cv_document_id' : 'cover_letter_document_id']: bestId
      })
      const v2 = await api.autoVerifyDocument(job.id, bestId, doc.type)
      if ('queued' in v2) {
        queued = v2.queued === true
        break
      }
      if (v2.kind === 'skip') {
        // Bail with the best score we've seen so far; the doc row keeps
        // whatever score was last persisted on it.
        break
      }
      bestScore = v2.score
      prevFeedback = v2.feedback
      // The same bar the queue uses; `v2.passed` is the reviewer's own
      // 70-based flag and would stop one round early.
      if (v2.score >= PASSING_REVIEW_SCORE) break
    }
    const final = await api.listDocuments(job.id).then((ds) => ds.find((d) => d.id === bestId))
    return {
      doc: final || { ...doc, id: bestId, verification_score: bestScore, verification_feedback: prevFeedback },
      queued,
    }
  }

  // A BUTTON, which is what makes `api.tailorDocument` the right channel here:
  // it is the one whose handler may spend the user's call budget and whose
  // queue row may carry the one-shot grant. The sweep above deliberately does
  // not come through here, and why is a comment on THAT function.
  async function handleTailor(type: 'cv' | 'cover_letter') {
    setTailoring(type)
    try {
      // Acting on an existing document is a REBUILD, so it carries the same
      // context the automatic lanes do: the row to replace in place, and the
      // stored review feedback to answer. Without them the button wrote a
      // blind second version as a brand-new row.
      const target = type === 'cv' ? cv : coverLetter
      const result = await api.tailorDocument({
        job_id: job.id,
        document_type: type,
        ...(target
          ? { document_id: target.id, reviewFeedback: target.verification_feedback ?? undefined }
          : {})
      })
      if (result && typeof result === 'object' && 'queued' in result) {
        notify('AI is rate-limited — generation added to queue. Will retry automatically.', 'info')
        return
      }
      await api.updateApplication(application!.id, {
        [type === 'cv' ? 'cv_document_id' : 'cover_letter_document_id']: result.document_id
      })
      const updated = await api.updateJob(job.id, { status: 'tailoring' })
      setCurrentJob(updated)
      onUpdate(updated)
      await load()
    } catch (err) {
      reportFailure({
        source: 'ai',
        message: `Generation failed: ${toastErrorSummary(errorText(err))}`,
        // The whole rotation, which `toastErrorSummary` deliberately threw
        // away to keep the toast short. The press's queue row keeps its own
        // `lastError`, but that is a queue detail rather than the answer to
        // the button - summarising it on screen still loses it from the
        // surface the user is actually looking at.
        fullMessage: errorText(err),
        job: jobContext(currentJob),
      })
    } finally {
      setTailoring(null)
    }
  }

  async function handleApply() {
    if (!application) return
    await api.markApplied(application.id, applyMethod, contactEmail || undefined, contactName || undefined)
    const updated = await api.updateJob(job.id, { status: 'applied' })
    setCurrentJob(updated)
    onUpdate(updated)
    setShowApply(false)
    await load()
  }

  // Reset the form each time it opens: the defaults are "today"/"an hour
  // out", and a second response must not inherit the first one's note or
  // interview slot.
  function openResponseModal() {
    const now = new Date()
    setResponseKind('')
    setResponseDate(localDateValue(now))
    setResponseNote('')
    setInterviewAt(defaultInterviewTime())
    setPastedEmail('')
    lastPrefillNote.current = null
    setShowResponse(true)
  }

  // Paste-to-prefill: the email seeds the kind and the note, and nothing
  // more. It is not a lock - the select and the note stay ordinary inputs,
  // and the last edit wins. A text with no recognizable kind leaves the
  // select on its placeholder rather than guessing a kind.
  function handleEmailChange(text: string) {
    setPastedEmail(text)
    const prefill = prefillFromEmail(text)
    if (prefill.kind) setResponseKind(prefill.kind)
    // Only replace a note the prefill itself wrote (or an empty one). A
    // hand-typed or hand-edited note is the user's work, and touching the
    // email field again must not silently discard it.
    if (responseNote === '' || responseNote === lastPrefillNote.current) {
      lastPrefillNote.current = prefill.note
      setResponseNote(prefill.note)
    }
  }

  async function handleRecordResponse() {
    if (savingResponse || !responseKind) return
    setSavingResponse(true)
    try {
      // One store action, not four IPC writes: a failure between them used
      // to leave the job half-recorded and a retry duplicated the note or
      // the interview. The main process owns the kind → status mapping.
      await api.recordJobResponse({
        jobId: job.id,
        kind: responseKind,
        at: dateInputToMs(responseDate),
        note: responseNote.trim() || undefined,
        ...(responseKind === 'interview'
          ? { interviewAt: interviewAt ? new Date(interviewAt).getTime() : Date.now() }
          : {})
      })
      setShowResponse(false)
      await load()
    } catch (err) {
      reportFailure({
        source: 'app',
        message: `Failed to record response: ${err instanceof Error ? err.message : 'Unknown error'}`,
        fullMessage: errorText(err),
        job: jobContext(currentJob)
      })
      // Re-read even on failure: if the write landed and only its reply was
      // lost, the page must show that rather than the state before it.
      await load()
    } finally {
      setSavingResponse(false)
    }
  }

  const [statusBusy, setStatusBusy] = useState(false)
  const statusMeasureRef = useRef<HTMLSpanElement | null>(null)
  const [statusWidth, setStatusWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    // Width-fit the status <select> to the widest option label. A
    // native <select> can't auto-size to its current value, so we
    // measure a hidden span of the same typography and pin the
    // visible <select> to that width. Re-measures on font load and
    // window resize so the pill never clips when the user picks a
    // longer status.
    const measure = () => {
      const el = statusMeasureRef.current
      if (!el) return
      setStatusWidth(el.getBoundingClientRect().width)
    }
    measure()
    window.addEventListener('resize', measure)
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      document.fonts.ready.then(measure).catch(() => { /* ignore */ })
    }
    return () => window.removeEventListener('resize', measure)
  }, [job.status])
  async function handleStatusChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const next = e.target.value as JobStatus
    if (next === job.status || statusBusy) return
    setStatusBusy(true)
    try {
      const updated = await api.updateJob(job.id, { status: next })
      setCurrentJob(updated)
      onUpdate(updated)
      await load()
    } catch (err) {
      reportFailure({
        source: 'app',
        message: `Status change failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
        fullMessage: errorText(err),
        job: jobContext(currentJob),
      })
    } finally {
      setStatusBusy(false)
    }
  }

  function handleViewDoc(doc: Document) {
    setViewDoc(doc)
    setDocTitle(doc.title)
    setDocContent(doc.content)
  }

  async function handleReview(type: 'cv' | 'cover_letter') {
    // Resolved BEFORE the spinner goes up, not inside the try. A guard
    // inside the try would return past the `finally` and leave `reviewing`
    // set for the mount, so both Review buttons would stay disabled — but
    // it also has to be outside the try for the catch to name the document
    // that failed, which the record needs.
    const target = type === 'cv' ? cv : coverLetter
    if (!target) return
    setReviewing(type)
    try {
      // The button's channel, for the reason `handleTailor` gives: a press may
      // spend the user's budget and its queue row may carry the grant. The
      // mount sweep reaches `autoVerifyDocument` instead.
      const result = await api.verifyDocument(job.id, target.id, type)
      if ('queued' in result) {
        notify('AI is rate-limited — review added to queue. Will retry automatically.', 'info')
        return
      }
      if (result.kind === 'skip') {
        // Clear any stale score so the UI doesn't keep showing "100/100 ✓"
        // for a doc that was just deleted, and surface the skip reason.
        setDocuments((prev) => prev.map((d) => (d.id === target.id
          ? { ...d, verification_score: null, verification_feedback: result.feedback }
          : d)))
        notify(result.feedback, 'info')
        return
      }
      const updated = { ...target, verification_score: result.score, verification_feedback: result.feedback }
      setDocuments((prev) => prev.map((d) => (d.id === target.id ? updated : d)))
      notify(
        result.passed
          ? `${type === 'cv' ? 'CV' : 'Cover letter'} passed (${result.score}/100).`
          : `${type === 'cv' ? 'CV' : 'Cover letter'} scored ${result.score}/100 — see feedback below.`,
        result.passed ? 'success' : 'info'
      )
    } catch (err) {
      reportFailure({
        source: 'ai',
        message: contentReviewFailed(err),
        fullMessage: `${docLabel(target)}\n${errorText(err)}`,
        job: jobContext(currentJob),
      })
    } finally {
      setReviewing(null)
    }
  }

  async function handleSaveDoc() {
    if (!viewDoc) return
    setSavingDoc(true)
    try {
      const updated = await api.updateDocument(viewDoc.id, docTitle, docContent)
      setDocuments((prev) => prev.map((d) => (d.id === updated.id ? updated : d)))
      setViewDoc(updated)
    } finally {
      setSavingDoc(false)
    }
  }

  const SECTION_HEADERS = new Set([
    'professional summary', 'summary', 'profile',
    'core competencies', 'competencies', 'skills', 'qualifications', 'technical skills',
    'professional experience', 'experience', 'work history', 'work experience',
    'education',
    'certifications', 'languages', 'interests', 'skills & interests', 'skills and interests',
    'projects', 'project experience',
    'leadership & activities', 'leadership and activities', 'activities', 'leadership',
    'publications', 'honors & awards', 'honors and awards', 'awards',
    'additional information', 'additional'
  ])

  function findSections(content: string): string[] {
    const lines = content.split('\n')
    const sections: string[] = []
    for (const line of lines) {
      const cleaned = line.toLowerCase().trim().replace(/[*_]/g, '')
      if (SECTION_HEADERS.has(cleaned)) sections.push(cleaned)
    }
    return sections.filter((s) => s !== 'education')
  }

  async function handleRegenSection() {
    if (!viewDoc || !selectedSection || !job) return
    setRegeneratingSection(selectedSection)
    try {
      const result = await api.regenerateSection(viewDoc.id, selectedSection, job.id, regenContext.trim() || undefined)
      if (result && typeof result === 'object' && 'queued' in result) {
        notify('Request rate-limited — added to queue. Will retry automatically.', 'info')
        return
      }
      const updatedContent = result as string
      setDocContent(updatedContent)
      setViewDoc({ ...viewDoc, content: updatedContent })
    } catch (err) {
      reportFailure({
        source: 'ai',
        message: `Section regeneration failed: ${toastErrorSummary(errorText(err))}`,
        fullMessage: viewDoc
          ? `${docLabel(viewDoc)} — ${selectedSection}\n${errorText(err)}`
          : `${selectedSection}\n${errorText(err)}`,
        job: jobContext(currentJob),
      })
    } finally {
      setRegeneratingSection(null)
    }
  }

  async function handleSaveEdits() {
    try {
      const updated = await api.updateJob(job.id, {
        title: editTitle,
        company: editCompany,
        location: editLocation || null,
        description: editDesc,
        notes: editNotes,
        salary_range: editSalaryRange || null,
        requirements: editRequirements || null,
        application_requirements: editApplicationRequirements || null,
        hiring_manager: editHiringManager || null,
        employment_type: editEmploymentType || null,
        work_mode: editWorkMode || null,
        source: editSource || null,
        application_deadline: editApplicationDeadline || null,
        url: editUrl || null
      })
      setCurrentJob(updated)
      onUpdate(updated)
      setEditing(false)
    } catch (err) {
      reportFailure({
        source: 'app',
        message: `Save failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
        fullMessage: errorText(err),
        job: jobContext(currentJob),
      })
    }
  }

  const cv = documents.find((d) => d.type === 'cv')
  const coverLetter = documents.find((d) => d.type === 'cover_letter')

  // Index of the currently-open job in the My Jobs filtered list.
  // -1 means the current job isn't in the list (e.g. status changed
  // mid-view, or the filter now excludes it). In that case both
  // buttons are disabled — we don't try to auto-heal the view.
  const currentIndex = filteredJobIds.indexOf(job.id)
  const prevId = currentIndex > 0 ? filteredJobIds[currentIndex - 1] : null
  const nextId =
    currentIndex >= 0 && currentIndex < filteredJobIds.length - 1
      ? filteredJobIds[currentIndex + 1]
      : null
  const positionLabel =
    currentIndex >= 0
      ? ` (${currentIndex + 1} of ${filteredJobIds.length})`
      : ''

  // Step to a sibling job. If the user is in edit mode, confirm
  // before discarding their unsaved changes — matches the keyboard
  // path below. The existing Back button discards silently because
  // it's a one-click explicit exit; prev/next are an extra hop away
  // from the table, so the surprise of losing edits is higher.
  const handleNavigate = (id: number | null) => {
    if (id == null) return
    if (editing && !confirm('Discard unsaved edits?')) return
    onNavigateSibling(id)
  }

  // Arrow-key navigation. Bound at the document level because the
  // page-level focus is rarely on the buttons themselves. Skip when
  // an editable element has focus so users can use ←/→ inside text
  // inputs (date pickers, the URL/title fields, etc.) as normal.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      const target = e.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        if (target.isContentEditable) return
      }
      // Don't hijack keys when a modifier is held — let the user
      // use ⌘← / ⌘→ (jump to start/end of line in inputs that
      // somehow got past the focus check above) and browser
      // shortcuts untouched.
      if (e.metaKey || e.ctrlKey || e.altKey) return
      e.preventDefault()
      handleNavigate(e.key === 'ArrowLeft' ? prevId : nextId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [prevId, nextId, editing])

  // Read the ATS view once: `ats` may be a lazy getter on the result, and
  // both the guard and the child prop want the same value.
  const ats = structuredResult?.ats
  // The most recent note on the application (the apply step, then each
  // recorded response), shown beside the response date.
  const lastApplicationNote = application?.notes
    ?.split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .pop() ?? null
  // The legacy category chips. Rendered under the ATS panel when there is
  // one, and directly when there is not (the design's fallback rule:
  // "empty ATS set: consumers fall back to the legacy keywords list").
  const legacyChips = structuredResult ? (
    <>
      {(['hard', 'soft', 'cert', 'seniority'] as const).map((cat) => {
        const entries = structuredResult.keywords
          .filter((k) => k.category === cat)
          .sort((a, b) => b.weight - a.weight)
          .slice(0, 5)
        if (entries.length === 0) return null
        return (
          <section key={cat} style={{ marginBottom: 12 }}>
            <h4 style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 6 }}>{CATEGORY_LABELS[cat]}</h4>
            <div className="chip-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {entries.map((e) => (
                <span
                  key={`${e.phrase}-${e.source}`}
                  className="chip"
                  style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 10, background: 'var(--bg-secondary)', fontSize: 11, color: 'var(--text-muted)' }}
                >
                  {e.phrase}
                </span>
              ))}
            </div>
          </section>
        )
      })}
    </>
  ) : null

  return (
    <div className="page">
      <div className="toolbar">
        <button className="btn btn-secondary" onClick={onBack}>← Back</button>
        <span
          title={statusBusy ? 'Saving status…' : `Status: ${STATUS_LABELS[job.status]} — click to change`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: 0,
            borderRadius: 8,
            fontWeight: 500,
            fontSize: 13,
            background: `${STATUS_COLORS[job.status]}22`,
            color: STATUS_COLORS[job.status],
            border: `1px solid ${STATUS_COLORS[job.status]}55`,
            opacity: statusBusy ? 0.6 : 1
          }}
        >
          <select
            value={job.status}
            onChange={handleStatusChange}
            disabled={statusBusy}
            aria-label="Change job status"
            style={{
              appearance: 'none',
              WebkitAppearance: 'none',
              MozAppearance: 'none',
              background: 'transparent',
              color: 'inherit',
              border: 'none',
              font: 'inherit',
              fontWeight: 500,
              fontSize: 13,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              padding: '8px 16px',
              cursor: statusBusy ? 'wait' : 'pointer',
              outline: 'none',
              textAlign: 'center',
              textAlignLast: 'center',
              width: statusWidth != null ? `${statusWidth}px` : undefined
            }}
          >
            {(Object.keys(STATUS_LABELS) as JobStatus[])
              .filter((s) => s !== 'tailoring' && s !== 'withdrawn')
              .map((s) => (
                <option key={s} value={s} style={{ color: 'var(--text)', background: 'var(--bg)' }}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
          </select>
          {/* Hidden measure node: same typography as the <select>, so
              getBoundingClientRect reports the exact pixel width needed
              to fit the currently selected label without padding tricks
              or width:max-content guessing. Absolutely positioned
              off-screen so it never affects layout. */}
          <span
            ref={statusMeasureRef}
            aria-hidden="true"
            style={{
              position: 'absolute',
              visibility: 'hidden',
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
              fontWeight: 500,
              fontSize: 13,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              padding: '8px 16px',
              left: -9999,
              top: -9999
            }}
          >
            {STATUS_LABELS[job.status]}
          </span>
        </span>
        <div className="spacer" />
        <button
          className={companyBlacklisted ? 'btn btn-secondary' : 'btn btn-secondary'}
          onClick={handleToggleBlacklist}
          disabled={blacklistBusy || !job.company}
          title={companyBlacklisted ? 'Remove this company from the blacklist' : 'Stop sourcing jobs from this company'}
          style={companyBlacklisted ? { borderColor: 'var(--danger)', color: 'var(--danger)' } : undefined}
        >
          {companyBlacklisted ? 'Unblacklist company' : 'Blacklist company'}
        </button>
        <button className={editing ? 'btn btn-primary' : 'btn btn-secondary'} onClick={editing ? handleSaveEdits : () => setEditing(true)}>
          {editing ? 'Save' : 'Edit'}
        </button>
        <button
          className="btn btn-danger"
          onClick={async () => {
            if (!confirm('Delete this job and all related data?')) return
            try {
              await api.deleteJob(job.id)
              onDelete(job.id)
            } catch (err) {
              alert(`Delete failed: ${err instanceof Error ? err.message : 'Unknown error'}`)
            }
          }}
        >
          Delete
        </button>
        {currentJob.url && (
          <button className="btn btn-secondary" onClick={() => api.openExternal(job.url!)}>
            Open posting
          </button>
        )}
        <button
          className="btn btn-secondary"
          onClick={() => handleNavigate(prevId)}
          disabled={prevId == null}
          title={prevId != null ? `Previous job${positionLabel}` : 'No previous job in filter'}
          aria-label="Previous job"
        >
          ‹
        </button>
        <button
          className="btn btn-secondary"
          onClick={() => handleNavigate(nextId)}
          disabled={nextId == null}
          title={nextId != null ? `Next job${positionLabel}` : 'No next job in filter'}
          aria-label="Next job"
        >
          ›
        </button>
      </div>

      <div className="page-header" style={{ marginBottom: 8 }}>
        {editing ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
            <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="Job title" style={{ fontSize: 24, fontWeight: 700 }} />
            <div style={{ display: 'flex', gap: 8 }}>
              <input value={editCompany} onChange={(e) => setEditCompany(e.target.value)} placeholder="Company" style={{ flex: 1, fontSize: 16 }} />
              <div style={{ flex: 1 }}>
                <LocationAutocomplete
                  value={editLocation}
                  onChange={setEditLocation}
                  placeholder="Location"
                />
              </div>
            </div>
            <input value={editUrl} onChange={(e) => setEditUrl(e.target.value)} placeholder="Posting link (https://...)" style={{ fontSize: 14 }} />
          </div>
        ) : (
          <>
            <h1>{currentJob.title}</h1>
            <p>
              {currentJob.company}{currentJob.location ? ` · ${currentJob.location}` : ''}
              {(job.date_posted || job.last_updated) && (
                <>
                  {job.date_posted && (
                    <span style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
                      Posted {new Date(job.date_posted).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                  )}
                  {job.last_updated && (
                    <span style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
                      Last updated {new Date(job.last_updated).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                  )}
                </>
              )}
            </p>
          </>
        )}
      </div>

      <div className="job-detail-grid">
        <div>
          <div style={{ marginTop: 16, marginBottom: 24 }}>
            <div className="card" style={{ padding: '8px 12px', minHeight: 56 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 }}>
                <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)' }}>Fit</div>
                <button
                  type="button"
                  title="Recompute Fit"
                  aria-label="Recompute Fit"
                  onClick={async () => {
                    // Enqueue rather than run inline. Multiple clicks
                    // (same job or different jobs) are serialized FIFO
                    // with a hard cap of 10 queued — the 11th is
                    // dropped with a notify. The "Calculating Fit…"
                    // sidebar indicator ticks up on enqueue and down
                    // on each call's resolution.
                    const accepted = enqueueFitRecompute(job.id, (result) => {
                      if (result.ok) {
                        setCurrentJob(result.job)
                        onUpdate(result.job)
                        if (result.job.fit_last_error) {
                          // Backend kept the prior score/rationale/breakdown
                          // and only set fit_last_error. The toast surfaces
                          // the reason; the card continues to show the
                          // previously generated explanation.
                          reportFailure({
                            source: 'ai',
                            message: `Recompute failed: ${toastErrorSummary(result.job.fit_last_error)}`,
                            fullMessage: result.job.fit_last_error,
                            job: jobContext(result.job),
                            ttl: 12000,
                          })
                        }
                      } else {
                        reportFailure({
                          source: 'ai',
                          message: `Recompute failed: ${toastErrorSummary(result.error)}`,
                          fullMessage: result.error,
                          job: jobContext(currentJob),
                          ttl: 12000,
                        })
                      }
                    })
                    if (!accepted) {
                      notify('Fit recompute queue is full (10 pending). Try again in a moment.', 'warning')
                    }
                  }}
                  disabled={fitInQueue}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    cursor: fitInQueue ? 'wait' : 'pointer',
                    color: 'var(--text-muted)',
                    fontSize: 12,
                    padding: 0,
                    lineHeight: 1
                  }}
                >
                  {fitInQueue ? '…' : '↻'}
                </button>
              </div>
              <div style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
                {(() => {
                  const score = currentJob.score
                  if (score == null) {
                    return <span>—</span>
                  }
                  return (
                    <>
                      <span
                        className="fit-dot"
                        style={{
                          background:
                            score >= 0.9 ? '#3b82f6' :
                            score >= 0.75 ? 'var(--success)' :
                            score >= 0.6 ? 'var(--warning)' :
                            'var(--danger)',
                        }}
                      />
                      <span>{Math.round(score * 100)}%</span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                        ({score >= 0.9 ? 'Excellent' : score >= 0.6 ? 'High' : score >= 0.3 ? 'Medium' : 'Low'})
                      </span>
                    </>
                  )
                })()}
              </div>
              {currentJob.fit_last_error && job.score == null && (
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                  Fit score unavailable.
                </div>
              )}
              {currentJob.fit_rationale && (
                <div className="fit-card-body" style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.4 }}>
                  {currentJob.fit_rationale}
                </div>
              )}
              {currentJob.fit_breakdown && (currentJob.fit_breakdown.matched_skills.length > 0 || currentJob.fit_breakdown.missing_skills.length > 0 || currentJob.fit_breakdown.experience_years_match != null) && (
                <div className="fit-card-body" style={{ fontSize: 10, marginTop: 6, lineHeight: 1.4, color: 'var(--text-muted)' }}>
                  {currentJob.fit_breakdown.matched_skills.length > 0 && (
                    <div>
                      <span style={{ color: 'var(--success)' }}>✓</span> {currentJob.fit_breakdown.matched_skills.slice(0, 5).join(', ')}
                    </div>
                  )}
                  {currentJob.fit_breakdown.missing_skills.length > 0 && (
                    <div>
                      <span style={{ color: 'var(--danger)' }}>✗</span> {currentJob.fit_breakdown.missing_skills.slice(0, 5).join(', ')}
                    </div>
                  )}
                  {currentJob.fit_breakdown.experience_years_match === false && (
                    <div style={{ color: 'var(--warning)' }}>Years experience below posting's stated requirement</div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="section-title" style={{ marginTop: 8 }}>Description</div>
          {editing ? (
            <>
              <textarea rows={12} value={editDesc} onChange={(e) => setEditDesc(e.target.value)} style={{ width: '100%' }} />
              <textarea rows={3} value={editNotes} onChange={(e) => setEditNotes(e.target.value)} placeholder="Notes..." style={{ width: '100%', marginTop: 8 }} />
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <input value={editSalaryRange} onChange={(e) => setEditSalaryRange(e.target.value)} placeholder="Salary" style={{ flex: 1 }} />
                <select value={editEmploymentType} onChange={(e) => setEditEmploymentType(e.target.value)} style={{ flex: 1, appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none', backgroundImage: `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'><path d='M2 4 L6 8 L10 4' fill='none' stroke='%238b93a7' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/></svg>")`, backgroundRepeat: 'no-repeat', backgroundPosition: 'right 12px center', backgroundSize: '10px 10px', paddingRight: 32 }}>
                  <option value="">—</option>
                  {EMPLOYMENT_TYPES.map((t) => (
                    <option key={t} value={t}>{EMPLOYMENT_TYPE_LABELS[t]}</option>
                  ))}
                </select>
                <select value={editWorkMode} onChange={(e) => setEditWorkMode(e.target.value)} style={{ flex: 1, appearance: 'none', WebkitAppearance: 'none', MozAppearance: 'none', backgroundImage: `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'><path d='M2 4 L6 8 L10 4' fill='none' stroke='%238b93a7' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/></svg>")`, backgroundRepeat: 'no-repeat', backgroundPosition: 'right 12px center', backgroundSize: '10px 10px', paddingRight: 32 }}>
                  <option value="">—</option>
                  {WORK_MODES.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <input value={editHiringManager} onChange={(e) => setEditHiringManager(e.target.value)} placeholder="Hiring manager" style={{ flex: 1 }} />
                <input value={editSource} onChange={(e) => setEditSource(e.target.value)} placeholder="Source (e.g. LinkedIn, Indeed)" style={{ flex: 1 }} />
                <input value={editApplicationRequirements} onChange={(e) => setEditApplicationRequirements(e.target.value)} placeholder="Resume only / Resume + cover letter / etc." style={{ flex: 2 }} />
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
                <label style={{ fontSize: 12, color: 'var(--text-muted)', minWidth: 140 }}>Application deadline</label>
                <input
                  type="date"
                  value={editApplicationDeadline}
                  onChange={(e) => setEditApplicationDeadline(e.target.value)}
                  style={{ flex: 1 }}
                />
                {editApplicationDeadline && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setEditApplicationDeadline('')}
                  >
                    Clear
                  </button>
                )}
              </div>
              <textarea rows={4} value={editRequirements} onChange={(e) => setEditRequirements(e.target.value)} placeholder="Requirements (skills, experience, education needed)..." style={{ width: '100%', marginTop: 8 }} />
              <div className="actions-row">
                <button className="btn btn-primary btn-sm" onClick={handleSaveEdits}>Save</button>
                <button className="btn btn-secondary btn-sm" onClick={() => setEditing(false)}>Cancel</button>
              </div>
            </>
          ) : (
            <DescriptionCard
              text={currentJob.description || 'No description.'}
              notes={currentJob.notes}
              expanded={descriptionExpanded}
              onToggle={() => setDescriptionExpanded((v) => !v)}
              onLineHeightMeasured={handleLineHeightMeasured}
            />
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
            <div className="card" style={{ flex: '1 0 100px', padding: '8px 12px', height: 56, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start' }}>
              <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 2 }}>Salary</div>
              <div style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{currentJob.salary_range || '—'}</div>
            </div>
            <div className="card" style={{ flex: '1 0 100px', padding: '8px 12px', height: 56, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', marginTop: 0 }}>
              <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 2 }}>Type</div>
              <div style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={currentJob.employment_type ?? undefined}>{formatEmploymentType(currentJob.employment_type)}</div>
            </div>
            <div className="card" style={{ flex: '1 0 100px', padding: '8px 12px', height: 56, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', marginTop: 0 }}>
              <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 2 }}>Work mode</div>
              <div style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={currentJob.work_mode ?? undefined}>{currentJob.work_mode || '—'}</div>
            </div>
            <div className="card" style={{ flex: '1 0 140px', padding: '8px 12px', height: 56, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', marginTop: 0 }}>
              <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 2 }}>Hiring manager</div>
              <div style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{currentJob.hiring_manager || '—'}</div>
            </div>
            <div className="card" style={{ flex: '1 0 120px', padding: '8px 12px', height: 56, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', marginTop: 0 }}>
              <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 2 }}>Source</div>
              <div style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={currentJob.source ?? undefined}>{currentJob.source || '—'}</div>
            </div>
            <div className="card" style={{ flex: '1 0 140px', padding: '8px 12px', height: 56, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', marginTop: 0 }}>
              <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 2 }}>Application deadline</div>
              <div style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{formatJobDate(currentJob.application_deadline)}</div>
            </div>
          </div>

          <div className="section-title">Requirements</div>
          <div className="card" style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.6 }}>
            {currentJob.requirements || 'No requirements specified.'}
          </div>

          <div className="section-title">Application requirements</div>
          <div className="card" style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.6 }}>
            {currentJob.application_requirements || 'Not specified.'}
          </div>

          {structuredResult && (
            <>
              <div className="section-title">Keywords</div>
              <div className="card">
                {ats && ats.keywords.length > 0 ? (
                  <>
                    <AtsKeywordPanel keywords={ats.keywords} />
                    {structuredResult.keywords.length > 0 && (
                      <details style={{ marginTop: 8 }}>
                        <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-muted)' }}>
                          All extracted phrases (including soft skills &amp; seniority)
                        </summary>
                        <div style={{ marginTop: 8 }}>{legacyChips}</div>
                      </details>
                    )}
                  </>
                ) : (
                  legacyChips
                )}
              </div>
              <div className="section-title">Keyword gaps</div>
              <div className="card">
                <KeywordGapsPanel
                  result={structuredResult}
                  documentText={cv?.content ?? coverLetter?.content ?? docContent}
                />
                <KeywordUnknownList unknownPhrases={structuredResult?.unknownPhrases ?? []} />
              </div>
            </>
          )}
        </div>

        <div>
          <div className="section-title">Application workflow</div>

          <div className="card">
            <h4 style={{ marginBottom: 8 }}>1. Tailor documents</h4>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
              Generate a job-specific CV and cover letter using AI.
            </p>
            <div className="actions-row">
              <button
                className="btn btn-primary btn-sm"
                onClick={() => handleTailor('cv')}
                disabled={!!tailoring}
              >
                {tailoring === 'cv' ? 'Generating...' : cv ? 'Regenerate CV' : 'Tailor CV'}
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => handleTailor('cover_letter')}
                disabled={!!tailoring}
              >
                {tailoring === 'cover_letter' ? 'Generating...' : coverLetter ? 'Regenerate letter' : 'Tailor cover letter'}
              </button>
            </div>
            {(cv || coverLetter) && (
              <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {cv && (
                  <button className="btn btn-secondary btn-sm" onClick={() => handleViewDoc(cv)}>
                    View CV
                  </button>
                )}
                {coverLetter && (
                  <button className="btn btn-secondary btn-sm" onClick={() => handleViewDoc(coverLetter)}>
                    View Cover Letter
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="card">
            <h4 style={{ marginBottom: 8 }}>2. AI content verification</h4>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
              Documents are automatically reviewed against the job description for quality and relevance.
            </p>
            {cv && (
              <div style={{ marginBottom: 8, padding: 8, background: 'var(--bg)', borderRadius: 6, fontSize: 13 }}>
                <strong>CV</strong>
                {cv.verification_score != null ? (
                  <div style={{ marginTop: 4 }}>
                    <span style={{ color: cv.verification_score >= PASSING_REVIEW_SCORE ? 'var(--success)' : 'var(--warning)', fontWeight: 600 }}>
                      {cv.verification_score}/100 {cv.verification_score >= PASSING_REVIEW_SCORE ? '✓' : '⚠'}
                    </span>
                    {cv.verification_feedback && (() => {
                      const { cleanFeedback } = extractRulesFromFeedback(cv.verification_feedback)
                      if (!cleanFeedback) return null
                      return (
                        <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, whiteSpace: 'pre-wrap' }}>
                          {cleanFeedback}
                        </p>
                      )
                    })()}
                    <RuleCheckList
                      rules={extractRulesFromFeedback(cv.verification_feedback ?? '').rules}
                    />
                  </div>
                ) : (
                  <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Pending review…</span>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleReview('cv')}
                      disabled={reviewing !== null}
                    >
                      {reviewing === 'cv' ? 'Reviewing…' : 'Review'}
                    </button>
                  </div>
                )}
              </div>
            )}
            {coverLetter && (
              <div style={{ marginBottom: 8, padding: 8, background: 'var(--bg)', borderRadius: 6, fontSize: 13 }}>
                <strong>Cover letter</strong>
                {coverLetter.verification_score != null ? (
                  <div style={{ marginTop: 4 }}>
                    <span style={{ color: coverLetter.verification_score >= PASSING_REVIEW_SCORE ? 'var(--success)' : 'var(--warning)', fontWeight: 600 }}>
                      {coverLetter.verification_score}/100 {coverLetter.verification_score >= PASSING_REVIEW_SCORE ? '✓' : '⚠'}
                    </span>
                    {coverLetter.verification_feedback && (() => {
                      const { cleanFeedback } = extractRulesFromFeedback(coverLetter.verification_feedback)
                      if (!cleanFeedback) return null
                      return (
                        <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, whiteSpace: 'pre-wrap' }}>
                          {cleanFeedback}
                        </p>
                      )
                    })()}
                    <RuleCheckList
                      rules={extractRulesFromFeedback(coverLetter.verification_feedback ?? '').rules}
                    />
                  </div>
                ) : (
                  <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Pending review…</span>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleReview('cover_letter')}
                      disabled={reviewing !== null}
                    >
                      {reviewing === 'cover_letter' ? 'Reviewing…' : 'Review'}
                    </button>
                  </div>
                )}
              </div>
            )}
            {(!cv && !coverLetter) && (
              <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Generate a CV and cover letter above first.
              </p>
            )}
            {(cv?.verification_score ?? 0) >= PASSING_REVIEW_SCORE && (coverLetter?.verification_score ?? 0) >= PASSING_REVIEW_SCORE && (
              <p style={{ fontSize: 13, color: 'var(--success)', marginTop: 8 }}>✓ Verified and ready to apply</p>
            )}
          </div>

          <div className="card">
            <h4 style={{ marginBottom: 8 }}>3. Submit application</h4>
            {application?.applied_at ? (
              <p style={{ fontSize: 13 }}>
                Applied on {new Date(application.applied_at).toLocaleDateString()} via {application.method}
              </p>
            ) : (
              <>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
                  Record when you've submitted your application.
                </p>
                <button className="btn btn-primary btn-sm" onClick={() => setShowApply(true)}>
                  Mark as applied
                </button>
              </>
            )}
            {/* response_at is the funnel's raw material; showing it here is
                the only place a person can see that the answer was recorded.
                The last note line rides along so a recorded note is not
                write-only. */}
            {currentJob.response_at != null && (
              <p style={{ fontSize: 13, marginTop: 6 }}>
                Response received {new Date(currentJob.response_at).toLocaleDateString()}
                {lastApplicationNote && (
                  <span style={{ color: 'var(--text-muted)' }}> · {lastApplicationNote}</span>
                )}
              </p>
            )}
            {/* Reachable while waiting on the employer (applied / follow-up)
                so a screen can be followed by an interview. Once the pipeline
                is past that, the response is already known. */}
            {(currentJob.status === 'applied' || currentJob.status === 'follow_up') && (
              <button
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 8 }}
                onClick={openResponseModal}
              >
                Record response
              </button>
            )}
          </div>

          <div className="card">
            <h4 style={{ marginBottom: 8 }}>4. Next steps</h4>
            <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              After applying, follow-ups are auto-scheduled. Schedule interviews from the Interviews page.
            </p>
          </div>
        </div>
      </div>

      <Modal
        open={showApply}
        title="Record application"
        onClose={() => setShowApply(false)}
        actions={
          <>
            <button className="btn btn-secondary" onClick={() => setShowApply(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={handleApply}>Confirm</button>
          </>
        }
      >
        <div className="form-group">
          <label>Application method</label>
          <select value={applyMethod} onChange={(e) => setApplyMethod(e.target.value)}>
            <option>Email</option>
            <option>Company portal</option>
            <option>LinkedIn</option>
            <option>Recruiter</option>
            <option>Other</option>
          </select>
        </div>
        <div className="form-group">
          <label>Contact email</label>
          <input value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
        </div>
        <div className="form-group">
          <label>Contact name</label>
          <input value={contactName} onChange={(e) => setContactName(e.target.value)} />
        </div>
      </Modal>

      <Modal
        open={showResponse}
        title="Record response"
        onClose={() => setShowResponse(false)}
        actions={
          <>
            <button className="btn btn-secondary" onClick={() => setShowResponse(false)}>Cancel</button>
            <button
              className="btn btn-primary"
              onClick={handleRecordResponse}
              disabled={savingResponse || responseKind === ''}
            >
              {savingResponse ? 'Saving…' : 'Save response'}
            </button>
          </>
        }
      >
        <div className="form-group">
          <label>Paste the email</label>
          <textarea
            aria-label="Paste the email"
            rows={4}
            value={pastedEmail}
            onChange={(e) => handleEmailChange(e.target.value)}
            placeholder="Paste a recruiter email to fill the response and note (optional)"
          />
        </div>
        <div className="form-group">
          <label>Response</label>
          <select
            aria-label="Response kind"
            value={responseKind}
            onChange={(e) => setResponseKind(e.target.value as ResponseKindChoice)}
          >
            <option value="" disabled>Choose a response…</option>
            {RESPONSE_KINDS.map((kind) => (
              <option key={kind} value={kind}>{RESPONSE_KIND_LABELS[kind]}</option>
            ))}
          </select>
        </div>
        <div className="form-group">
          <label>Response date</label>
          <input
            type="date"
            aria-label="Response date"
            value={responseDate}
            // An answer cannot arrive in the future.
            max={localDateValue(new Date())}
            onChange={(e) => setResponseDate(e.target.value)}
          />
        </div>
        {responseKind === 'interview' && (
          <div className="form-group">
            <label>Interview time</label>
            <input
              type="datetime-local"
              aria-label="Interview time"
              value={interviewAt}
              onChange={(e) => setInterviewAt(e.target.value)}
            />
          </div>
        )}
        <div className="form-group">
          <label>Note</label>
          <textarea
            aria-label="Response note"
            rows={3}
            value={responseNote}
            onChange={(e) => setResponseNote(e.target.value)}
            placeholder="What did they say? (optional)"
          />
        </div>
      </Modal>

      <Modal
        open={!!viewDoc}
        title={viewDoc?.type === 'cv' ? 'CV' : 'Cover Letter'}
        onClose={() => setViewDoc(null)}
        actions={
          viewDoc && (
            <>
              <button className="btn btn-secondary" onClick={() => setViewDoc(null)}>Close</button>
              <button className="btn btn-danger" onClick={async () => {
                if (!viewDoc || !confirm('Delete this document?')) return
                const docId = viewDoc.id
                try {
                  await api.deleteDocument(docId)
                  // Re-fetch from DB to ensure UI reflects actual state
                  const fresh = (await api.listDocuments(job.id)).filter((d) => d.job_id === job.id)
                  setDocuments(fresh)
                  setViewDoc(null)
                } catch (err) {
                  reportFailure({
                    source: 'app',
                    message: `Failed to delete document: ${err instanceof Error ? err.message : 'Unknown error'}`,
                    fullMessage: errorText(err),
                    job: jobContext(currentJob),
                  })
                }
              }}>Delete</button>
              <button className="btn btn-secondary" onClick={async () => {
                if (!viewDoc) return
                setExportingDoc(true)
                try {
                  const typeLabel = viewDoc?.type === 'cv' ? 'CV' : 'Cover Letter'
                  const path = await api.exportDocumentPdf(docTitle, docContent, typeLabel, viewDoc.id, job.company, job.title)
                  if (path) alert(`PDF saved to: ${path}`)
                } finally {
                  setExportingDoc(false)
                }
              }} disabled={exportingDoc}>
                {exportingDoc ? 'Exporting...' : 'Download PDF'}
              </button>
              <button className="btn btn-primary" onClick={handleSaveDoc} disabled={savingDoc}>
                {savingDoc ? 'Saving...' : 'Save changes'}
              </button>
            </>
          )
        }
      >
        <div className="form-group">
          <label>Title</label>
          <input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} />
        </div>
        {viewDoc && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>
            Generated {new Date(viewDoc.created_at).toLocaleString()}
            {viewDoc.model_used && ` by ${viewDoc.model_used}`}
          </div>
        )}
        {viewDoc?.type === 'cv' && (
          <div style={{ marginBottom: 12, padding: 12, background: 'var(--bg-secondary)', borderRadius: 8 }}>
            <label style={{ fontWeight: 600, fontSize: 13, display: 'block', marginBottom: 6 }}>Regenerate section</label>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <select
                value={selectedSection}
                onChange={(e) => setSelectedSection(e.target.value)}
                style={{ flex: 1 }}
              >
                <option value="">Select section…</option>
                {findSections(docContent).map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <button
                className="btn btn-primary btn-sm"
                onClick={handleRegenSection}
                disabled={!selectedSection || !!regeneratingSection}
              >
                {regeneratingSection ? 'Regenerating…' : 'Regenerate'}
              </button>
            </div>
            <textarea
              rows={2}
              value={regenContext}
              onChange={(e) => setRegenContext(e.target.value)}
              placeholder="Add context/instructions for regeneration (optional)…"
              style={{ width: '100%', fontSize: 12, resize: 'vertical' }}
            />
          </div>
        )}
        <div className="form-group">
          <label>Content</label>
          <textarea
            rows={20}
            value={docContent}
            onChange={(e) => setDocContent(e.target.value)}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 13, lineHeight: 1.6 }}
          />
        </div>
      </Modal>
    </div>
  )
}

interface DescriptionCardProps {
  text: string
  notes?: string | null
  expanded: boolean
  onToggle: () => void
  onLineHeightMeasured: (px: number) => void
}

// Description card with a "Read more..." toggle. The collapse threshold is
// 10 *displayed* lines, not source lines — long paragraphs wrap, so the
// number of source `\n`s can be far smaller than the visual line count
// (and vice versa for short line-broken text). We measure the rendered
// height of the full text against the line-height of the surrounding card
// to decide whether to show the button.
function DescriptionCard({ text, notes, expanded, onToggle, onLineHeightMeasured }: DescriptionCardProps) {
  const COLLAPSE_LINES = 10
  const measureRef = useRef<HTMLDivElement | null>(null)
  const visibleRef = useRef<HTMLDivElement | null>(null)
  const [isOverflowing, setIsOverflowing] = useState(false)

  useEffect(() => {
    // Measure line-height from the always-rendered, never-clipped sentinel.
    // The sentinel shares the card's text styles (whiteSpace: pre-wrap,
    // fontSize 13, lineHeight 1.6) so its computed line-height matches
    // the visible body exactly. We read it after layout and only update
    // when the value actually changes (rounding to a whole pixel avoids
    // re-render loops on sub-pixel jitter from antialiasing).
    const measure = () => {
      const el = measureRef.current
      if (!el) return
      const lh = parseFloat(getComputedStyle(el).lineHeight)
      if (Number.isFinite(lh) && lh > 0) onLineHeightMeasured(Math.round(lh))
    }
    measure()
  }, [onLineHeightMeasured])

  useEffect(() => {
    // Compare the un-clipped height (visibleRef, only present when
    // expanded) against COLLAPSE_LINES * measured line-height. If it
    // exceeds the budget, the card is overflowing and needs the toggle.
    const el = visibleRef.current
    if (!el) return
    const check = () => {
      const h = el.scrollHeight
      const lh = parseFloat(getComputedStyle(el).lineHeight)
      if (!Number.isFinite(lh) || lh <= 0) return
      setIsOverflowing(h > lh * COLLAPSE_LINES + 0.5)
    }
    check()
    // Re-check on resize — the card width changes with window resize, so
    // a paragraph that fits in 10 lines at 1200px might wrap to 12 at 800px.
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text, expanded])

  // When collapsed, clamp the visible body to exactly COLLAPSE_LINES of
  // line-height (with a soft fade-out gradient so the truncation is
  // visually obvious). When expanded, show everything. The line-height
  // value is read from a CSS custom property that the parent sets from
  // the measured sentinel — var(--desc-line-height) with a sensible
  // fallback of 20.8px (1.6 × 13px) for the first paint before the
  // measurement lands.
  return (
    <div>
      {/* Hidden sentinel: shares the card's text styles so we can read
          the computed line-height reliably. The sentinel uses absolute
          positioning + 1×1 size + visibility:hidden (not display:none,
          which some engines return a blank computed line-height for). */}
      <div
        ref={measureRef}
        aria-hidden
        style={{
          position: 'absolute',
          visibility: 'hidden',
          pointerEvents: 'none',
          whiteSpace: 'pre-wrap',
          fontSize: 13,
          lineHeight: 1.6,
          width: 1,
          height: 1,
          overflow: 'hidden'
        }}
      >
        Ag
      </div>
      <div
        className="card"
        style={{
          position: 'relative',
          whiteSpace: 'pre-wrap',
          fontSize: 13,
          lineHeight: 1.6
        }}
      >
        <div
          ref={visibleRef}
          style={
            !expanded && isOverflowing
              ? {
                  maxHeight: `calc(var(--desc-line-height, 20.8px) * ${COLLAPSE_LINES})`,
                  overflow: 'hidden'
                }
              : undefined
          }
        >
          {text}
        </div>
        {!expanded && isOverflowing && (
          // Soft fade at the bottom edge of the clipped text so the
          // truncation reads as "there's more" instead of "weird cut".
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              height: 'var(--desc-line-height, 20.8px)',
              background: 'linear-gradient(to bottom, transparent, var(--card-bg, var(--bg)))',
              pointerEvents: 'none'
            }}
          />
        )}
        {notes && (
          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)', color: 'var(--text-muted)' }}>
            <strong>Notes:</strong> {notes}
          </div>
        )}
      </div>
      {isOverflowing && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
          <button
            type="button"
            onClick={onToggle}
            style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', fontSize: 12, color: 'var(--accent)' }}
          >
            {expanded ? 'Show less' : 'Read more...'}
          </button>
        </div>
      )}
    </div>
  )
}
