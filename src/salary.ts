/**
 * Pull a comparable number out of a salary string for column sorting.
 * The normalizeSalary boundary emits values like "$85,000", "CAD 85,000
 * - 125,000", or "$86,000" (already annual). We strip non-digit chars
 * except for the leading minus (not used here) and return the first
 * integer we find — that's the low end of the range, which is the
 * natural value to sort by. Returns null for "—" / unparseable so the
 * row sorts to the end.
 *
 * This is a SORT KEY, not a salary reading: one number, no currency. For
 * the currency-aware min/max of a stored range, see
 * electron/careerIntent.ts `parseAnnualSalaryRange` (which is not used
 * here because a column sort wants a single comparable scalar).
 */
export function parseSalaryForSort(s: string | null | undefined): number | null {
  if (!s) return null
  const m = s.match(/\$?[\d,]+/)
  if (!m) return null
  const n = parseInt(m[0].replace(/[$,]/g, ''), 10)
  if (!Number.isFinite(n) || n === 0) return null
  return n
}
