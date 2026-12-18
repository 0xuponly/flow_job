import { describe, expect, it } from 'vitest'
import {
  DOC_PROTECTED_STATUSES,
  nextStatusFromDocs,
  type DocPresence
} from './docStatus'
import { PASSING_REVIEW_SCORE } from './types'

function docs(partial: Partial<DocPresence> = {}): DocPresence {
  return { hasCv: false, hasCl: false, cvScore: null, clScore: null, ...partial }
}

const bothPass = docs({
  hasCv: true,
  hasCl: true,
  cvScore: PASSING_REVIEW_SCORE,
  clScore: PASSING_REVIEW_SCORE
})

describe('nextStatusFromDocs', () => {
  it('returns sourced when no docs exist', () => {
    expect(nextStatusFromDocs('sourced', docs())).toBe('sourced')
  })

  it('returns tailoring when only one of CV/cover letter exists', () => {
    expect(nextStatusFromDocs('sourced', docs({ hasCv: true, cvScore: 95 }))).toBe('tailoring')
    expect(nextStatusFromDocs('sourced', docs({ hasCl: true, clScore: 95 }))).toBe('tailoring')
  })

  it('stays tailoring until BOTH documents have scored', () => {
    // Both exist, but one was never reviewed: the rebuild is not done.
    expect(
      nextStatusFromDocs('tailoring', docs({ hasCv: true, hasCl: true, cvScore: 95 }))
    ).toBe('tailoring')
    expect(
      nextStatusFromDocs('tailoring', docs({ hasCv: true, hasCl: true, clScore: 95 }))
    ).toBe('tailoring')
  })

  it('returns tailoring when either score is below the bar', () => {
    expect(
      nextStatusFromDocs(
        'tailoring',
        docs({ hasCv: true, hasCl: true, cvScore: PASSING_REVIEW_SCORE - 1, clScore: 95 })
      )
    ).toBe('tailoring')
    expect(
      nextStatusFromDocs(
        'reviewing',
        docs({ hasCv: true, hasCl: true, cvScore: 95, clScore: PASSING_REVIEW_SCORE - 1 })
      )
    ).toBe('tailoring')
  })

  it('moves to reviewing only when both documents clear the bar', () => {
    expect(nextStatusFromDocs('tailoring', bothPass)).toBe('reviewing')
    // Exactly the bar counts: PASSING_REVIEW_SCORE is the app-wide "passed".
    expect(
      nextStatusFromDocs(
        'tailoring',
        docs({ hasCv: true, hasCl: true, cvScore: PASSING_REVIEW_SCORE, clScore: PASSING_REVIEW_SCORE })
      )
    ).toBe('reviewing')
  })

  it('demotes reviewing back to tailoring when a rebuild drops a score', () => {
    // A regenerated document is a new, unscored row: the job is being
    // tailored again until the review says it passes.
    expect(
      nextStatusFromDocs('reviewing', docs({ hasCv: true, hasCl: true, cvScore: null, clScore: 95 }))
    ).toBe('tailoring')
  })

  it('NEVER auto-promotes to ready from verification scores', () => {
    expect(nextStatusFromDocs('reviewing', bothPass)).toBe('reviewing')
    expect(nextStatusFromDocs('ready', bothPass)).toBe(null) // leave alone
  })

  it('returns null for protected statuses (user moved past the pipeline)', () => {
    for (const s of DOC_PROTECTED_STATUSES) {
      expect(nextStatusFromDocs(s, bothPass)).toBe(null)
    }
  })

  it('returns the same status when the rule agrees (no-op)', () => {
    expect(nextStatusFromDocs('sourced', docs())).toBe('sourced')
    expect(nextStatusFromDocs('tailoring', docs({ hasCv: true, hasCl: true, cvScore: 40 }))).toBe(
      'tailoring'
    )
    expect(nextStatusFromDocs('reviewing', bothPass)).toBe('reviewing')
  })
})
