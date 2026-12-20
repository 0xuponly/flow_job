import { describe, expect, it } from 'vitest'
import { computeOutcomeStats, MIN_SAMPLE, type Sample } from './outcomeStats'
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
})
