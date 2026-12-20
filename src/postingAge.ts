/**
 * AGES AND DEADLINES, AS PURE DATE STATES.
 *
 * A posting's age and an application deadline look like the same kind of
 * number but are not: an age is ELAPSED time (a timestamp 25 hours ago is
 * one whole day old), while a deadline is a CALENDAR date ("2026-12-23"
 * means the 23rd, all day, wherever the user is). Mixing the two would make
 * a deadline flip to "overdue" mid-evening because of a timezone offset, so
 * they are computed differently on purpose:
 *
 *   * daysBetween / postingAge measure elapsed milliseconds and floor to
 *     whole days. Future dates come back negative - postingAge clamps them
 *     to today rather than printing a negative age.
 *   * deadlineState compares local day starts, so a date-only deadline is
 *     local midnight of that day and the diff is in calendar days. The
 *     round (not floor) tolerates DST days that are 23 or 25 hours long.
 *
 * Inputs are shape-checked before Date.parse: V8 reads '123' as the year 123
 * and rolls '2026-02-30' over to March, either of which would turn one
 * corrupted row into a posting millions of days old. Anything that does not
 * look like a date is treated as unparseable, not as an error - these feed
 * badges in a list where one bad row must not break the render.
 *
 * This module is pure: no imports, no React, no I/O.
 */

/** Milliseconds in a nominal day; deadlineState rounds away DST drift. */
const DAY_MS = 86_400_000

/** A date, optionally followed by a time. The only shapes Date.parse reads
 * predictably - a bare number is a year to V8, not an error. */
const ISO_LIKE = /^\d{4}-\d{2}-\d{2}([T ].*)?$/

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/** True when y-m-d is a real calendar date. Date.parse would silently roll
 * Feb 30 over to March 2, which reads as a valid but wrong day. */
function isRealDate(y: number, m: number, d: number): boolean {
  const probe = new Date(0)
  probe.setUTCFullYear(y, m - 1, d)
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d
}

/** Date.parse, but only for strings whose shape and date are believable. */
function parseTimestamp(value: string): number {
  const trimmed = value.trim()
  if (!ISO_LIKE.test(trimmed)) return Number.NaN
  if (!isRealDate(Number(trimmed.slice(0, 4)), Number(trimmed.slice(5, 7)), Number(trimmed.slice(8, 10)))) {
    return Number.NaN
  }
  return Date.parse(trimmed)
}

/**
 * Whole days from `iso` to `now` (floor), or null when unparseable.
 * Negative when `iso` is in the future; callers clamp.
 */
export function daysBetween(iso: string | null | undefined, now: number): number | null {
  if (!iso || !Number.isFinite(now)) return null
  const then = parseTimestamp(iso)
  if (Number.isNaN(then)) return null
  return Math.floor((now - then) / DAY_MS)
}

export interface PostingAge {
  days: number
  stale: boolean
  label: string
}

/**
 * How long ago a job was posted, for a list badge.
 *
 * `staleDays` of 0 or less means "never stale" - the user turned the
 * freshness hint off, so no posting is old. The label is the only
 * formatting this module owns; callers that want a different wording can
 * read `days`.
 */
export function postingAge(
  datePosted: string | null | undefined,
  now: number,
  staleDays: number
): PostingAge | null {
  const raw = daysBetween(datePosted, now)
  if (raw === null) return null
  const days = Math.max(0, raw)
  return {
    days,
    stale: staleDays > 0 && days >= staleDays,
    label: days === 0 ? 'today' : `${days}d ago`
  }
}

/**
 * Where a deadline stands.
 *
 * `days` is days REMAINING for later/soon/today (0 for today), but a
 * positive MAGNITUDE for overdue: "Closed 3d ago" has `days: 3`, not -3.
 * Sorting by urgency therefore has to order by kind (or negate overdue's
 * `days` itself), not by `days` alone.
 */
export type DeadlineState =
  | { kind: 'none' }
  | { kind: 'later' | 'soon' | 'today' | 'overdue'; days: number; label: string }

/** Local midnight of the day containing `ms`, as a timestamp. */
function dayStart(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * Where an application deadline stands relative to `now`.
 *
 * A date-only string is parsed as LOCAL midnight (the spec would read it
 * as UTC), so the answer depends on the calendar date, not the clock time
 * or the machine's offset. Anything unparseable is 'none': there is no
 * deadline to show.
 */
export function deadlineState(deadline: string | null | undefined, now: number): DeadlineState {
  if (!deadline || !Number.isFinite(now)) return { kind: 'none' }
  const trimmed = deadline.trim()
  const parsed = parseTimestamp(DATE_ONLY.test(trimmed) ? `${trimmed}T00:00:00` : trimmed)
  if (Number.isNaN(parsed)) return { kind: 'none' }

  const days = Math.round((dayStart(parsed) - dayStart(now)) / DAY_MS)
  if (days < 0) return { kind: 'overdue', days: -days, label: `Closed ${-days}d ago` }
  if (days === 0) return { kind: 'today', days: 0, label: 'Closes today' }
  if (days <= 7) return { kind: 'soon', days, label: `Closes in ${days}d` }
  return { kind: 'later', days, label: `Closes in ${days}d` }
}
