import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import Dashboard from './Dashboard'
import { MIN_SAMPLE } from '../outcomeStats'
import type { Application, Interview, Job } from '../types'

// Minimal row factories. The card only reads the fields computeOutcomeStats
// looks at (status / submitted_at / response_at / match_grade / source /
// salary_range), so everything else is filled with a cast.
function job(over: Partial<Job> = {}): Job {
  return {
    id: 1,
    title: 'Engineer',
    company: 'Acme',
    status: 'applied',
    match_grade: 'A',
    source: 'LinkedIn',
    salary_range: '$120,000 - $150,000',
    submitted_at: 1,
    response_at: null,
    score: null,
    date_posted: null,
    created_at: '',
    ...over
  } as Job
}

function app(over: Partial<Application> = {}): Application {
  return {
    id: 1,
    job_id: 1,
    status: 'applied',
    applied_at: '2026-12-01T00:00:00Z',
    ...over
  } as Application
}

function interview(over: Partial<Interview> = {}): Interview {
  return { id: 1, application_id: 1, scheduled_at: '2026-12-10T00:00:00Z', ...over } as Interview
}

// The Dashboard reads through the `api` proxy, which resolves window.api at
// call time - so assigning the bridge per test is enough.
let jobs: Job[]
let applications: Application[]
let interviews: Interview[]

const mockApi = {
  getDashboardStats: vi.fn(),
  listFollowUps: vi.fn(),
  listInterviews: vi.fn(),
  listJobs: vi.fn(),
  listApplications: vi.fn()
}

beforeEach(() => {
  jobs = []
  applications = []
  interviews = []
  vi.clearAllMocks()
  mockApi.getDashboardStats.mockResolvedValue({
    total_jobs: 0,
    applied: 0,
    interviewing: 0,
    offers: 0,
    pending_follow_ups: 0,
    upcoming_interviews: 0
  })
  mockApi.listFollowUps.mockResolvedValue([])
  // Mirror the main process: upcomingOnly keeps only interviews scheduled at
  // or after now. Tests that want an interview to count in the card but not in
  // the action items use a past date.
  mockApi.listInterviews.mockImplementation(async (upcomingOnly?: boolean) => {
    if (!upcomingOnly) return interviews
    const now = new Date().toISOString()
    return interviews.filter((i) => i.scheduled_at >= now)
  })
  mockApi.listJobs.mockImplementation(async () => jobs)
  mockApi.listApplications.mockImplementation(async () => applications)
  // @ts-expect-error - partial Api mock for the bridge
  globalThis.window.api = mockApi
})

async function renderCard() {
  render(<Dashboard />)
  // The card paints only after load() resolves.
  await screen.findByText(/Rates come from your own tracked applications/)
}

function tableFor(title: string): HTMLElement {
  const heading = screen.getByText(title)
  const table = heading.parentElement?.querySelector('table')
  if (!table) throw new Error(`no table under "${title}"`)
  return table
}

/** Data rows (header skipped), each as its cells' text. */
function rowsOf(table: HTMLElement): string[][] {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent ?? ''))
}

