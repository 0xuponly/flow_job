import { COUNTRY_TO_CURRENCY } from './currency'
import { canonicalizeCountry } from './utils'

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
 */
function detectSalaryCurrency(raw: string): { currency: string | null; provisionalUsd: boolean } {
  for (const token of raw.match(/\b[A-Za-z]{3}\b/g) ?? []) {
    const code = token.toUpperCase()
    if (ISO_CURRENCY_CODES.has(code)) return { currency: code, provisionalUsd: false }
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
 */
export function parseAnnualSalaryRange(salary: string | null | undefined): AnnualSalaryRange | null {
  const parsed = parseSalary(salary)
  if (!parsed) return null
  return { min: parsed.min, max: parsed.max, currency: parsed.currency }
}

/**
 * Currency implied by a stored location string. The location contract
 * (electron/utils.ts `formatLocation`) puts the country last:
 * "City, REGION, CC" or "City, Country". `canonicalizeCountry` only
 * understands one token at a time, so walk the comma segments from the
 * end - the country segment is the one that resolves.
 */
function currencyFromLocation(location: string | null | undefined): string | null {
  if (!location) return null
  const segments = location.split(/[,;]/).map(s => s.trim()).filter(Boolean)
  for (let i = segments.length - 1; i >= 0; i--) {
    const country = canonicalizeCountry(segments[i])
    if (!country) continue
    const currency = COUNTRY_TO_CURRENCY[country]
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
 */
export function salaryFloorVerdict(
  salary: string | null | undefined,
  floor: number,
  floorCurrency: string,
  location?: string | null
): SalaryFloorVerdict {
  if (!Number.isFinite(floor) || floor <= 0) return 'unknown'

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

  const floorCode = floorCurrency.trim().toUpperCase()
  if (jobCurrency !== floorCode) return 'currency-mismatch'
  return parsed.max < floor ? 'below' : 'meets'
}
