import { COUNTRY_TO_CURRENCY } from './currency'
import { canonicalizeCountry, regionCountryCode } from './utils'

/**
 * Career intent: the two things the user states about what they want
 * next - the titles they are aiming for and the pay floor below which a
 * role is not worth their time.
 *
 * Pure module: no I/O and no Electron imports, so it is unit-testable
 * and reusable outside the main process. The stored strings are already
 * normalized at the store boundary (`normalizeSalary` in electron/utils.ts
 * annualizes pay, electron/database.ts normalizes settings); this module
 * only interprets them.
 */

const MAX_TARGET_TITLES = 10

/**
 * One title per line or comma; trimmed, deduped case-insensitively
 * (the first spelling wins) and capped at 10. Empty input -> [].
 */
export function parseTargetTitles(raw: string): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  const titles: string[] = []
  for (const piece of raw.split(/[\n,]/)) {
    const title = piece.trim()
    if (!title) continue
    const key = title.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    titles.push(title)
    if (titles.length >= MAX_TARGET_TITLES) break
  }
  return titles
}

export interface AnnualSalaryRange {
  min: number
  max: number
  currency: string | null
}

/**
 * ISO 4217 codes we recognize in a stored salary string. Derived from the
 * country -> currency table so it stays in lockstep with every code the
 * rest of the app can write (USD, CAD, EUR, GBP, JPY, ...).
 */
const ISO_CURRENCY_CODES = new Set(Object.values(COUNTRY_TO_CURRENCY))

interface ParsedSalary extends AnnualSalaryRange {
  /**
   * True when the only currency signal was a bare `$`. The dollar sign is
   * shared by USD, CAD, AUD, HKD and more, so the location may override it
   * in `salaryFloorVerdict`.
   */
  provisionalUsd: boolean
}

/**
 * Currency signal in a salary string. An explicit ISO code is the only
 * unambiguous one and wins over every symbol ("CAD $90,000" is CAD);
 * otherwise a unique symbol (€/£/¥) is trusted, and a bare `$` falls back
 * to a provisional USD.
 *
 * ISO codes are matched uppercase only: the store writes uppercase codes,
 * and a case-insensitive match would read English words like "try" (TRY)
 * or "ron" (RON) as currencies.
 */
function detectSalaryCurrency(raw: string): { currency: string | null; provisionalUsd: boolean } {
  for (const token of raw.match(/\b[A-Z]{3}\b/g) ?? []) {
    if (ISO_CURRENCY_CODES.has(token)) return { currency: token, provisionalUsd: false }
  }
  if (raw.includes('€')) return { currency: 'EUR', provisionalUsd: false }
  if (raw.includes('£')) return { currency: 'GBP', provisionalUsd: false }
  if (raw.includes('¥')) return { currency: 'JPY', provisionalUsd: false }
  if (raw.includes('$')) return { currency: 'USD', provisionalUsd: true }
  return { currency: null, provisionalUsd: false }
}

function parseSalary(salary: string | null | undefined): ParsedSalary | null {
  if (salary == null) return null
  const raw = salary.trim()
  if (!raw) return null

  // Thousands-separated tokens first so "90,000" is one amount, not 90
  // and 000; the bare-digits alternative handles everything else.
  const amounts = [...raw.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)]
    .map(m => parseFloat(m[0].replace(/,/g, '')))
    .filter(n => Number.isFinite(n) && n > 0)
  if (amounts.length === 0) return null

  const { currency, provisionalUsd } = detectSalaryCurrency(raw)
  return {
    min: Math.min(...amounts),
    max: Math.max(...amounts),
    currency,
    provisionalUsd,
  }
}

/**
 * Numbers from a normalized salary string. The store already annualized
 * it (`normalizeSalary` at the write boundary), so this never applies an
 * hours/period multiplier - it only reads the amounts back. One amount
 * means min = max. No positive finite amount -> null.
 *
 * A bare `$` is reported as provisional USD; `salaryFloorVerdict` is where
 * the location can override it (a Toronto posting's `$` is CAD).
 *
 * This is the currency-aware MIN/MAX range, for comparing a posting against
 * the candidate's floor. For the single-number sort key used by table
 * columns, see src/salary.ts `parseSalaryForSort` (first number only).
 */
export function parseAnnualSalaryRange(salary: string | null | undefined): AnnualSalaryRange | null {
  const parsed = parseSalary(salary)
  if (!parsed) return null
  return { min: parsed.min, max: parsed.max, currency: parsed.currency }
}

/**
 * Currency implied by a stored location string.
 *
 * The location contract (electron/utils.ts `formatLocation`) emits
 * "City, REGION, CC" (3+ segments), "City, Country/Region" (2 segments),
 * or a lone country name / code. The disambiguation rule, walking from
 * the end:
 *
 *   1. Last segment is a full country name -> that country ("Toronto,
 *      Canada" typed by hand -> CAD).
 *   2. Last segment is a 2-letter code and there are 3+ segments -> it is
 *      the country code of the "City, REGION, CC" shape ("Toronto, ON,
 *      CA" -> CAD), never a region.
 *   3. Last segment is a 2-letter code and there are exactly 2 segments ->
 *      region first ("San Francisco, CA" -> USD, "Vancouver, BC" -> CAD),
 *      then country for codes that are not regions ("Paris, FR" -> EUR).
 *      Region-first is deliberate - there is no city list to tell
 *      "Toronto, CA" from "Los Angeles, CA" - so a foreign country whose
 *      code collides with a US state reads US: "Berlin, DE" -> USD
 *      (Delaware), "Toronto, CA" -> USD (California).
 *   4. A lone 2-letter segment keeps the country interpretation ("CA" ->
 *      CAD), because a region code only makes sense after a city.
 *   5. If the last segment resolves to nothing, scan earlier segments for
 *      a full country name ("Toronto, Ontario, Canada, Remote" -> CAD).
 *
 * No match -> null; callers never gate on a guess.
 */
