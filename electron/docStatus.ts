// Pure, deterministic status rule for how documents drive a job's status.
// No I/O, no Electron imports — safe to import from vitest and anywhere.
//
// Rule:
//   - Never overwrite a protected status: anything the user (or an
//     applied-flow) has moved past the doc pipeline — applied,
//     interviewing, offer, rejected, withdrawn — and also 'ready':
//     once a job is Ready, regenerating or re-verifying documents must
//     never yank it back down.
//   - No generated documents -> 'sourced'. This is the pre-tailoring
//     state: nothing has been written for the job yet.
//   - At least one document exists, but the newest CV and the newest
//     cover letter have not BOTH scored at least PASSING_REVIEW_SCORE
//     (80) -> 'tailoring'. A missing or never-scored document counts as
//     below the bar: the documents are still being built or rebuilt
//     until a review says otherwise.
//   - Both scored at or above the bar -> 'reviewing', which is where the
//     user looks at them.
//   - 'ready' is never set automatically: it means the USER reviewed the
//     documents and moved the job forward (Pipeline drag, JobDetail
//     status select), which sets the manual_status flag.
//
// Manual statuses: database.updateJob sets manual_status=1 whenever the
// user (or a user-driven flow) sets a status explicitly. recompute skips
// jobs with manual_status set entirely — a later doc regeneration or
// re-verification must never yank the user's chosen status back.

import { PASSING_REVIEW_SCORE } from './types'

export const DOC_PROTECTED_STATUSES = [
  'applied',
  'interviewing',
  'offer',
  'rejected',
  'withdrawn',
  // 'ready' is user-owned: the doc rule must never demote OUT of it.
  'ready'
] as const

export interface DocPresence {
  hasCv: boolean
  hasCl: boolean
  /** verification_score of the job's newest CV; null when never scored. */
  cvScore: number | null
  /** verification_score of the job's newest cover letter; null when never scored. */
  clScore: number | null
}

export function isDocProtected(status: string): boolean {
  return (DOC_PROTECTED_STATUSES as readonly string[]).includes(status)
}

/** Did this document clear the review bar? An unscored document has not. */
function passes(score: number | null): boolean {
  return score !== null && score >= PASSING_REVIEW_SCORE
}

/**
 * Returns the status a job should move to based on its documents, or
 * null when the current status should be left alone (protected, or the
 * rule produces the same status).
 */
export function nextStatusFromDocs(
  current: string,
  docs: DocPresence
): 'sourced' | 'tailoring' | 'reviewing' | null {
  if (isDocProtected(current)) return null
  if (!docs.hasCv && !docs.hasCl) return 'sourced'
  if (!docs.hasCv || !docs.hasCl) return 'tailoring'
  return passes(docs.cvScore) && passes(docs.clScore) ? 'reviewing' : 'tailoring'
}
