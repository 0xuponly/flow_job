import { describe, expect, it } from 'vitest'
import { computeOutcomeStats, MIN_SAMPLE, prefillFromEmail, type Sample } from './outcomeStats'
import type { Application, Interview, Job } from './types'

function job(over: Partial<Job> = {}): Job {
  return { id: 1, title: 'Engineer', company: 'Acme', status: 'applied', match_grade: 'A',
    source: 'LinkedIn', salary_range: '$120,000 - $150,000', submitted_at: 1, response_at: null, ...over } as Job
}
function app(over: Partial<Application> = {}): Application {
  return { id: 1, job_id: 1, status: 'applied', applied_at: '2026-12-01T00:00:00Z', ...over } as Application
}
function interview(over: Partial<Interview> = {}): Interview {
  return { id: 1, application_id: 1, scheduled_at: '2026-12-10T00:00:00Z', ...over } as Interview
}

describe('computeOutcomeStats', () => {
  it('counts an application with no answer as applied only', () => {
    const s = computeOutcomeStats([job()], [app()], [])
    expect(s.byGrade[0]).toMatchObject({ key: 'A', applied: 1, responded: 0, interviewed: 0 })
  })

  it('counts a rejection as responded', () => {
    const s = computeOutcomeStats([job({ status: 'rejected', response_at: 2 })], [app({ status: 'rejected' })], [])
    expect(s.byGrade[0]).toMatchObject({ applied: 1, responded: 1, interviewed: 0 })
  })

  it('counts several interview rounds once', () => {
    const s = computeOutcomeStats(
      [job({ status: 'interviewing', response_at: 2 })],
      [app({ status: 'interviewing' })],
      [interview({ id: 1 }), interview({ id: 2 })]
    )
    expect(s.byGrade[0]).toMatchObject({ applied: 1, responded: 1, interviewed: 1 })
  })

  it('ignores jobs that were never applied to', () => {
    const s = computeOutcomeStats([job({ id: 2, status: 'reviewing', submitted_at: null })], [], [])
    expect(s.byGrade).toEqual([])
  })

  it('buckets by grade, source and salary band', () => {
    const s = computeOutcomeStats([job()], [app()], [])
    expect(s.bySource.map((b) => b.key)).toEqual(['LinkedIn'])
    expect(s.bySalaryBand.map((b) => b.key)).toEqual(['100-150k'])
  })

  it('returns no rate below the sample floor', () => {
    const one = computeOutcomeStats([job()], [app()], []).byGrade[0]
    expect(one.applied).toBeLessThan(MIN_SAMPLE)
    // `Sample` is the shape a renderer checks before printing a rate.
    expect((one as Sample).interviewRate).toBeNull()
  })

  it('counts a job once when two application rows point at it', () => {
    // One application per job is the invariant, but a stale row must not
    // inflate the denominator. The first row wins, so an interview hanging
    // off the second row is not evidence about this job either.
    const s = computeOutcomeStats(
      [job()],
      [app({ id: 1 }), app({ id: 2 })],
      [interview({ id: 1, application_id: 2 })]
    )
    expect(s.byGrade[0]).toMatchObject({ applied: 1, interviewed: 0 })
  })

  it('counts an application row as applied even when the job looks untouched', () => {
    const s = computeOutcomeStats(
      [job({ status: 'ready', submitted_at: null })],
      [app()],
      []
    )
    expect(s.byGrade[0]).toMatchObject({ applied: 1 })
  })

  it('counts offers', () => {
    const s = computeOutcomeStats(
      [job({ status: 'offer', response_at: 2 })],
      [app({ status: 'offer' })],
      []
    )
    expect(s.byGrade[0]).toMatchObject({ applied: 1, responded: 1, interviewed: 1, offers: 1 })
  })

  it('reports unrounded rates once the sample floor is met', () => {
    const jobs = Array.from({ length: MIN_SAMPLE }, (_, i) => job({ id: i + 1 }))
    const apps = jobs.map((j) => app({ id: j.id, job_id: j.id }))
    const s = computeOutcomeStats(jobs, apps, [interview({ id: 1, application_id: 1 })])
    expect(s.byGrade[0]).toMatchObject({ applied: MIN_SAMPLE, responded: 1, interviewed: 1 })
    expect(s.byGrade[0].interviewRate).toBe(1 / MIN_SAMPLE)
    expect(s.byGrade[0].responseRate).toBe(1 / MIN_SAMPLE)
  })

  it('sorts buckets by applied desc, then key asc', () => {
    const jobs = [
      job({ id: 1, match_grade: 'A' }),
      job({ id: 2, match_grade: 'B' }),
      job({ id: 3, match_grade: 'B' })
    ]
    const s = computeOutcomeStats(jobs, [], [])
    expect(s.byGrade.map((b) => b.key)).toEqual(['B', 'A'])
  })

  it('falls back to ungraded and unknown for missing grade, source and salary', () => {
    const s = computeOutcomeStats(
      [job({ match_grade: null, source: null, salary_range: null })],
      [app()],
      []
    )
    expect(s.byGrade.map((b) => b.key)).toEqual(['ungraded'])
    expect(s.bySource.map((b) => b.key)).toEqual(['unknown'])
    expect(s.bySalaryBand.map((b) => b.key)).toEqual(['unknown'])
  })

  it('splits salary bands at 100k, 150k and 200k', () => {
    const jobs = [
      job({ id: 1, salary_range: '$90,000' }),
      job({ id: 2, salary_range: '$100,000' }),
      job({ id: 3, salary_range: '$150,000' }),
      job({ id: 4, salary_range: '$200,000' })
    ]
    const s = computeOutcomeStats(jobs, [], [])
    expect(s.bySalaryBand.map((b) => b.key).sort()).toEqual(['100-150k', '150-200k', '200k+', '<100k'])
  })

  it('leaves a withdrawn application out of the denominator when it never answered', () => {
    // Withdrawn means the user took it back: it can never respond, so
    // counting it as applied would only make every rate look worse.
    const s = computeOutcomeStats(
      [job({ id: 1, status: 'withdrawn' }), job({ id: 2 })],
      [app({ id: 1, job_id: 1, status: 'withdrawn' }), app({ id: 2, job_id: 2 })],
      []
    )
    expect(s.byGrade[0]).toMatchObject({ applied: 1, responded: 0, interviewed: 0 })
  })

  it('keeps a withdrawn application that got a response', () => {
    // Withdrawn after hearing back is a real outcome, not a lost one.
    const s = computeOutcomeStats(
      [job({ status: 'withdrawn', response_at: 2 })],
      [app({ status: 'withdrawn' })],
      []
    )
    expect(s.byGrade[0]).toMatchObject({ applied: 1, responded: 1, interviewed: 0 })
  })

  it('keeps a withdrawn application that was interviewed', () => {
    // The interview row is the evidence; the status alone is not.
    const s = computeOutcomeStats([job({ status: 'withdrawn' })], [app({ status: 'withdrawn' })], [interview()])
    expect(s.byGrade[0]).toMatchObject({ applied: 1, responded: 1, interviewed: 1 })
  })
})

