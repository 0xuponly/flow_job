import { describe, expect, it } from 'vitest'
import { daysBetween, postingAge, deadlineState } from './postingAge'

const DAY = 86_400_000

// Local noon, not a UTC instant: deadlineState compares LOCAL calendar days,
// so a UTC-built NOW would make "Dec 20" mean Dec 19 in Auckland (UTC+13)
// and the whole suite would fail there.
const NOW = new Date(2026, 11, 20, 12, 0, 0).getTime()

// Timestamp strings relative to NOW keep the elapsed-time tests independent
// of the machine's timezone too.
const iso = (ms: number) => new Date(ms).toISOString()

describe('daysBetween', () => {
  it('is whole days, floor, and null for unparseable input', () => {
    expect(daysBetween(iso(NOW - 2 * DAY), NOW)).toBe(2)
    expect(daysBetween(iso(NOW - 2 * DAY + 3_600_000), NOW)).toBe(1)
    expect(daysBetween('not a date', NOW)).toBeNull()
    expect(daysBetween(null, NOW)).toBeNull()
  })

  it('rejects strings Date.parse would silently accept, and trims good ones', () => {
    // V8 reads '123' as the year 123, and rolls '2026-02-30' over to March:
    // either would make a corrupted posting look ancient.
    expect(daysBetween('123', NOW)).toBeNull()
    expect(daysBetween('2026-02-30', NOW)).toBeNull()
    expect(daysBetween(`  ${iso(NOW)}  `, NOW)).toBe(0)
  })

  it('is negative for future dates - callers clamp', () => {
    expect(daysBetween(iso(NOW + DAY), NOW)).toBe(-1)
  })

  it('is null when now is not a finite timestamp', () => {
    expect(daysBetween(iso(NOW), Number.NaN)).toBeNull()
  })
})

describe('postingAge', () => {
  it('labels recent postings in days and older ones as stale past the limit', () => {
    expect(postingAge(iso(NOW - DAY), NOW, 30)).toEqual({ days: 1, stale: false, label: '1d ago' })
    expect(postingAge(iso(NOW - 49 * DAY), NOW, 30)).toEqual({ days: 49, stale: true, label: '49d ago' })
  })

  it('is stale exactly at the limit, not one day before', () => {
    expect(postingAge(iso(NOW - 30 * DAY), NOW, 30)?.stale).toBe(true)
    expect(postingAge(iso(NOW - 29 * DAY), NOW, 30)?.stale).toBe(false)
  })

  it('a limit of 0 or less never marks stale, and unknown dates are null', () => {
    expect(postingAge(iso(NOW - 100 * DAY), NOW, 0)?.stale).toBe(false)
    expect(postingAge(iso(NOW - 100 * DAY), NOW, -5)?.stale).toBe(false)
    expect(postingAge(null, NOW, 30)).toBeNull()
    expect(postingAge('not a date', NOW, 30)).toBeNull()
  })

  it('clamps future dates to today rather than printing a negative age', () => {
    expect(postingAge(iso(NOW + 5 * DAY), NOW, 30)).toEqual({ days: 0, stale: false, label: 'today' })
  })
})

describe('deadlineState', () => {
  it('is none when there is no deadline or it is unparseable', () => {
    expect(deadlineState(null, NOW)).toEqual({ kind: 'none' })
    expect(deadlineState('   ', NOW)).toEqual({ kind: 'none' })
    expect(deadlineState('soon', NOW)).toEqual({ kind: 'none' })
    expect(deadlineState('123', NOW)).toEqual({ kind: 'none' })
  })

  it('is soon within 7 days, today when it is today, overdue after', () => {
    expect(deadlineState('2026-12-23', NOW)).toMatchObject({ kind: 'soon', days: 3, label: 'Closes in 3d' })
    expect(deadlineState('2026-12-20', NOW)).toMatchObject({ kind: 'today', days: 0, label: 'Closes today' })
    expect(deadlineState('2026-12-18', NOW)).toMatchObject({ kind: 'overdue', days: 2, label: 'Closed 2d ago' })
    expect(deadlineState('2027-02-01', NOW)).toMatchObject({ kind: 'later' })
  })

  it('switches from soon to later at 7/8 days', () => {
    expect(deadlineState('2026-12-27', NOW)).toMatchObject({ kind: 'soon', days: 7 })
    expect(deadlineState('2026-12-28', NOW)).toMatchObject({ kind: 'later', days: 8 })
  })

  it('is today until local midnight, overdue a moment after', () => {
    const justBefore = new Date(2026, 11, 20, 23, 59, 59, 999).getTime()
    const justAfter = new Date(2026, 11, 21, 0, 0, 0, 1).getTime()
    expect(deadlineState('2026-12-20', justBefore)).toMatchObject({ kind: 'today' })
    expect(deadlineState('2026-12-20', justAfter)).toMatchObject({ kind: 'overdue', days: 1 })
  })

  it('counts calendar days across a DST transition', () => {
    // US spring-forward (2026-03-08) and NZ (2026-09-27): in whichever zone
    // observes one, that day is 23 hours long, and the answer must still be 2.
    const beforeUsDst = new Date(2026, 2, 7, 12, 0, 0).getTime()
    expect(deadlineState('2026-03-09', beforeUsDst)).toMatchObject({ kind: 'soon', days: 2 })
    const beforeNzDst = new Date(2026, 8, 26, 12, 0, 0).getTime()
    expect(deadlineState('2026-09-28', beforeNzDst)).toMatchObject({ kind: 'soon', days: 2 })
  })
})