describe('Dashboard "What\'s working" card', () => {
  it('renders a row per grade with its N, and a dash instead of a rate below the floor', async () => {
    const sJobs = Array.from({ length: 6 }, (_, i) => job({ id: i + 1, match_grade: 'S' }))
    const bJobs = Array.from({ length: 6 }, (_, i) => job({ id: i + 7, match_grade: 'B' }))
    jobs = [...sJobs, ...bJobs]
    applications = jobs.map((j) => app({ id: j.id, job_id: j.id }))
    // Deliberately in the past: the action items (upcoming only) drop it, but
    // the funnel must still count it - a completed interview is evidence.
    interviews = [interview({ id: 1, application_id: 1, scheduled_at: '2020-01-01T00:00:00Z' })]

    await renderCard()

    const rows = rowsOf(tableFor('Match grade'))
    expect(rows).toContainEqual(['S', '6', '1', '1', '-'])
    expect(rows).toContainEqual(['B', '6', '0', '0', '-'])
    // Every row states the sample it was computed from.
    for (const row of rows) expect(row[1]).toMatch(/^\d+$/)
    // None of the buckets reached MIN_SAMPLE, so no rate is claimed anywhere.
    expect(screen.getByText('Not enough applications yet to compare')).toBeInTheDocument()
  })

  it('shows all three dimensions when each has buckets', async () => {
    jobs = [job({ id: 1 })]
    applications = [app()]

    await renderCard()

    expect(screen.getByText('Match grade')).toBeInTheDocument()
    expect(screen.getByText('Source')).toBeInTheDocument()
    expect(screen.getByText('Salary band')).toBeInTheDocument()
    // Each table is named for assistive tech.
    for (const title of ['Match grade', 'Source', 'Salary band']) {
      expect(screen.getByRole('table', { name: title })).toBeInTheDocument()
    }
  })

  it('says there is nothing to compare yet with a handful of applications', async () => {
    jobs = [1, 2, 3].map((id) => job({ id, match_grade: 'A' }))
    applications = jobs.map((j) => app({ id: j.id, job_id: j.id }))

    await renderCard()

    expect(screen.getAllByText('Not enough applications yet to compare').length).toBeGreaterThan(0)
    expect(rowsOf(tableFor('Match grade'))[0][1]).toBe('3')
  })

  it('shows a rounded interview rate once a bucket reaches the sample floor', async () => {
    jobs = Array.from({ length: MIN_SAMPLE }, (_, i) => job({ id: i + 1, match_grade: 'A' }))
    applications = jobs.map((j) => app({ id: j.id, job_id: j.id }))
    interviews = [1, 2, 3].map((id) => interview({ id, application_id: id }))

    await renderCard()

    expect(rowsOf(tableFor('Match grade'))[0]).toEqual(['A', String(MIN_SAMPLE), '3', '3', '30%'])
    expect(screen.queryByText('Not enough applications yet to compare')).not.toBeInTheDocument()
  })

  it('prints interview rate, not response rate, when rejections outnumber interviews', async () => {
    // 10 applied: 1 interviewed, 3 rejected without an interview, 6 silent.
    // Interview rate = 1/10 = 10%; the response rate would be 4/10 = 40%.
    jobs = [
      job({ id: 1, match_grade: 'A', status: 'interviewing', response_at: 2 }),
      ...[2, 3, 4].map((id) => job({ id, match_grade: 'A', status: 'rejected', response_at: 2 })),
      ...[5, 6, 7, 8, 9, 10].map((id) => job({ id, match_grade: 'A' }))
    ]
    applications = jobs.map((j) => app({ id: j.id, job_id: j.id, status: j.status }))
    interviews = [interview({ id: 1, application_id: 1 })]

    await renderCard()

    expect(rowsOf(tableFor('Match grade'))[0]).toEqual(['A', '10', '4', '1', '10%'])
  })

  it('sorts by interview rate desc and puts the below-floor buckets last by N', async () => {
    // B: 2/10 = 20%, A: 1/12 = 8%, C: 0/20 = 0%, D and E are below the floor.
    const make = (grade: string, count: number, startId: number) =>
      Array.from({ length: count }, (_, i) => job({ id: startId + i, match_grade: grade as Job['match_grade'] }))
    jobs = [
      ...make('A', 12, 1),
      ...make('B', 10, 101),
      ...make('C', 20, 201),
      ...make('D', 9, 301),
      ...make('E', 4, 401)
    ]
    applications = jobs.map((j) => app({ id: j.id, job_id: j.id }))
    interviews = [
      interview({ id: 1, application_id: 1 }),
      interview({ id: 2, application_id: 101 }),
      interview({ id: 3, application_id: 102 })
    ]

    await renderCard()

    expect(rowsOf(tableFor('Match grade')).map((row) => row[0])).toEqual(['B', 'A', 'C', 'D', 'E'])
  })

  it('explains that the card fills in as applications are tracked', async () => {
    await renderCard()

    expect(screen.getByText('No applications tracked yet')).toBeInTheDocument()
  })
})