describe('prefillFromEmail', () => {
  it('reads an offer', () => {
    expect(prefillFromEmail('We are pleased to offer you the position.').kind).toBe('offer')
  })

  it('reads an interview invitation from any of its cues', () => {
    expect(prefillFromEmail('Could we schedule a call with the team?').kind).toBe('interview')
    expect(prefillFromEmail('Your interview is confirmed for Tuesday.').kind).toBe('interview')
    expect(prefillFromEmail('What is your availability next week?').kind).toBe('interview')
  })

  it('reads a rejection', () => {
    expect(prefillFromEmail('Unfortunately, the role has been filled.').kind).toBe('rejected')
    expect(prefillFromEmail('We are not moving forward with your application.').kind).toBe('rejected')
    expect(prefillFromEmail('We decided to proceed with other candidates.').kind).toBe('rejected')
    expect(prefillFromEmail('We regret to inform you that...').kind).toBe('rejected')
  })

  it('reads a rejection that also mentions an offer as a rejection', () => {
    // "offer" is inside the sentence, but the answer is still no. Rejection
    // patterns are tried first for exactly this email.
    expect(prefillFromEmail('Unfortunately, we cannot offer you the job.').kind).toBe('rejected')
  })

  it('reads a polite "unable to offer" as a rejection', () => {
    // The offer word is present, but the sentence is a no. Without the
    // negative-context guard this seeded the form with 'offer' - the
    // worst direction to be wrong in, since it is the most consequential
    // kind to record by accident.
    expect(prefillFromEmail('We are unable to offer you the position at this time.').kind).toBe('rejected')
  })

  it('reads a regretful "cannot offer" as a rejection', () => {
    expect(prefillFromEmail('We regret that we cannot offer you the role.').kind).toBe('rejected')
  })

  it('reads a rejection that also mentions an interview as a rejection', () => {
    // "Thank you for interviewing" would otherwise match the interview cue.
    expect(
      prefillFromEmail('Thank you for interviewing with us. Unfortunately we chose another candidate.').kind
    ).toBe('rejected')
  })

  it('still prefers an offer over an interview when both are mentioned', () => {
    // "offer" wins over "interview" - the final answer is the better news.
    expect(prefillFromEmail('After your interview we are pleased to offer you the role.').kind).toBe('offer')
  })

  it('leaves the kind unset when nothing matches', () => {
    expect(prefillFromEmail('Thanks for applying. We will be in touch.').kind).toBeNull()
  })

  it('keeps the context as a one-line note even when the kind is unset', () => {
    expect(prefillFromEmail('  Thanks for\n\n applying.  ').note).toBe('Thanks for applying.')
  })

  it('caps the note at 200 characters including the ellipsis', () => {
    // PREFILL_NOTE_MAX is a maximum, so the marker comes out of the budget
    // rather than making the note 201 chars.
    const r = prefillFromEmail('z'.repeat(201))
    expect(r.note).toHaveLength(200)
    expect(r.note).toBe(`${'z'.repeat(199)}…`)
  })

  it('does not add an ellipsis at exactly the cap', () => {
    const exact = 'y'.repeat(200)
    expect(prefillFromEmail(exact).note).toBe(exact)
  })

  it('keeps the opening of a long email as the note', () => {
    const body = 'x'.repeat(300)
    const r = prefillFromEmail(`Dear candidate,\n\n${body}`)
    const collapsed = `Dear candidate, ${body}`
    expect(r.note).toHaveLength(200)
    expect(r.note.slice(0, -1)).toBe(collapsed.slice(0, 199))
    expect(r.note.endsWith('…')).toBe(true)
  })

  it('does not add an ellipsis to a note that fits', () => {
    expect(prefillFromEmail('Short and sweet.').note).toBe('Short and sweet.')
  })

  // Heuristic edges, pinned so changing the patterns is a conscious act.
  // These are NOT desired outcomes - a real classifier would fix them:
  //  - an offer of an INTERVIEW reads as an offer (offer beats interview);
  //  - a RESCHEDULED interview reads as a rejection ("unfortunately");
  //  - "other candidates to interview" reads as a rejection mid-process.
  it('pins the known false positives of the heuristic', () => {
    expect(prefillFromEmail('We would like to offer you an interview.').kind).toBe('offer')
    expect(prefillFromEmail('Unfortunately, your interview has been rescheduled.').kind).toBe('rejected')
    expect(prefillFromEmail('We have other candidates to interview before deciding.').kind).toBe('rejected')
  })

  it('returns an empty result for empty input', () => {
    expect(prefillFromEmail('')).toEqual({ kind: null, note: '' })
    expect(prefillFromEmail('  \n\t ')).toEqual({ kind: null, note: '' })
  })
})
