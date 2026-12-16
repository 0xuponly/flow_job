import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import QuickAddUrlWindow from './QuickAddUrlWindow'

describe('QuickAddUrlWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('submits a non-empty URL on Enter and clears the input on success', async () => {
    const onSubmit = vi.fn().mockResolvedValue({ company: 'Acme', title: 'Engineer' })
    render(<QuickAddUrlWindow onSubmit={onSubmit} />)

    const input = screen.getByLabelText('Job URL')
    fireEvent.change(input, { target: { value: 'https://example.com/job' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onSubmit).toHaveBeenCalledWith('https://example.com/job')
    expect(await screen.findByText(/Added Acme — Engineer/i)).toBeTruthy()
    expect(input).toHaveValue('')
  })

  it('is a no-op when Enter is pressed with an empty input', () => {
    const onSubmit = vi.fn()
    render(<QuickAddUrlWindow onSubmit={onSubmit} />)

    const input = screen.getByLabelText('Job URL')
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('surfaces duplicate and other errors without clearing the input', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('Job already exists. (Engineer @ Acme)'))
    render(<QuickAddUrlWindow onSubmit={onSubmit} />)

    const input = screen.getByLabelText('Job URL')
    fireEvent.change(input, { target: { value: 'https://example.com/job' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByText(/Job already exists/i)).toBeTruthy()
    expect(input).toHaveValue('https://example.com/job')
  })

  it('imports every space-separated URL and clears the field when all succeed', async () => {
    const onSubmit = vi.fn(async (_url: string) => ({ company: 'Acme', title: 'Engineer' }))
    render(<QuickAddUrlWindow onSubmit={onSubmit} />)

    const input = screen.getByLabelText('Job URL')
    fireEvent.change(input, {
      target: { value: 'https://example.com/1 https://example.com/2' }
    })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByText('Added 2 jobs')).toBeTruthy()
    expect(onSubmit.mock.calls.map(([u]) => u)).toEqual([
      'https://example.com/1',
      'https://example.com/2'
    ])
    expect(input).toHaveValue('')
  })

  it('keeps only the failed URLs in the field after a partial batch', async () => {
    const onSubmit = vi.fn(async (url: string) => {
      if (url.endsWith('/bad')) throw new Error('Job already exists.')
      return { company: 'Acme', title: 'Engineer' }
    })
    render(<QuickAddUrlWindow onSubmit={onSubmit} />)

    const input = screen.getByLabelText('Job URL')
    fireEvent.change(input, {
      target: { value: 'https://example.com/good https://example.com/bad' }
    })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(await screen.findByText(/1 of 2 failed: Job already exists/)).toBeTruthy()
    expect(input).toHaveValue('https://example.com/bad')
    expect(onSubmit).toHaveBeenCalledTimes(2)
  })

  it('does not render an in-UI close button', () => {
    render(<QuickAddUrlWindow onSubmit={() => Promise.resolve({ company: '', title: '' })} />)

    expect(screen.queryByRole('button', { name: /close/i })).not.toBeInTheDocument()
  })
})
