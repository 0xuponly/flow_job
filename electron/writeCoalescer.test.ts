import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createWriteCoalescer } from './writeCoalescer'

describe('createWriteCoalescer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('collapses a burst of schedules into one write', () => {
    const write = vi.fn()
    const c = createWriteCoalescer(250, write)
    c.schedule()
    c.schedule()
    c.schedule()
    expect(write).not.toHaveBeenCalled()
    vi.advanceTimersByTime(250)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('writes again for a mutation after the burst was written', () => {
    const write = vi.fn()
    const c = createWriteCoalescer(250, write)
    c.schedule()
    vi.advanceTimersByTime(250)
    c.schedule()
    vi.advanceTimersByTime(250)
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('flush writes immediately and cancels the timer', () => {
    const write = vi.fn()
    const c = createWriteCoalescer(250, write)
    c.schedule()
    c.flush()
    expect(write).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('flush with nothing pending writes nothing', () => {
    const write = vi.fn()
    const c = createWriteCoalescer(250, write)
    c.flush()
    expect(write).not.toHaveBeenCalled()
  })

  it('cancel drops a pending write', () => {
    const write = vi.fn()
    const c = createWriteCoalescer(250, write)
    c.schedule()
    c.cancel()
    vi.advanceTimersByTime(1000)
    expect(write).not.toHaveBeenCalled()
  })
})
