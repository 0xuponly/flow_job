/**
 * THE APPLICATION FUNNEL, DERIVED FROM WHAT WAS ACTUALLY TRACKED.
 *
 * Three questions about a job search are the same question at different
 * grains: which match grades get answers, which sources do, and which pay
 * bands do. Each one is a bucket of applications with a response count and
 * an interview count, so this module builds all three with one pass and one
 * bucketing function. Nothing here is stored: the counts are derived from
 * the jobs, applications and interviews already in the database, so they
 * cannot drift from the rows they describe.
 *
 * What counts, and why:
 *
 *   * APPLIED means the user actually sent something. A job qualifies if it
 *     has a submission time, an application row with an applied time, a
 *     status that only exists after applying (applied / follow_up /
 *     interviewing / offer), or a rejection with a response time (a company
 *     can reject a job the app never saw an apply event for). A job still
 *     being reviewed is not in the funnel - counting it would make every
 *     rate a fraction of the whole job board instead of a fraction of the
 *     applications.
 *   * RESPONDED includes every rejection. A rejection is an answer even
 *     though it is the bad one; leaving it out would make the response rate
 *     a measure of how many companies were slow rather than how many
 *     replied. An interview counts as a response too: it is impossible to
 *     interview without having heard back.
 *   * INTERVIEWED is counted ONCE PER JOB. Several rounds (phone, onsite,
 *     technical) are one job that got interviews, not three. The interview
 *     rows are evidence of the fact, not the fact itself.
 *   * OFFERS counts jobs that reached the offer status. It is a raw count,
 *     not a rate: an offer rate on a handful of applications is exactly the
 *     kind of number MIN_SAMPLE exists to suppress.
 *
 * Rates are fractions, not percentages, and are NOT rounded - the renderer
 * owns formatting. Below MIN_SAMPLE applied rows a bucket is still returned
 * (the counts are real and useful) but its rates are null, because a
 * percentage over three applications reads as a finding when it is noise.
 *
 * The arrays are sorted by applied desc then key asc so two calls over the
 * same data always render in the same order; a bucket with no applied rows
 * is omitted entirely rather than shown as a zero row.
 *
 * This module is pure: no React, no I/O, no Electron. It can be rendered,
 * tested and reasoned about from plain data.
 *
 * Its second export, prefillFromEmail, is unrelated to the funnel: it reads a
 * pasted recruiter email into the record-response form's kind and note.
 */
import { parseSalaryForSort } from './salary'
import type { Application, Interview, Job } from './types'

/** Below this many applications, a bucket is shown but no rate is claimed. */
export const MIN_SAMPLE = 10

export interface Sample {
  key: string
  applied: number
  responded: number
  interviewed: number
  offers: number
  /** interviewed / applied, or null below MIN_SAMPLE. */
  interviewRate: number | null
  /** responded / applied, or null below MIN_SAMPLE. */
  responseRate: number | null
}

export interface OutcomeStats {
  byGrade: Sample[]
  bySource: Sample[]
  bySalaryBand: Sample[]
}

/** What a pasted email says, in the form's own vocabulary. */
export interface EmailPrefill {
  kind: 'rejected' | 'interview' | 'offer' | null
  note: string
}

/** The note keeps the opening of the email; the rest is not the form's job.
 * This is a maximum INCLUDING the ellipsis: a truncated note is
 * PREFILL_NOTE_MAX - 1 content chars plus '…', never longer than the cap. */
const PREFILL_NOTE_MAX = 200

