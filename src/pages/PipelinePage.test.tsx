import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, cleanup } from '@testing-library/react'
import PipelinePage from './PipelinePage'
import type { Job } from '../types'

function job(over: Partial<Job> = {}): Job {
  return { id: 1, title: 'Engineer', company: 'Acme', status: 'applied', ...over } as Job
}

let jobs: Job[]

beforeEach(() => {
  jobs = []
  // The `api` proxy resolves window.api at call time, so a per-test bridge
  // assignment is enough - the page only reads listJobs.
  ;(globalThis.window as unknown as { api: unknown }).api = {
    listJobs: vi.fn(async () => jobs)
  }
})

afterEach(() => cleanup())

describe('Pipeline columns', () => {
  it('shows a follow-up job under Applied, with its true status on the card', async () => {
    // `recordJobResponse` maps a screen to follow_up, and the board has no
    // Follow Up column - so Applied must own it or the job disappears.
    jobs = [
      job({ id: 1, title: 'Applied Engineer', status: 'applied' }),
      job({ id: 2, title: 'Follow-up Engineer', status: 'follow_up' }),
      job({ id: 3, title: 'Interviewing Engineer', status: 'interviewing' })
    ]
    render(<PipelinePage />)

    const title = await screen.findByText('Follow-up Engineer')
    const column = title.closest('.pipeline-column') as HTMLElement
    const card = title.closest('.pipeline-card') as HTMLElement
    expect(within(column).getByText('Applied (2)')).toBeInTheDocument()
    // The select is the card's status display: without a follow_up option it
    // would render "Applied" for a job that is not.
    expect((within(card).getByRole('combobox') as HTMLSelectElement).value).toBe('follow_up')

    // It is not also filed under Interviewing.
    const interviewing = screen.getByText('Interviewing (1)').closest('.pipeline-column') as HTMLElement
    expect(within(interviewing).queryByText('Follow-up Engineer')).not.toBeInTheDocument()
  })
})
