/**
 * Recording an employer's response from the job page.
 *
 * The outcome funnel is only as real as `response_at`, and this modal is
 * the one place a person can state it. What these pin:
 *
 *  - the whole answer is ONE store action (`recordJobResponse`). The four
 *    independent writes it replaced could half-succeed, and a retry then
 *    re-appended the note or booked a second interview;
 *  - the date input is a local calendar day, asserted by its fields rather
 *    than by re-parsing the string with the same rule under test;
 *  - the interview's scheduled time is its own input. The response is when
 *    the employer answered; the interview is when it happens, and a
 *    response today may schedule one next week;
 *  - the button survives a first response (the `follow_up` state) so a
 *    screen can be followed by an interview, and disappears once the
 *    pipeline is in a later state where the response is already known.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import JobDetail from './JobDetail'
import type { Job } from '../types'

function noop(): void {}

function job(over: Partial<Job> = {}): Job {
  return {
    id: 1,
    title: 'Alpha Engineer',
    company: 'AlphaCo',
    location: 'Berlin',
    status: 'applied',
    description: 'React and TypeScript.',
    response_at: null,
    created_at: new Date().toISOString(),
    url: 'https://example.com/job/1',
    ...over
  } as Job
}

function installApi(overrides: Record<string, unknown>): void {
  const api: Record<string, unknown> = {
    getOrCreateApplication: vi.fn(async () => ({ id: 1, job_id: 1, notes: null })),
    listDocuments: vi.fn(async () => []),
    getJob: vi.fn(async () => job()),
    updateApplication: vi.fn(async () => ({ id: 1 })),
    updateJob: vi.fn(async () => job()),
    recordJobResponse: vi.fn(async () => job()),
    verifyDocument: vi.fn(async () => ({ kind: 'review', score: 90, passed: true, feedback: 'ok' })),
    tailorDocument: vi.fn(async () => ({ queued: true })),
    extractJobKeywords: vi.fn(async () => ({ keywords: [], refinedByLlm: false, unknownPhrases: [] })),
    refineJobKeywords: vi.fn(async () => ({ keywords: [], refinedByLlm: false, unknownPhrases: [] })),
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

function renderDetail(over: Partial<Job> = {}) {
  return render(
    <JobDetail
      job={job(over)}
      onBack={noop}
      onUpdate={noop}
      onDelete={noop}
      filteredJobIds={[1]}
      onNavigateSibling={noop}
    />
  )
}

async function openResponseModal(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Record response' }))
}

interface Recorded {
  jobId: number
  kind: string
  at: number
  note?: string
  interviewAt?: number
}

/** A `recordJobResponse` mock that keeps the input it was handed. */
function recording(): { mock: ReturnType<typeof vi.fn>; last: () => Recorded } {
  let last: Recorded | null = null
  const mock = vi.fn(async (input: Recorded) => {
    last = input
    return job()
  })
  return {
    mock,
    last: () => {
      if (!last) throw new Error('recordJobResponse was never called')
      return last
    }
  }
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

describe('recording a response', () => {
  it('records a rejection as one atomic action, not four writes', async () => {
    const recorder = recording()
    const updateJob = vi.fn(async () => job())
    const queueMarkResponse = vi.fn(async () => undefined)
    const updateApplication = vi.fn(async () => ({ id: 1 }))
    const createInterview = vi.fn(async () => ({ id: 1 }))
    installApi({
      recordJobResponse: recorder.mock,
      updateJob,
      queueMarkResponse,
      updateApplication,
      createInterview
    })
    renderDetail()
    await openResponseModal()

    // "No answer yet" is deliberately absent: opening this modal is the
    // user saying an answer arrived, so the kind is the one thing to ask.
    expect(screen.queryByRole('option', { name: /no answer/i })).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Response kind'), { target: { value: 'rejected' } })
    fireEvent.change(screen.getByLabelText('Response date'), { target: { value: '2026-03-04' } })
    fireEvent.change(screen.getByLabelText('Response note'), { target: { value: 'Position filled' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save response' }))

    await waitFor(() => expect(recorder.mock).toHaveBeenCalled())
    expect(recorder.last()).toMatchObject({
      jobId: 1,
      kind: 'rejected',
      note: 'Position filled'
    })
    // The date input is a local calendar day. Assert the fields it showed
    // rather than re-parsing '2026-03-04' with the same rule under test: a
    // UTC parse in both the code and the expectation would agree with each
    // other and still display the wrong day.
    const at = new Date(recorder.last().at)
    expect(at.getFullYear()).toBe(2026)
    expect(at.getMonth()).toBe(2)
    expect(at.getDate()).toBe(4)
    expect(at.getHours()).toBe(0)

    // One store action: none of the independent writes it replaced ran.
    expect(updateJob).not.toHaveBeenCalled()
    expect(queueMarkResponse).not.toHaveBeenCalled()
    expect(updateApplication).not.toHaveBeenCalled()
    expect(createInterview).not.toHaveBeenCalled()
  })

  it('sends the interview time as its own field, not the response date', async () => {
    const recorder = recording()
    installApi({ recordJobResponse: recorder.mock })
    renderDetail()
    await openResponseModal()

    // The response date caps at today (an answer cannot arrive in the
    // future), and its default is today.
    const dateInput = screen.getByLabelText('Response date') as HTMLInputElement
    expect(dateInput.max).toBe(dateInput.value)

    fireEvent.change(screen.getByLabelText('Response kind'), { target: { value: 'interview' } })
    fireEvent.change(screen.getByLabelText('Response date'), { target: { value: '2026-03-04' } })
    // The response arrived in March; the interview is booked for April.
    fireEvent.change(screen.getByLabelText('Interview time'), { target: { value: '2026-04-12T15:30' } })
    fireEvent.change(screen.getByLabelText('Response note'), { target: { value: 'Panel interview' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save response' }))

    await waitFor(() => expect(recorder.mock).toHaveBeenCalled())
    const input = recorder.last()
    expect(input.kind).toBe('interview')
    expect(input.note).toBe('Panel interview')
    // The response keeps its own day...
    const at = new Date(input.at)
    expect(at.getMonth()).toBe(2)
    expect(at.getDate()).toBe(4)
    // ...and the interview is the local wall-clock time that was typed.
    const interview = new Date(input.interviewAt as number)
    expect(interview.getFullYear()).toBe(2026)
    expect(interview.getMonth()).toBe(3)
    expect(interview.getDate()).toBe(12)
    expect(interview.getHours()).toBe(15)
    expect(interview.getMinutes()).toBe(30)
  })

  it('defaults the interview to an hour from now, not to the response instant', async () => {
    installApi({})
    renderDetail()
    await openResponseModal()
    fireEvent.change(screen.getByLabelText('Response kind'), { target: { value: 'interview' } })

    const input = screen.getByLabelText('Interview time') as HTMLInputElement
    const minutesAhead = (new Date(input.value).getTime() - Date.now()) / 60_000
    // An interview is a future event; "now" would book it in the past by the
    // time the user finished typing. Loose bounds: only the direction and
    // rough size are the claim, not the exact clock reading.
    expect(minutesAhead).toBeGreaterThan(30)
    expect(minutesAhead).toBeLessThan(90)
  })

  it('keeps the button reachable after a first response while still in follow-up', async () => {
    const responseAt = new Date('2026-02-02T10:00:00').getTime()
    installApi({ getJob: vi.fn(async () => job({ status: 'follow_up', response_at: responseAt })) })
    renderDetail({ status: 'follow_up', response_at: responseAt })

    expect(await screen.findByRole('button', { name: 'Record response' })).toBeInTheDocument()
  })

  it('disables save while the write is in flight', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    installApi({ recordJobResponse: vi.fn(() => held.then(() => job())) })
    renderDetail()
    await openResponseModal()

    fireEvent.change(screen.getByLabelText('Response kind'), { target: { value: 'offer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save response' }))
    // A second click while the first is still writing would record the same
    // answer twice.
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()

    release()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Saving…' })).not.toBeInTheDocument())
  })

  it('starts with no kind chosen, so Save cannot record a default', async () => {
    installApi({})
    renderDetail()
    await openResponseModal()

    const kind = screen.getByLabelText('Response kind') as HTMLSelectElement
    expect(kind.value).toBe('')
    expect(
      (screen.getByRole('option', { name: 'Choose a response…' }) as HTMLOptionElement).disabled
    ).toBe(true)
    expect(screen.getByRole('button', { name: 'Save response' })).toBeDisabled()

    // A pasted email with no recognizable kind leaves the placeholder alone.
    fireEvent.change(screen.getByLabelText('Paste the email'), {
      target: { value: 'Thanks for applying. We will be in touch.' }
    })
    expect(kind.value).toBe('')

    fireEvent.change(kind, { target: { value: 'rejected' } })
    expect(screen.getByRole('button', { name: 'Save response' })).toBeEnabled()
  })

  it('shows the recorded response with its note, and hides the button past follow-up', async () => {
    const responseAt = new Date('2026-02-02T10:00:00').getTime()
    const stored = job({ status: 'offer', response_at: responseAt })
    installApi({
      getJob: vi.fn(async () => stored),
      getOrCreateApplication: vi.fn(async () => ({
        id: 1,
        job_id: 1,
        notes: 'Recruiter called\nOffer sent'
      }))
    })
    renderDetail({ status: 'offer', response_at: responseAt })

    expect(
      await screen.findByText(`Response received ${new Date(responseAt).toLocaleDateString()}`)
    ).toBeInTheDocument()
    // The last note line is surfaced, so the recorded note is not write-only.
    expect(screen.getByText(/Offer sent/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record response' })).not.toBeInTheDocument()
  })

  it('prefills the kind and the note from a pasted email', async () => {
    installApi({})
    renderDetail()
    await openResponseModal()

    // The email mentions "moving forward", so it reads as a rejection even
    // though polite rejections often also contain "offer" or "interview".
    fireEvent.change(screen.getByLabelText('Paste the email'), {
      target: { value: 'Unfortunately, we are not moving forward. Thanks for your time.' }
    })

    expect((screen.getByLabelText('Response kind') as HTMLSelectElement).value).toBe('rejected')
    expect((screen.getByLabelText('Response note') as HTMLTextAreaElement).value).toBe(
      'Unfortunately, we are not moving forward. Thanks for your time.'
    )
  })

  it('leaves the prefilled fields editable', async () => {
    const recorder = recording()
    installApi({ recordJobResponse: recorder.mock })
    renderDetail()
    await openResponseModal()

    fireEvent.change(screen.getByLabelText('Paste the email'), {
      target: { value: 'We are pleased to offer you the role.' }
    })
    expect((screen.getByLabelText('Response kind') as HTMLSelectElement).value).toBe('offer')

    // The prefill is a starting point, not a lock: the user can correct
    // both fields before saving.
    fireEvent.change(screen.getByLabelText('Response kind'), { target: { value: 'interview' } })
    fireEvent.change(screen.getByLabelText('Response note'), { target: { value: 'Edited by hand' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save response' }))

    await waitFor(() => expect(recorder.mock).toHaveBeenCalled())
    expect(recorder.last()).toMatchObject({ kind: 'interview', note: 'Edited by hand' })
  })

  it('does not clobber a hand-edited note when the email changes again', async () => {
    installApi({})
    renderDetail()
    await openResponseModal()

    fireEvent.change(screen.getByLabelText('Paste the email'), {
      target: { value: 'We would like to schedule an interview.' }
    })
    expect((screen.getByLabelText('Response note') as HTMLTextAreaElement).value).toContain('schedule')

    // The user makes the note their own...
    fireEvent.change(screen.getByLabelText('Response note'), { target: { value: 'Hand-written summary' } })
    // ...then touches the email field again, e.g. pasting the full thread.
    fireEvent.change(screen.getByLabelText('Paste the email'), {
      target: { value: 'We would like to schedule an interview. Please confirm.' }
    })

    // The second prefill must not overwrite a note it did not write.
    expect((screen.getByLabelText('Response note') as HTMLTextAreaElement).value).toBe('Hand-written summary')
  })

  it('leaves an already-selected kind alone when the email has no recognizable kind', async () => {
    installApi({})
    renderDetail()
    await openResponseModal()

    fireEvent.change(screen.getByLabelText('Response kind'), { target: { value: 'offer' } })
    fireEvent.change(screen.getByLabelText('Paste the email'), {
      target: { value: 'Thanks for applying. We will be in touch.' }
    })

    expect((screen.getByLabelText('Response kind') as HTMLSelectElement).value).toBe('offer')
    // The note is still captured: it is context, independent of the kind.
    expect((screen.getByLabelText('Response note') as HTMLTextAreaElement).value).toBe(
      'Thanks for applying. We will be in touch.'
    )
  })

  it('resets the pasted email when the modal is reopened', async () => {
    installApi({})
    renderDetail()
    await openResponseModal()
    fireEvent.change(screen.getByLabelText('Paste the email'), { target: { value: 'Old email' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await openResponseModal()
    expect((screen.getByLabelText('Paste the email') as HTMLTextAreaElement).value).toBe('')
  })
})