// ORDER IS THE HEURISTIC. A polite rejection often contains the word
// "offer" ("unfortunately, we cannot offer you...") or "interview"
// ("thank you for interviewing..."), so the rejection patterns are tried
// first and win. Offer is next because an offer email can mention the
// interview that preceded it. The patterns themselves are deliberately
// small and deterministic: an LLM classifier is a later plan, and this one
// is free, offline and testable.
//
// The negative-context guard is part of the rejection rule, not the offer
// one, because rejection has to win: "unable to offer" / "cannot offer" /
// "regret that we cannot offer" are all noes that happen to contain the
// offer word. Reading one as an offer seeds the form with the most
// consequential kind, which is the worst direction to be wrong in.
const REJECTION_RE =
  /unfortunately|not (moving|proceed)|other candidates|regret to inform|(unable|cannot|can't|not able|regret|decided not)( to)? (offer|extend)/i
// Kept deliberately broad: the rejection guard above removes the sentences
// where "offer" means "no", so anything left saying offer/extend is one.
const OFFER_RE = /(offer|extend)/i
const INTERVIEW_RE = /interview|schedule|availability|call with/i

/**
 * Read a pasted recruiter email into the record-response form.
 *
 * Whitespace is collapsed to one line before matching AND before slicing
 * the note: a real email is wrapped and quoted, and a note that keeps the
 * newlines would render as a multi-line blob in a one-line summary. The
 * kind is matched on that same one-line text so a phrase split across a
 * line break ("not\nmoving forward") still matches.
 *
 * No kind is guessed when nothing matches - the select keeps whatever the
 * user had - but the note is still filled, because the email text is the
 * context the user would otherwise have to retype.
 */
export function prefillFromEmail(text: string): EmailPrefill {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  const note =
    oneLine.length > PREFILL_NOTE_MAX
      ? `${oneLine.slice(0, PREFILL_NOTE_MAX - 1)}…`
      : oneLine
  const kind = REJECTION_RE.test(oneLine)
    ? 'rejected'
    : OFFER_RE.test(oneLine)
      ? 'offer'
      : INTERVIEW_RE.test(oneLine)
        ? 'interview'
        : null
  return { kind, note }
}

/** One applied job, already classified, before it is put in buckets. */
interface Row {
  key: string
  job: Job
  interviewed: boolean
  responded: boolean
}

function isApplied(job: Job, app: Application | undefined): boolean {
  return (
    job.submitted_at != null ||
    app?.applied_at != null ||
    ['applied', 'follow_up', 'interviewing', 'offer'].includes(job.status) ||
    (job.status === 'rejected' && job.response_at != null)
  )
}

function hasInterview(job: Job, app: Application | undefined, interviews: Interview[]): boolean {
  return (
    ['interviewing', 'offer'].includes(job.status) ||
    (app != null && interviews.some((i) => i.application_id === app.id))
  )
}

function isResponded(job: Job, interviewed: boolean): boolean {
  return (
    job.response_at != null ||
    interviewed ||
    ['interviewing', 'offer'].includes(job.status) ||
    job.status === 'rejected'
  )
}

/**
 * Coarse band for a stored salary string. `parseSalaryForSort` returns the
 * first number it finds, which is the low end because normalizeSalary emits
 * ranges ascending - so the band describes the floor of the range, matching
 * how the user would read "at least this much".
 */
function salaryBand(salary: string | null | undefined): string {
  const n = parseSalaryForSort(salary)
  if (n == null) return 'unknown'
  if (n < 100_000) return '<100k'
  if (n < 150_000) return '100-150k'
  if (n < 200_000) return '150-200k'
  return '200k+'
}

/** Plain code-unit order. Deliberately not localeCompare: the order must not
 * depend on the machine's locale. */
function compareKeys(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

function bucket(rows: Row[]): Sample[] {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const group = groups.get(row.key)
    if (group) group.push(row)
    else groups.set(row.key, [row])
  }

  const samples: Sample[] = []
  for (const [key, group] of groups) {
    const applied = group.length
    let responded = 0
    let interviewed = 0
    let offers = 0
    for (const row of group) {
      if (row.responded) responded++
      if (row.interviewed) interviewed++
      if (row.job.status === 'offer') offers++
    }
    samples.push({
      key,
      applied,
      responded,
      interviewed,
      offers,
      interviewRate: applied >= MIN_SAMPLE ? interviewed / applied : null,
      responseRate: applied >= MIN_SAMPLE ? responded / applied : null
    })
  }

  // Bounded sample sizes make `applied` a coarse sort, so the key breaks
  // ties; without it the order would depend on insertion order.
  return samples.sort((a, b) => b.applied - a.applied || compareKeys(a.key, b.key))
}

export function computeOutcomeStats(
  jobs: Job[],
  applications: Application[],
  interviews: Interview[]
): OutcomeStats {
  // One application per job is the invariant, but a duplicated row must not
  // count the same job twice. The first row wins, so interviews hanging off
  // a later duplicate are ignored too - they are evidence about a row this
  // funnel does not believe exists.
  const appByJob = new Map<number, Application>()
  for (const app of applications) {
    if (!appByJob.has(app.job_id)) appByJob.set(app.job_id, app)
  }

  const gradeRows: Row[] = []
  const sourceRows: Row[] = []
  const salaryRows: Row[] = []

  for (const job of jobs) {
    const app = appByJob.get(job.id)
    const interviewed = hasInterview(job, app, interviews)
    const withdrew = job.status === 'withdrawn'
    const hasAnswer = job.response_at != null || interviewed
    // A withdrawn application is no longer a live attempt, so it would only
    // depress every rate in the denominator - it can never respond. The
    // exception is a withdrawal that already left evidence: a response or an
    // interview happened, so the outcome is real and the row belongs (and the
    // evidence is itself proof it was applied, even if no apply event was
    // recorded).
    if (withdrew && !hasAnswer) continue
    if (!isApplied(job, app) && !(withdrew && hasAnswer)) continue

    const responded = isResponded(job, interviewed)
    const base = { job, interviewed, responded }

    gradeRows.push({ key: job.match_grade ?? 'ungraded', ...base })
    sourceRows.push({ key: job.source ?? 'unknown', ...base })
    salaryRows.push({ key: salaryBand(job.salary_range), ...base })
  }

  return {
    byGrade: bucket(gradeRows),
    bySource: bucket(sourceRows),
    bySalaryBand: bucket(salaryRows)
  }
}
