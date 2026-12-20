import { describe, expect, it } from 'vitest'
import { daysBetween, postingAge, deadlineState } from './postingAge'

const NOW = Date.parse('2026-12-20T12:00:00Z')

describe('daysBetween', () => {
  it('is whole days, floor, and null for unparseable input', () => {
    expect(daysBetween('2026-12-18T12:00:00Z', NOW)).toBe(2)
    expect(daysBetween('2026-12-18T13:00:00Z', NOW)).toBe(1)
    expect(daysBetween('not a date', NOW)).toBeNull()
    expect(daysBetween(null, NOW)).toBeNull()
  })
})

describe('postingAge', () => {
  it('labels recent postings in days and older ones as stale past the limit', () => {
    expect(postingAge('2026-12-19T12:00:00Z', NOW, 30)).toEqual({ days: 1, stale: false, label: '1d ago' })
    expect(postingAge('2026-11-01T12:00:00Z', NOW, 30)).toEqual({ days: 49, stale: true, label: '49d ago' })
  })
  it('a limit of 0 never marks stale, and unknown dates are null', () => {
    expect(postingAge('2026-11-01T12:00:00Z', NOW, 0)?.stale).toBe(false)
    expect(postingAge(null, NOW, 30)).toBeNull()
  })
  it('clamps future dates to today rather than printing a negative age', () => {
    expect(postingAge('2026-12-25T12:00:00Z', NOW, 30)).toEqual({ days: 0, stale: false, label: 'today' })
  })
})

describe('deadlineState', () => {
  it('is none when there is no deadline', () => {
    expect(deadlineState(null, NOW)).toEqual({ kind: 'none' })
  })
  it('is soon within 7 days, today when it is today, overdue after', () => {
    expect(deadlineState('2026-12-23', NOW)).toMatchObject({ kind: 'soon', days: 3 })
    expect(deadlineState('2026-12-20', NOW)).toMatchObject({ kind: 'today' })
    expect(deadlineState('2026-12-18', NOW)).toMatchObject({ kind: 'overdue', days: 2 })
    expect(deadlineState('2027-02-01', NOW)).toMatchObject({ kind: 'later' })
  })
})