function currencyFromLocation(location: string | null | undefined): string | null {
  if (!location) return null
  // `;` joins multiple locations ("Vancouver, CA; Toronto, ON"). Only the
  // last segment's currency is used - a deliberate simplification, since
  // one verdict can only compare against one currency anyway.
  const segments = location.split(/[,;]/).map(s => s.trim()).filter(Boolean)
  if (segments.length === 0) return null

  const last = segments[segments.length - 1]
  const upper = last.toUpperCase()
  const isTwoLetter = /^[A-Z]{2}$/.test(upper)

  if (!isTwoLetter) {
    const country = canonicalizeCountry(last)
    const currency = country ? COUNTRY_TO_CURRENCY[country] : undefined
    if (currency) return currency
  } else if (segments.length === 1) {
    const currency = COUNTRY_TO_CURRENCY[upper]
    if (currency) return currency
  } else if (segments.length === 2) {
    // Region first: see the collision trade-off in the docstring.
    const regionCountry = regionCountryCode(upper)
    if (regionCountry) {
      const currency = COUNTRY_TO_CURRENCY[regionCountry]
      if (currency) return currency
    }
    const currency = COUNTRY_TO_CURRENCY[upper]
    if (currency) return currency
  } else {
    const currency = COUNTRY_TO_CURRENCY[upper]
    if (currency) return currency
  }

  // The last segment did not resolve - look for a full country name
  // earlier in the string. Skip 2-letter tokens: canonicalizeCountry
  // passes any of them through unchanged, which is exactly the
  // region-as-country trap this function exists to avoid.
  for (let i = segments.length - 2; i >= 0; i--) {
    const segment = segments[i]
    if (/^[A-Za-z]{2}$/.test(segment)) continue
    const country = canonicalizeCountry(segment)
    const currency = country ? COUNTRY_TO_CURRENCY[country] : undefined
    if (currency) return currency
  }
  return null
}

export type SalaryFloorVerdict = 'meets' | 'below' | 'unknown' | 'currency-mismatch'

/**
 * Judge a posting's salary against the user's floor.
 *
 * Only an explicit 'below' ever gates: the TOP of the range must be under
 * the floor, because a range straddling it might still pay enough. A
 * missing salary, an unknown currency and a currency mismatch all return
 * a non-gating verdict - this app has no FX conversion (electron/currency.ts
 * is only a country -> code table), so comparing numbers across currencies
 * would be a lie.
 *
 * Caller contract: `floorCurrency` must already be the resolved ISO 4217
 * code (settings store '' when the user has not chosen one - resolve it to
 * their country's currency first). An empty code returns 'unknown': a
 * caller that forgot to resolve it must never produce a silently dead gate.
 */
export function salaryFloorVerdict(
  salary: string | null | undefined,
  floor: number,
  floorCurrency: string,
  location?: string | null
): SalaryFloorVerdict {
  if (!Number.isFinite(floor) || floor <= 0) return 'unknown'
  const floorCode = floorCurrency.trim().toUpperCase()
  if (!floorCode) return 'unknown'

  const parsed = parseSalary(salary)
  if (!parsed) return 'unknown'

  const fromLocation = currencyFromLocation(location)
  // A bare `$` is not really a currency - it is USD by default, but a
  // Toronto posting's "$100,000" is CAD. An explicit ISO code or a unique
  // symbol always beats the location.
  const jobCurrency = parsed.provisionalUsd
    ? fromLocation ?? parsed.currency
    : parsed.currency ?? fromLocation
  if (!jobCurrency) return 'unknown'

  if (jobCurrency !== floorCode) return 'currency-mismatch'
  return parsed.max < floor ? 'below' : 'meets'
}

/**
 * The currency the salary floor is stated in: the explicit code when the
 * user set one, else their country's currency, else USD. Callers must
 * resolve this before `salaryFloorVerdict` - an empty code there means
 * "unknown" and never gates.
 */
export function floorCurrencyFor(settings: { salary_currency: string; user_country: string }): string {
  if (settings.salary_currency) return settings.salary_currency
  const country = canonicalizeCountry(settings.user_country || '')
  return (country && COUNTRY_TO_CURRENCY[country]) || 'USD'
}

export interface CareerGoals {
  targetTitles: string[]
  salaryFloor: number
  salaryCurrency: string
}

/**
 * The stored intent in the shape the fit prompt consumes.
 *
 * One helper for every scoring path (scan, queue, background) so they can
 * never disagree about what the user asked for - the scan and the queue
 * score the same job, and a divergent reading of the settings would make
 * the same posting score differently depending on which path saw it.
 */
export function careerGoalsFromSettings(settings: {
  target_titles?: string
  salary_floor?: number
  salary_currency: string
  user_country: string
}): CareerGoals {
  return {
    targetTitles: parseTargetTitles(settings.target_titles ?? ''),
    salaryFloor: settings.salary_floor ?? 0,
    salaryCurrency: floorCurrencyFor(settings)
  }
}
