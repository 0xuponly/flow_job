import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import Modal from '../components/Modal'
import { LocationAutocomplete } from '../components/LocationAutocomplete'
import { notify } from '../components/Notifications'
import Tooltip from '../components/Tooltip'
import FitOrb from '../components/FitOrb'
import { COUNTRY_TO_CURRENCY, LONG_NAME_TO_COUNTRY } from '../currency'
import { condenseLocation, REMOTE_TOKEN_RE } from '../locations'
import type { CreateJobInput, Job } from '../types'
import { formatJobDate, decodeEntities } from '../utils'
import { importEachUrl, parseJobUrls } from '../jobUrls'
import { errorText } from '../aiErrorSummary'
import { jobContext, reportFailure } from '../notifications/record'

// Lives at module scope so a single ResizeObserver can measure the
// sticky wrapper height across the page's lifetime without re-binding.
let jobsStickyObserver: ResizeObserver | null = null

// Module-scope "have we already toasted this job's fit failure?" record.
// Lives for the lifetime of the renderer process, not the page instance —
// so navigating away from the Job Board and back doesn't re-fire the
// toast for the same failure. Hydrated from the DB on first load (each
// job carries its own `fit_error_toasted` marker) so a still-failing job
// does not re-toast on every app open — only when the error text
// actually changes (or is cleared and re-appears, handled in loadJobs).
// Same for the last toast timestamp, which is checked in the debounce path.
const toastedFitErrors = new Map<number, string | null>()
let lastFitToastAt = 0
import { STATUS_COLORS, STATUS_LABELS } from '../types'
import JobDetail from './JobDetail'

// Decide how a dropdown menu should anchor to its trigger so the menu
// stays inside the viewport. Anchors the menu to the right of the trigger
// when it would clip the right edge, and below the trigger when it would
// clip the bottom edge. Returns inline style (left/right + top/bottom)
// applied on top of the default CSS positioning. Re-measures on resize
// and scroll while the menu is open, so a sticky header that scrolls the
// trigger around the viewport still keeps the menu attached.
function useFilterPlacement(
  triggerRef: React.RefObject<HTMLDivElement>,
  menuRef: React.RefObject<HTMLDivElement>,
  open: boolean
): React.CSSProperties {
  const [pos, setPos] = useState<React.CSSProperties>({})
  useLayoutEffect(() => {
    if (!open) {
      setPos({})
      return
    }
    function measure() {
      const trigger = triggerRef.current
      const menu = menuRef.current
      if (!trigger || !menu) return
      const tr = trigger.getBoundingClientRect()
      const mr = menu.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      // The menu's own width/height is what we need to know. We can use
      // `offsetWidth`/`offsetHeight` (the layout box) which is stable
      // after mount, even when the menu's visual position is at (0,0).
      const mw = menu.offsetWidth || mr.width
      const mh = menu.offsetHeight || mr.height
      const style: React.CSSProperties = { left: 0, top: '100%' }
      // Horizontal: if the default left-anchored menu would extend past
      // the right viewport edge, flip to a right-anchored menu instead.
      if (tr.left + mw > vw - 4) {
        style.left = 'auto'
        style.right = 0
      } else {
        style.left = 0
        style.right = 'auto'
      }
      // Vertical: if a down-anchored menu would extend past the bottom
      // viewport edge, flip to up-anchored. Account for the height of
      // the trigger itself so the menu sits flush above it.
      if (tr.bottom + mh > vh - 4) {
        style.top = 'auto'
        style.bottom = '100%'
      } else {
        style.top = '100%'
        style.bottom = 'auto'
      }
      setPos(style)
    }
    measure()
    // The menu mounts synchronously when `open` flips, but its content
    // can settle a frame later (the first paint of the menu's options
    // happens after the layout effect). One re-measure on the next
    // frame ensures we measure the *rendered* size, not the placeholder.
    const raf = requestAnimationFrame(measure)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [open, triggerRef, menuRef])
  return pos
}

function FilterSelect({ options, selected, onChange, displayMap }: {
  options: string[]
  selected: string[]
  onChange: (v: string[]) => void
  displayMap?: Record<string, string>
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const placement = useFilterPlacement(ref, menuRef, open)

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    if (open) document.addEventListener('click', handleClick)
    return () => document.removeEventListener('click', handleClick)
  }, [open])

  const selSet = useMemo(() => new Set(selected), [selected])
  // Empty selected = no filter active (show all). In the dropdown,
  // treat every option as checked so the user can unselect the ones
  // they don't want instead of having to manually check everything.
  const allSelected = selSet.size === 0
  const label = allSelected ? '—' : `(${selected.length})`

  return (
    <div className="filter-dropdown" ref={ref}>
      <button className="filter-dropdown-btn" onClick={() => setOpen(!open)}>
        {label}
        <span className="filter-arrow">{open ? '▲' : '▼'}</span>
        {!allSelected && (
          <span className="filter-clear" onClick={(e) => { e.stopPropagation(); onChange([]) }}>✕</span>
        )}
      </button>
      {open && (
        <div className="filter-menu" ref={menuRef} style={placement}>
          {options.map((opt) => {
            const checked = allSelected || selSet.has(opt)
            return (
              <label key={opt} className="filter-option">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => {
                    // When allSelected (empty array), start from
                    // all options so unchecking actually removes one.
                    const next = allSelected ? new Set(options) : new Set(selSet)
                    if (checked) { next.delete(opt) } else { next.add(opt) }
                    // If every option ends up checked, collapse back
                    // to empty array ("no filter" = show all).
                    const result = next.size === options.length ? [] : [...next]
                    onChange(result)
                  }}
                />
                <span>{displayMap?.[opt] ?? opt}</span>
              </label>
            )
          })}
        </div>
      )}
    </div>
  )
}

export interface DateFilter {
  buckets: string[]
  from: string
  to: string
}

const DATE_BUCKETS = ['Today', 'This Week', 'This Month', 'Last 3 Months', 'Older']
export const EMPTY_DATE_FILTER: DateFilter = { buckets: [], from: '', to: '' }

function isDateFilterActive(f: DateFilter): boolean {
  return f.buckets.length > 0 || !!f.from || !!f.to
}

// Match a job's date against a filter. Null/invalid dates match only when
// no filter is active; otherwise they fall through (treated as "not in any
// bucket" so they don't show up when the user is filtering to a specific
// range). This matches the categorical-filter semantics in this page.
export function matchesDateFilter(iso: string | null | undefined, f: DateFilter): boolean {
  if (!isDateFilterActive(f)) return true
  if (!iso) return false
  const d = new Date(iso)
  if (isNaN(d.getTime())) return false
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const inBucket =
    f.buckets.length === 0 ||
    f.buckets.some((b) => {
      if (b === 'Today') return d >= startOfToday
      if (b === 'This Week') {
        const day = startOfToday.getDay() // 0 = Sun
        const start = new Date(startOfToday)
        start.setDate(start.getDate() - day)
        return d >= start
      }
      if (b === 'This Month') {
        const start = new Date(now.getFullYear(), now.getMonth(), 1)
        return d >= start
      }
      if (b === 'Last 3 Months') {
        const start = new Date(now.getFullYear(), now.getMonth() - 3, 1)
        return d >= start
      }
      if (b === 'Older') {
        const start = new Date(now.getFullYear(), now.getMonth() - 3, 1)
        return d < start
      }
      return false
    })
  if (!inBucket) return false
  if (f.from) {
    const from = new Date(f.from)
    if (!isNaN(from.getTime()) && d < from) return false
  }
  if (f.to) {
    // Inclusive of the whole "to" day: bump to the end of the day.
    const to = new Date(f.to)
    if (!isNaN(to.getTime())) {
      to.setHours(23, 59, 59, 999)
      if (d > to) return false
    }
  }
  return true
}

function DateFilterSelect({ filter, onChange }: {
  filter: DateFilter
  onChange: (v: DateFilter) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const placement = useFilterPlacement(ref, menuRef, open)

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    if (open) document.addEventListener('click', handleClick)
    return () => document.removeEventListener('click', handleClick)
  }, [open])

  const bucketSet = useMemo(() => new Set(filter.buckets), [filter.buckets])
  const active = isDateFilterActive(filter)
  const label = !active
    ? '—'
    : filter.buckets.length > 0 && (filter.from || filter.to)
      ? 'Custom'
      : filter.buckets.length > 0
        ? filter.buckets.join(', ')
        : 'Custom'

  function toggleBucket(b: string) {
    const next = new Set(bucketSet)
    if (next.has(b)) next.delete(b)
    else next.add(b)
    onChange({ ...filter, buckets: [...next] })
  }

  return (
    <div className="filter-dropdown" ref={ref}>
      <button className="filter-dropdown-btn" onClick={() => setOpen(!open)}>
        {label}
        <span className="filter-arrow">{open ? '▲' : '▼'}</span>
        {active && (
          <span
            className="filter-clear"
            onClick={(e) => { e.stopPropagation(); onChange(EMPTY_DATE_FILTER) }}
          >
            ✕
          </span>
        )}
      </button>
      {open && (
        <div className="filter-menu" ref={menuRef} style={{ ...placement, minWidth: 220 }}>
          {DATE_BUCKETS.map((b) => {
            const checked = bucketSet.has(b)
            return (
              <label key={b} className="filter-option">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleBucket(b)}
                />
                <span>{b}</span>
              </label>
            )
          })}
          <div style={{ borderTop: '1px solid var(--border)', marginTop: 4, padding: '8px 12px 4px' }}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>Custom range</div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, marginBottom: 4 }}>
              <span style={{ width: 32 }}>From</span>
              <input
                type="date"
                value={filter.from}
                onChange={(e) => onChange({ ...filter, from: e.target.value })}
                style={{ flex: 1 }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <span style={{ width: 32 }}>To</span>
              <input
                type="date"
                value={filter.to}
                onChange={(e) => onChange({ ...filter, to: e.target.value })}
                style={{ flex: 1 }}
              />
            </label>
          </div>
        </div>
      )}
    </div>
  )
}

function SortableLabel<K extends string>({
  columnKey,
  label,
  sortColumn,
  sortDir,
  onCycle
}: {
  columnKey: K
  label: string
  sortColumn: string | null
  sortDir: 'asc' | 'desc' | null
  onCycle: (key: K) => void
}) {
  const isActive = sortColumn === columnKey
  const icon = isActive ? (sortDir === 'asc' ? '▲' : '▼') : '↕'
  return (
    <span
      onClick={() => onCycle(columnKey)}
      title="Click to sort"
      style={{
        cursor: 'pointer',
        userSelect: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        color: isActive ? 'var(--text)' : 'var(--text-muted)'
      }}
    >
      {label}
      <span style={{ fontSize: 10, opacity: isActive ? 1 : 0.5 }}>{icon}</span>
    </span>
  )
}

const EMPTY_FORM: CreateJobInput = {
  title: '',
  company: '',
  location: '',
  url: '',
  description: '',
  salary_range: '',
  source: '',
  notes: ''
}

/**
 * A stored salary_range of "$0" (or any pure-zero value) is a real
 * signal — the source said it pays nothing — but it's not useful in
 * the Job Board. Treat it as missing so the row shows "—", sorts to
 * the end, and is hidden by an active salary filter. parseAmount
 * would parse "0" to 0; we explicitly collapse that to null.
 */

const ISO_CURRENCY_RE = /\b(USD|CAD|EUR|GBP|AUD|NZD|JPY)\b/i
const SYMBOL_TO_CURRENCY: Record<string, string> = { '$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY' }
// Range separators seen in stored salary strings: ASCII hyphen-minus,
// en-dash, em-dash, or the word "to". Wrap in a single capture so we
// can split and rejoin without losing the original separator.
const RANGE_SEP_RE = /\s*(-|–|—|to)\s*/i

/**
 * Condense a single dollar amount to "k" / "M" form. Rounds to the
 * nearest 1k / 0.1M, drops trailing zeroes after the decimal, and
 * returns amounts under 1000 unchanged (so we don't show "1k" for
 * $850). Strips any leading currency symbol or whitespace first.
 */
function condenseAmount(token: string): string {
  const cleaned = token.replace(/[$€£¥\s,]/g, '').replace(/k$/i, '000').replace(/m$/i, '000000')
  const n = parseFloat(cleaned)
  if (!Number.isFinite(n) || n < 1000) return token.trim()
  if (n >= 1_000_000) {
    const m = n / 1_000_000
    // Drop ".0" so $1,000,000 → $1M (not $1.0M). Keep one decimal for
    // values like $1.2M, but only if it doesn't end in .0.
    const formatted = m % 1 === 0 ? `${m}M` : `${m.toFixed(1).replace(/\.0$/, '')}M`
    return formatted
  }
  // 1,000 ≤ n < 1,000,000: drop the last three digits → "Nk"
  return `${Math.round(n / 1000)}k`
}

/**
 * Display transform for the Job Board Salary cell. Takes the
 * already-resolved currency code from formatSalaryForDisplay's
 * upstream logic and the raw salary string, and returns a condensed
 * version. We do this as a separate pass from the currency
 * resolution because the two transforms compose cleanly: resolve the
 * code first, then condense the body. Ranges split on the first
 * range separator so we can keep the separator and the second
 * amount's symbol-or-not convention.
 */
function condenseSalaryForDisplay(
  s: string,
  code: string | null
): string {
  const prefix = code ? `${code} ` : ''
  // Strip the prefix currency from the token if it's already there.
  // Stored shape for non-USD/EUR/GBP/JPY (per normalizeSalary) is
  // "CAD 163,000" — the code sits in front of the amount. Without
  // this, condenseAmount sees "CAD 163,000", parseFloat returns NaN
  // (leading letters), the function falls back to the raw token, and
  // we render "CAD CAD 163,000".
  const stripCode = (t: string) =>
    code ? t.replace(new RegExp(`^${code}\\s+`, 'i'), '').trim() : t
  // Already a single amount (no range separator). The stored shape
  // for an annual amount after normalizeSalary is e.g. "$100,000" or
  // "CAD 100,000".
  if (!RANGE_SEP_RE.test(s)) {
    return `${prefix}${condenseAmount(stripCode(s))}`
  }
  // Range: split into the two amounts and the original separator.
  // We split on the first range marker only — ranges in stored data
  // are always two-sided, not three+.
  const m = s.match(RANGE_SEP_RE)
  if (!m) return `${prefix}${condenseAmount(stripCode(s))}`
  const sep = m[1]
  const idx = s.indexOf(m[0])
  const lo = s.slice(0, idx).trim()
  const hi = s.slice(idx + m[0].length).trim()
  // If the high amount already starts with a currency symbol, the
  // low amount's symbol is repeated on the high amount; strip the
  // high's leading symbol so the rendered shape is "$80k - 120k"
  // (not "$80k - $120k") once the prefix is added at the front.
  const hiNoSymbol = hi.replace(/^[$€£¥]\s*/, '').trim()
  return `${prefix}${condenseAmount(stripCode(lo))} ${sep} ${condenseAmount(hiNoSymbol)}`
}

/**
 * Return the ISO currency code in a salary string, or null if there
 * isn't one. We deliberately do NOT recognise the bare "$" symbol
 * here: $ is shared by many dollar currencies (USD, CAD, AUD, NZD,
 * HKD, SGD, ...), so a bare "$" is genuinely ambiguous. The caller
 * should treat an ISO-less string as "no code in the salary" and
 * fall back to the job's location to disambiguate.
 */
function isoCurrencyFromSalary(s: string | null | undefined): string | null {
  if (!s) return null
  const iso = s.match(ISO_CURRENCY_RE)
  return iso ? iso[1].toUpperCase() : null
}

/**
 * Pull a currency code out of a job's stored location string. The
 * location contract is: every non-null stored value either is a
 * remote token, or ends in a 2-letter country code (written by
 * electron/utils.ts formatLocation). The last comma-segment is the
 * country code; we look it up in the shared COUNTRY_TO_CURRENCY
 * table from src/currency.ts.
 *
 * Stored locations that are a bare full country name ("Canada",
 * "United States", "United Kingdom") survive in the store as the
 * user typed them — the writer's 1-part branch returns null for
 * these (no city to anchor to, no defaultCountry), so the user
 * explicitly opted to keep the long form rather than see "Canada, CA"
 * in the Location column. To pick the right currency for a $-salaried
 * job from those countries, the decider falls back to the long-name
 * map and chains through COUNTRY_TO_CURRENCY. The stored value is
 * not touched — only the display path uses the long-name lookup.
 */
function currencyFromLocation(location: string | null | undefined): string | null {
  if (!location) return null
  if (REMOTE_TOKEN_RE.test(location.trim())) return null
  const last = location.split(',').pop()?.trim().toUpperCase()
  if (!last) return null
  // Fast path: 2-letter ISO country code that maps directly to a
  // currency (most common case, includes the v3-contract shape
  // "City, REGION, CC").
  if (/^[A-Z]{2}$/.test(last)) {
    const direct = COUNTRY_TO_CURRENCY[last]
    if (direct) return direct
    // Fall through — a stored "UK" or "USA" that wasn't a 2-letter
    // code in the currency table may still resolve via the long-name
    // map below. 2-letter codes like "GB" still hit the fast path
    // and short-circuit.
  }
  // Long-name fallback: rows like "Canada" or "United States" where
  // the last segment is a full country name rather than a 2-letter
  // code. The stored value is left as the user typed it (we don't
  // rewrite the row to "Canada, CA"); only the display-time
  // currency lookup uses the long-name map.
  const cc = longNameLookup(last)
  if (cc) return COUNTRY_TO_CURRENCY[cc] ?? null
  return null
}

// Case-insensitive view of LONG_NAME_TO_COUNTRY, built lazily so
// the per-row cost is a single Map.get(). Stored at module scope
// because the table is process-stable and we want every job in the
// list to share the same instance (avoiding N re-allocations of
// the upper-cased key set on a 1000-row list).
let longNameLookupCache: Map<string, string> | null = null
function longNameLookup(lastUpper: string): string | null {
  if (!longNameLookupCache) {
    longNameLookupCache = new Map()
    for (const [k, v] of Object.entries(LONG_NAME_TO_COUNTRY)) {
      longNameLookupCache.set(k.toUpperCase(), v)
    }
  }
  return longNameLookupCache.get(lastUpper) ?? null
}

/**
 * Render a stored salary_range for the Job Board Salary cell. Tries
 * three sources in order:
 *   1. The salary string itself, looking for an unambiguous 3-letter
 *      ISO code (CAD 90,000 - 129,000). If present, use it directly.
 *   2. The job's location country code (Vancouver, CA → CA → CAD).
 *      The location's last comma-segment is always a 2-letter country
 *      code (per the formatLocation contract). This handles symbol-only
 *      values like "$100,000" posted from Canada, which would otherwise
 *      be mis-labelled USD.
 *   3. The salary's own currency symbol ($/€/£/¥) as a last resort.
 *      This is the case the location table doesn't cover (a $ salary
 *      from a country not in COUNTRY_TO_CURRENCY, or no location
 *      available). It still mis-labels symbol-only dollars as USD,
 *      but that's the inherent ambiguity of a bare $; we err on
 *      showing *some* code rather than none.
 *   4. No prefix at all if none of the above matched.
 */
function formatSalaryForDisplay(
  s: string | null | undefined,
  job: { salary_range?: string | null; location?: string | null }
): string {
  if (!s) return ''
  // 1. Unambiguous ISO code in the salary string.
  const iso = isoCurrencyFromSalary(s)
  if (iso) return condenseSalaryForDisplay(s, iso)
  // 2. Job location's country code.
  const fromLocation = currencyFromLocation(job.location)
  if (fromLocation) return condenseSalaryForDisplay(s, fromLocation)
  // 3. Symbol in the salary string (last resort; ambiguous for $).
  for (const [sym, code] of Object.entries(SYMBOL_TO_CURRENCY)) {
    if (s.includes(sym)) return condenseSalaryForDisplay(s, code)
  }
  // 4. No code found — condense without a prefix.
  return condenseSalaryForDisplay(s, null)
}

function hasMeaningfulSalary(s: string | null | undefined): boolean {
  if (!s) return false
  const n = parseSalaryForSort(s)
  return n != null && n > 0
}

// Higher minimum salary first when the primary key ties. Always DESC
// regardless of the user's column direction — equal values fall back
// to the same canonical order, so flipping the sort doesn't flip the
// tiebreak. Nulls (no salary) sort after everything that has one.
function salaryTiebreak(a: Job, b: Job): number {
  const av = parseSalaryForSort(a.salary_range)
  const bv = parseSalaryForSort(b.salary_range)
  if (av == null && bv == null) return 0
  if (av == null) return 1
  if (bv == null) return -1
  return bv - av
}

/**
 * Pull a comparable number out of a salary string for column sorting.
 * The normalizeSalary boundary emits values like "$85,000", "CAD 85,000
 * - 125,000", or "$86,000" (already annual). We strip non-digit chars
 * except for the leading minus (not used here) and return the first
 * integer we find — that's the low end of the range, which is the
 * natural value to sort by. Returns null for "—" / unparseable so the
 * row sorts to the end.
 */
function parseSalaryForSort(s: string | null | undefined): number | null {
  if (!s) return null
  const m = s.match(/\$?[\d,]+/)
  if (!m) return null
  const n = parseInt(m[0].replace(/[$,]/g, ''), 10)
  if (!Number.isFinite(n) || n === 0) return null
  return n
}

export interface SalaryFilter {
  min: string  // user-typed string; empty = no lower bound
  max: string  // user-typed string; empty = no upper bound
}

export const EMPTY_SALARY_FILTER: SalaryFilter = { min: '', max: '' }

function isSalaryFilterActive(f: SalaryFilter): boolean {
  return !!f.min || !!f.max
}

/**
 * Match a job's salary against the active min/max filter. The filter
 * is annual-CAD-equivalent, and we compare against the LOW end of the
 * range (via parseSalaryForSort) — that's the most useful for
 * "show me jobs paying at least $X". Rows with no salary are hidden
 * when the filter is active, matching the date filter's semantics.
 */
export function matchesSalaryFilter(salary: string | null | undefined, f: SalaryFilter): boolean {
  if (!isSalaryFilterActive(f)) return true
  const n = parseSalaryForSort(salary)
  if (n == null) return false
  if (f.min) {
    const lo = parseInt(f.min.replace(/[$,]/g, ''), 10)
    if (Number.isFinite(lo) && n < lo) return false
  }
  if (f.max) {
    const hi = parseInt(f.max.replace(/[$,]/g, ''), 10)
    if (Number.isFinite(hi) && n > hi) return false
  }
  return true
}

function SalaryFilterSelect({ filter, onChange }: {
  filter: SalaryFilter
  onChange: (v: SalaryFilter) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const placement = useFilterPlacement(ref, menuRef, open)

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    if (open) document.addEventListener('click', handleClick)
    return () => document.removeEventListener('click', handleClick)
  }, [open])

  const active = isSalaryFilterActive(filter)
  const fmt = (s: string) => {
    const n = parseInt(s, 10)
    return Number.isFinite(n) ? n.toLocaleString() : s
  }
  const displayLabel = !active
    ? '—'
    : `${filter.min ? `$${fmt(filter.min)}+` : ''}${filter.min && filter.max ? ' – ' : ''}${filter.max ? `≤ $${fmt(filter.max)}` : ''}`

  return (
    <div className="filter-dropdown" ref={ref}>
      <button className="filter-dropdown-btn" onClick={() => setOpen(!open)}>
        {displayLabel}
        <span className="filter-arrow">{open ? '▲' : '▼'}</span>
        {active && (
          <span
            className="filter-clear"
            onClick={(e) => { e.stopPropagation(); onChange(EMPTY_SALARY_FILTER) }}
          >
            ✕
          </span>
        )}
      </button>
      {open && (
        <div className="filter-menu" ref={menuRef} style={{ ...placement, minWidth: 220, padding: '8px 12px' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
            Filter by annual salary (low end of range, in thousands)
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, marginBottom: 6 }}>
            Min
            <input
              type="number"
              min="0"
              step="1000"
              placeholder="e.g. 80000"
              value={filter.min}
              onChange={(e) => onChange({ ...filter, min: e.target.value })}
              style={{ flex: 1 }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            Max
            <input
              type="number"
              min="0"
              step="1000"
              placeholder="e.g. 150000"
              value={filter.max}
              onChange={(e) => onChange({ ...filter, max: e.target.value })}
              style={{ flex: 1 }}
            />
          </label>
        </div>
      )}
    </div>
  )
}

// Deduplicate jobs that share the same URL (normalized) or the same
// company+title+location triple. Defends against rows that slipped past
// the DB-level dedupe (e.g. before the scan-path fix landed, or rows
// imported via manual add). Keeps the first occurrence.
function dedupeJobs(jobs: Job[]): Job[] {
  const seenUrl = new Set<string>()
  const seenKey = new Set<string>()
  return jobs.filter((j) => {
    if (j.url) {
      try {
        const u = new URL(j.url)
        // Most sites use the hash only for in-page anchors ("#apply",
        // "#section-2") — those aren't job identities, so we strip them.
        // But hash-routed SPAs (e.g. WorkBC stores the jobId in
        // `#/job-details/{id}`) put the job identity IN the hash, so two
        // different jobs share the same path and only differ by fragment.
        // Keep the hash when it looks like a path (`#/foo/bar/...` or
        // starts with `/` after the `#`).
        const hashLooksLikePath = u.hash.startsWith('#/') || u.hash.startsWith('/')
        const hashPart = hashLooksLikePath ? u.hash.toLowerCase() : ''
        const k = `${u.protocol}//${u.host}${u.pathname.replace(/\/$/, '')}${u.search}${hashPart}`.toLowerCase()
        if (seenUrl.has(k)) return false
        seenUrl.add(k)
      } catch {
        // fall through to company+title match
      }
    }
    const c = j.company?.trim().toLowerCase() ?? ''
    const t = j.title?.trim().toLowerCase() ?? ''
    const l = j.location?.trim().toLowerCase() ?? ''
    const ck = `${c}::${t}::${l}`
    if (seenKey.has(ck)) return false
    seenKey.add(ck)
    return true
  })
}

export default function JobsPage() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [search, setSearch] = useState('')
  const [showAddLink, setShowAddLink] = useState(false)
  const [showAddManual, setShowAddManual] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')
  const [linkError, setLinkError] = useState('')
  const [importing, setImporting] = useState(false)
  // Progress while a batch is importing, so "Fetching..." can say which
  // URL of how many is in flight. Null when nothing is running.
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null)
  const [form, setForm] = useState<CreateJobInput>(EMPTY_FORM)
  const [selectedJob, setSelectedJob] = useState<Job | null>(null)
  const [saving, setSaving] = useState(false)
  const [filterCompany, setFilterCompany] = useState<string[]>([])
  const [filterTitle, setFilterTitle] = useState<string[]>([])
  const [filterLocation, setFilterLocation] = useState<string[]>([])
  const [filterStatus, setFilterStatus] = useState<string[]>([])
  const [filterSalary, setFilterSalary] = useState<SalaryFilter>(EMPTY_SALARY_FILTER)
  const [filterFit, setFilterFit] = useState<string[]>([])
  const [filterDatePosted, setFilterDatePosted] = useState<DateFilter>(EMPTY_DATE_FILTER)
  const [filterDateUpdated, setFilterDateUpdated] = useState<DateFilter>(EMPTY_DATE_FILTER)
  // Sort: null = default behavior (score DESC, nulls last). A column click
  // cycles default → asc → desc → default. Only one column is sorted at a
  // time; clicking a different column resets the previous one to default.
  type SortColumn = 'fit' | 'company' | 'title' | 'location' | 'status' | 'date_posted' | 'last_updated' | 'salary_range'
  const [sortColumn, setSortColumn] = useState<SortColumn | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc' | null>(null)

  function cycleSort(col: SortColumn) {
    if (sortColumn !== col) {
      setSortColumn(col)
      setSortDir('asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
    } else {
      // was 'desc' or null — return to default
      setSortColumn(null)
      setSortDir(null)
    }
  }
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  // Per-job optimistic "tailoring..." flag (Task 3 Quick Apply).
  // Mirrors `feedback-button-optimistic-state` — a per-job Set keyed
  // by jobId so a row that has been queued can show "Tailoring…"
  // while the queue runs without blocking the rest of the table.
  // Cleared when the job's `tailor_generated_at` lands in the next
  // loadJobs sync.
  const [tailoringIds, setTailoringIds] = useState<Set<number>>(new Set())
  // Jobs that already have BOTH a CV and a cover letter. Quick Apply is a
  // request to generate that pair, so it is greyed out where the pair
  // already exists. Read once per load from the document store (one IPC
  // call for every job) rather than per row.
  const [jobsWithAllDocs, setJobsWithAllDocs] = useState<Set<number>>(new Set())
  const [settings, setSettings] = useState<{ base_cv?: string } | null>(null)
  const linkInputRef = useRef<HTMLInputElement>(null)

  // Six-bucket fit grade that mirrors the main-process matchGradeFor
  // thresholds in electron/matchGrade.ts. Unscored jobs (score == null)
  // collapse to the em-dash bucket so the user can filter them in/out
  // alongside the letter grades.
  const fitLabel = (s: number | null): string => {
    if (s == null) return '—'
    if (s >= 0.9) return 'S'
    if (s >= 0.75) return 'A'
    if (s >= 0.6) return 'B'
    if (s >= 0.45) return 'C'
    if (s >= 0.3) return 'D'
    return 'F'
  }

  const filterOptions = useMemo(() => {
    const companies = new Set<string>()
    const titles = new Set<string>()
    const locations = new Set<string>()
    const statuses = new Set<string>()
    const fits = new Set<string>()
    for (const j of jobs) {
      companies.add(j.company)
      titles.add(j.title)
      // condenseLocation so long-form (e.g. "Vancouver, British Columbia,
      // Canada") and short-form stored values dedupe to a single filter chip
      locations.add(condenseLocation(j.location || '—'))
      statuses.add(j.status)
      fits.add(fitLabel(j.score))
    }
    // Canonical order for the Fit filter menu. Always shown as
    // S → A → B → C → D → F → — regardless of which buckets are
    // populated by the current job list, so the user gets a stable
    // mental model and can predict which checkboxes to click. The
    // order is a true constant — declared inside the memo so the
    // dep array stays honest (no new identity per render).
    const FIT_GRADE_ORDER = ['S', 'A', 'B', 'C', 'D', 'F', '—'] as const
    return {
      companies: [...companies].sort(),
      titles: [...titles].sort(),
      locations: [...locations].sort(),
      statuses: [...statuses].sort(),
      // Keep the canonical S A B C D F — order so the menu is stable.
      // If a bucket has zero rows, the option is still shown — leaving
      // it absent would make the filter feel broken when the user
      // scrolled the grade boundaries.
      fits: FIT_GRADE_ORDER.filter((g) => fits.has(g))
    }
  }, [jobs])

  // The deduped `jobs` state is the only list the user sees — the
  // store-level auto-dedupe in loadJobs() keeps the pre-dedupe view
  // in sync, so there's no "Show all" toggle to render here.

  const filteredJobs = useMemo(() => {
    const rows = jobs.filter((j) => {
      if (filterCompany.length && !filterCompany.includes(j.company)) return false
      if (filterTitle.length && !filterTitle.includes(j.title)) return false
      if (filterLocation.length && !filterLocation.includes(condenseLocation(j.location || '—'))) return false
      if (filterStatus.length && !filterStatus.includes(j.status)) return false
      if (!matchesSalaryFilter(j.salary_range, filterSalary)) return false
      if (filterFit.length && !filterFit.includes(fitLabel(j.score))) return false
      if (!matchesDateFilter(j.date_posted, filterDatePosted)) return false
      if (!matchesDateFilter(j.last_updated, filterDateUpdated)) return false
      return true
    })
    // Default behavior: score DESC, with null scores at the end. When the
    // user clicks a column header we use that column instead.
    const valueFor = (j: Job): number | string | null => {
      switch (sortColumn) {
        case 'fit': return j.score ?? null
        case 'company': return j.company
        case 'title': return j.title
        case 'location': return j.location ?? null
        case 'status': return j.status
        case 'salary_range': return parseSalaryForSort(j.salary_range)
        case 'date_posted': return j.date_posted ?? null
        case 'last_updated': return j.last_updated ?? null
        default: return null
      }
    }
    if (sortColumn && sortDir) {
      const dir = sortDir === 'asc' ? 1 : -1
      return [...rows].sort((a, b) => {
        const av = valueFor(a)
        const bv = valueFor(b)
        // Nulls always last regardless of direction.
        if (av == null && bv == null) return salaryTiebreak(a, b)
        if (av == null) return 1
        if (bv == null) return -1
        let primary = 0
        if (typeof av === 'number' && typeof bv === 'number') {
          primary = (av - bv) * dir
        } else {
          primary = String(av).localeCompare(String(bv)) * dir
        }
        return primary !== 0 ? primary : salaryTiebreak(a, b)
      })
    }
    return rows.sort((a, b) => {
      const primary = (b.score ?? -1) - (a.score ?? -1)
      return primary !== 0 ? primary : salaryTiebreak(a, b)
    })
  },
    [jobs, filterCompany, filterTitle, filterLocation, filterStatus, filterSalary, filterFit, filterDatePosted, filterDateUpdated, sortColumn, sortDir])

  const allFilteredSelected = useMemo(
    () => filteredJobs.length > 0 && filteredJobs.every((j) => selectedIds.has(j.id)),
    [filteredJobs, selectedIds]
  )

  function toggleSelect(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) { next.delete(id) } else { next.add(id) }
      return next
    })
  }

  function toggleSelectAll() {
    if (allFilteredSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(filteredJobs.map((j) => j.id)))
    }
  }

  async   function handleBatchDelete() {
    const count = selectedIds.size
    if (!confirm(`Delete ${count} job${count === 1 ? '' : 's'} and all related data?`)) return
    // Single IPC: deletes all selected jobs atomically in main and
    // writes the store once. The previous per-id loop was slow for
    // large selections and each per-id loadStore/persistStore round
    // could interleave with other writers, occasionally leaving the
    // store half-deleted after a restart.
    const ids = Array.from(selectedIds)
    const result = await api.deleteJobs(ids)
    // Re-fetch from the DB rather than applying an optimistic filter.
    // This guarantees the table shows the actual persisted state, so
    // any job the DB still has (e.g. if a concurrent writer re-added
    // it) is visible to the user immediately rather than hidden until
    // the next refresh.
    const data = await (search ? api.searchJobs(search) : api.listJobs())
    setJobs(dedupeJobs(data))
    setSelectedIds(new Set())
    if (selectedJob && ids.includes(selectedJob.id)) setSelectedJob(null)
    // Surface what actually got deleted vs. what was requested so the
    // user can spot the partial-deletion case immediately rather than
    // wondering why some selected jobs are still in the table.
    if (result.stillPresentAfterFilter.length > 0) {
      reportFailure({
        source: 'app',
        message: `Bug: ${result.stillPresentAfterFilter.length} IDs (${result.stillPresentAfterFilter.join(', ')}) survived the filter — these jobs were not removed from the store.`,
        ttl: 15000,
      })
    } else if (result.missingFromStore.length > 0) {
      // A partial delete: the user asked for N rows to go and some of them
      // did not, and the table reloads immediately afterwards so the toast
      // is the only place that ever said so.
      reportFailure({
        source: 'app',
        message: `Deleted ${result.deleted} of ${result.requested} jobs. ${result.missingFromStore.length} IDs were not in the database (likely stale selection from a previous session).`,
        type: 'warning',
        ttl: 12000,
      })
    } else if (result.deleted < result.requested) {
      notify(`Deleted ${result.deleted} of ${result.requested} jobs.`, 'info', 8000)
    }
  }

  async function handleDeleteLowFit() {
    const lowFit = jobs.filter((j) => j.score != null && j.score < 0.3)
    if (!lowFit.length) return
    if (!confirm(`Delete ${lowFit.length} Low Fit job${lowFit.length === 1 ? '' : 's'}?`)) return
    for (const j of lowFit) {
      await api.deleteJob(j.id)
    }
    setJobs((prev) => prev.filter((j) => j.score == null || j.score >= 0.3))
    if (selectedJob && selectedJob.score != null && selectedJob.score < 0.3) setSelectedJob(null)
  }

  useEffect(() => {
    loadJobs()
    api.backfillJobDates().then((count) => {
      if (count > 0) loadJobs()
    })
  }, [])

  useEffect(() => {
    if (showAddLink) {
      setLinkUrl('')
      setLinkError('')
      setTimeout(() => linkInputRef.current?.focus(), 50)
    }
  }, [showAddLink])

  // Ref + height measurement for the sticky header region. The wrapper
  // height is needed as the `top` offset for the sticky table header, so
  // the two stack correctly without overlapping. Measured via
  // ResizeObserver to handle font-size changes, toolbar button toggles,
  // window resize, etc. The value is exposed as a CSS custom property
  // on the page root so the table header cells can pick it up.
  // useLayoutEffect (not useEffect) so the offset is set before the
  // browser paints the first frame — otherwise the th cells would
  // briefly pin to 0px and overlap the wrapper for one frame, and on
  // a fast scroll that overlap is visible to the user. The ResizeObserver
  // attached inside the effect handles later dynamic changes (toolbar
  // buttons appearing, batch-op buttons toggling, etc.).
  const stickyRef = useRef<HTMLDivElement>(null)
  // Track the table-view state separately so the sticky-offset effect
  // re-runs on the null→job→null transition. The wrapper is only
  // mounted in the table view, so this boolean flips exactly when the
  // wrapper mounts or unmounts within the lifetime of this component.
  // (jobs.length > 0 is not a sufficient dep: it stays true throughout
  // the detail visit, so the effect would not re-run on back-nav and
  // the ResizeObserver would stay attached to the old, detached node.)
  const isTableView = selectedJob == null
  useLayoutEffect(() => {
    if (!stickyRef.current) return
    const el = stickyRef.current
    const setOffset = () => {
      const h = el.getBoundingClientRect().height
      document.documentElement.style.setProperty('--jobs-sticky-offset', `${h}px`)
    }
    setOffset()
    jobsStickyObserver = new ResizeObserver(setOffset)
    jobsStickyObserver.observe(el)
    return () => {
      jobsStickyObserver?.disconnect()
      jobsStickyObserver = null
    }
  }, [isTableView])

  function cleanJob(j: Job): Job {
    return {
      ...j,
      company: decodeEntities(j.company),
      title: decodeEntities(j.title)
    }
  }

  // Tracks the last fit_last_error we toasted for each job id so we don't
  // re-fire the same toast on every remount, search change, or background
  // batch-score refresh. The Map persists across renders for the lifetime
  // of this page instance.
  const lastSeenFitErrors = useRef<Map<number, string | null>>(new Map())
  // Latches so the auto-dedupe fires at most once per page mount.
  // Reset by remount; the follow-up loadJobs() call inside the auto-dedup
  // branch re-enters loadJobs but the latch is already true so it won't
  // re-fire on the no-duplicates reload.
  const dedupeAutoRunRef = useRef<boolean>(false)
  // No local `toastedFitErrors` ref or `lastFitToastAt` ref here — both
  // are module-scope above so they survive the page unmounting when the
  // user navigates to another tab and back. The dedupe state should
  // outlive the component instance: a fit failure that was already
  // toasted should not re-fire on remount, only on a real change
  // (different error text, or cleared then re-appeared).
  const FIT_TOAST_DEBOUNCE_MS = 5000

  // The single-row additions in handleAddFromLink/handleAddManual
  // prepend into an already deduped list, so they don't need to
  // recompute the hidden count — the count only changes on a full
  // re-fetch (loadJobs / handleBatchDelete), which now runs the
  // auto-dedupe pass.

  async function loadJobs() {
    const before = lastSeenFitErrors.current
    const data = search ? await api.searchJobs(search) : await api.listJobs()

    // Hydrate the in-memory toast record from the DB on first load. Each
    // job carries `fit_error_toasted` = the error string that was last
    // surfaced (or null if the error has cleared since). This is what
    // makes the toast a one-shot per error per app session instead of
    // re-firing on every app open for a still-failing job.
    if (before.size === 0) {
      for (const j of data) {
        if (j.fit_error_toasted != null) {
          toastedFitErrors.set(j.id, j.fit_error_toasted)
        }
      }
    }

    const cleanedForDedup = data.map(cleanJob)
    const dedupedForDisplay = dedupeJobs(cleanedForDedup)
    setJobs(dedupedForDisplay)
    // Which jobs already have both documents, for Quick Apply's disabled
    // state. A read failure leaves the set empty: the button stays
    // enabled, and the queue's own duplicate checks are the backstop -
    // never block the action on a decoration.
    try {
      const docs = await api.listDocuments()
      const typesByJob = new Map<number, Set<string>>()
      for (const d of docs) {
        if (d.job_id == null) continue
        const types = typesByJob.get(d.job_id) ?? new Set<string>()
        types.add(d.type)
        typesByJob.set(d.job_id, types)
      }
      setJobsWithAllDocs(
        new Set(
          [...typesByJob]
            .filter(([, types]) => types.has('cv') && types.has('cover_letter'))
            .map(([id]) => id)
        )
      )
    } catch {
      setJobsWithAllDocs(new Set())
    }
    // Quick Apply (Task 3): clear the per-job optimistic "tailoring..."
    // flag when the next sync shows the job's tailor_generated_at has
    // changed. The store is the source of truth for when the queued
    // task has actually run; matching on the generated_at timestamp is
    // safer than guessing by elapsed wall time.
    setTailoringIds((prev) => {
      if (prev.size === 0) return prev
      const next = new Set<number>()
      for (const id of prev) {
        const fresh = dedupedForDisplay.find((j) => j.id === id)
        if (fresh && fresh.tailor_generated_at != null) continue
        if (fresh && fresh.tailor_last_error != null) continue
        next.add(id)
      }
      return next
    })
    // Auto-dedupe: if the just-loaded list had hidden duplicates, drop
    // them in the store and reload. Latched per mount so the follow-up
    // loadJobs() (which re-enters this code with no duplicates) does
    // not re-fire. A new scan that adds a dupe after a clean mount
    // will still get cleaned on the next visit. Toast the count so the
    // user sees something happened — the manual banner is gone.
    if (!dedupeAutoRunRef.current) {
      const hidden = cleanedForDedup.length - dedupedForDisplay.length
      if (hidden > 0) {
        dedupeAutoRunRef.current = true
        try {
          const result = await api.dedupeJobs()
          notify(
            `Removed ${result.removedIds.length} duplicate job${result.removedIds.length === 1 ? '' : 's'}.`,
            'success'
          )
          await loadJobs()
        } catch (err) {
          reportFailure({
            source: 'app',
            message: `Auto-dedup failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
            fullMessage: errorText(err),
            ttl: 12000,
          })
        }
      }
    }
    // Surface fit-level assessment failures that appeared since last load.
    // "New" = currently failing AND (never toasted this session, OR the
    // error text differs from what we last toasted, OR the error was
    // cleared since we toasted it and has now re-appeared). The same
    // failure persisting across loads/polls/remounts does NOT re-fire.
    const newlyFailing = data.filter((j) => {
      if (!j.fit_last_error) return false
      const prev = before.get(j.id)
      if (prev === j.fit_last_error) return false
      const lastToasted = toastedFitErrors.get(j.id)
      // lastToasted === undefined → never toasted this session
      // lastToasted === j.fit_last_error → already toasted, same text
      // lastToasted === null → toasted, error was cleared since, now back
      if (lastToasted === j.fit_last_error) return false
      return true
    })
    if (newlyFailing.length > 0) {
      // Build a short one-line summary of the most common error so the user
      // knows what went wrong without staring at a wall of HTTP error text.
      const summaries = newlyFailing.map((j) => {
        const raw = (j.fit_last_error ?? '').split(/[.\n]/)[0].trim()
        return raw || 'Unknown error'
      })
      const counts = new Map<string, number>()
      for (const s of summaries) counts.set(s, (counts.get(s) ?? 0) + 1)
      const [topReason, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
      // Strip trailing punctuation (the source error often ends in ':' or ',')
      // so we can attach a single, consistent period at the end of the toast.
      const cleanedReason = topReason.replace(/[,:;.\s]+$/, '')
      const reason = topCount === newlyFailing.length
        ? cleanedReason
        : `${cleanedReason} (and ${newlyFailing.length - topCount} similar)`
      const message = `Fit assessment failed for ${newlyFailing.length} job${newlyFailing.length > 1 ? 's' : ''}. ${reason}.`
      // Debounce: concurrent loadJobs() calls (mount + search-debounce)
      // can all see the same freshly-failed set. Only the last one to
      // fire within the window gets to toast; older queued callers bail
      // because their captured failing set is now stale (covered by a
      // later call) or their message matches a recent toast.
      const myFailingIds = new Set(newlyFailing.map((j) => j.id))
      const now = Date.now()
      const wait = Math.max(0, FIT_TOAST_DEBOUNCE_MS - (now - lastFitToastAt))
      setTimeout(() => {
        // If a newer loadJobs has already fired the toast in the meantime,
        // skip — its failing set subsumes ours or matches.
        if (lastFitToastAt > now) return
        // Re-check the live snapshot: if my failing jobs no longer match
        // what's currently failing, a later call will handle it (or has
        // already done so).
        const current = lastSeenFitErrors.current
        const stillFailingSame = [...myFailingIds].every((id) => current.get(id) != null)
        if (!stillFailingSame) return
        // Re-check session toast record: a toast that fired in the debounce
        // window for an overlapping failing set should not double-fire.
        const anyAlreadyToasted = [...myFailingIds].some((id) => {
          const t = toastedFitErrors.get(id)
          return t != null && t === current.get(id)
        })
        if (anyAlreadyToasted) return
        lastFitToastAt = Date.now()
        // Mark each job we toasted with the error text that was shown, so
        // future loads of the same failure do not re-fire. If the error
        // later clears, we update the entry to null (a re-occurrence of a
        // non-null error will then re-arm via the text-change path).
        for (const j of data) {
          if (myFailingIds.has(j.id)) {
            const text = j.fit_last_error ?? null
            toastedFitErrors.set(j.id, text)
            // Persist to DB so the toast does not re-fire on the next app
            // open. Fire-and-forget; the in-memory record is what gates
            // the current session's toasts.
            void api.updateJob(j.id, { fit_error_toasted: text })
          }
        }
        notify(message, 'error', 12000)
        // One toast for the aggregate, one record per job underneath it.
        // The toast says "3 jobs" and names the common reason; only the
        // records can say WHICH three and what each one actually
        // returned, and the group collapses them back to the one line the
        // toast already gave. Gated by exactly the checks above, so a
        // failure already reported this session is not recorded twice.
        for (const j of newlyFailing) {
          reportFailure({
            source: 'ai',
            message,
            fullMessage: j.fit_last_error ?? message,
            job: jobContext(j),
            ttl: 12000,
          })
        }
      }, wait)
    } else {
      // No new failures this load — clear the debounce so the next time
      // failures appear we fire immediately rather than waiting out a stale
      // window.
      lastFitToastAt = 0
    }
    // Update the snapshot so the next load only toasts on *new* failures.
    // If a job's error cleared (e.g. it fit successfully on a retry), drop it
    // from the snapshot so a future error toasts again.
    const next = new Map<number, string | null>()
    for (const j of data) next.set(j.id, j.fit_last_error ?? null)
    lastSeenFitErrors.current = next
    // Mirror the "cleared" state in the toast record: when a previously
    // failed job no longer has an error, mark its toast entry as null so
    // a later re-occurrence counts as new (text-change re-arm). Jobs that
    // are still failing keep their existing toast record untouched, so the
    // session-scoped no-re-fire rule holds. Persist the cleared marker to
    // DB so a later re-appearance arms correctly on the next app open.
    for (const j of data) {
      if (!j.fit_last_error && toastedFitErrors.has(j.id)) {
        toastedFitErrors.set(j.id, null)
        void api.updateJob(j.id, { fit_error_toasted: null })
      }
    }
  }

  useEffect(() => {
    const timer = setTimeout(loadJobs, 300)
    return () => clearTimeout(timer)
  }, [search])

  // Sidebar refresh button: re-run loadJobs
  useEffect(() => {
    const onRefresh = () => { loadJobs() }
    window.addEventListener('app:refresh', onRefresh)
    return () => window.removeEventListener('app:refresh', onRefresh)
  }, [])

  // Quick Apply (Task 3) needs `base_cv` to gate the row action — the
  // button is disabled when the user hasn't pasted a base CV into
  // Settings yet. Loaded once on mount; the value rarely changes and
  // a stale value just means the button is enabled when it shouldn't
  // be for one render, which the per-row handler still tolerates
  // (the queue processor will fail the doc and surface a toast).
  useEffect(() => {
    let cancelled = false
    api.getSettings().then((s) => { if (!cancelled) setSettings(s) }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Listen for "open this job" requests fired by the fit-recompute
  // toast's onClick. Dispatched from outside this page (via the
  // Notifications component) when the user clicks the
  // "Fit score has been computed for …" toast. The payload is a
  // complete Job so we don't have to wait for a list reload before
  // showing the detail. If the page is on a different tab, the
  // caller is responsible for navigating first (the toast onClick
  // dispatches app:navigate('jobs') before this event).
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ job: Job }>).detail
      if (!detail?.job) return
      setSelectedJob(detail.job)
    }
    window.addEventListener('app:openJobDetail', onOpen)
    return () => window.removeEventListener('app:openJobDetail', onOpen)
  }, [])

  // Background fit-score updates from the main process. After a manual
  // add or import-from-link, the main process kicks off `scoreJobFit`
  // in the background and emits `job:scoreUpdated` with the final row
  // state. Patch the matching row in place so the dot updates without
  // forcing a full list reload.
  useEffect(() => {
    return api.onJobScoreUpdated((updated) => {
      setJobs((prev) => {
        const idx = prev.findIndex((j) => j.id === updated.id)
        if (idx === -1) {
          // New job (just added via the manual modal) — prepend it.
          return [updated, ...prev]
        }
        const next = prev.slice()
        next[idx] = updated
        return next
      })
    })
  }, [])

  // A job was imported from the quick-add mini-window. Reload the list
  // so the user sees the new row when they return to the main window.
  const loadJobsRef = useRef(loadJobs)
  loadJobsRef.current = loadJobs
  useEffect(() => api.onJobImported(() => loadJobsRef.current()), [])

  async function handleImportFromLink() {
    const urls = parseJobUrls(linkUrl)
    if (urls.length === 0) {
      setLinkError('Paste a job posting URL.')
      return
    }
    setImporting(true)
    setLinkError('')
    setImportProgress({ done: 0, total: urls.length })
    // Track whether the user cancelled (or closed) the modal while the
    // imports were in flight. If the main process eventually returns a
    // job even though we asked to cancel, we drop it instead of
    // surfacing it in the list — the user explicitly said they didn't
    // want to wait.
    const cancelled = { current: false }
    const onCancel = () => { cancelled.current = true }
    window.addEventListener('app:import-cancelled', onCancel)
    const added: Job[] = []
    try {
      // Sequential: main keeps one import in flight, so the shared abort
      // controller belongs to whichever URL is current. One bad link does
      // not discard the rest of the paste - its error is collected and
      // the remaining URLs still run.
      const results = await importEachUrl(
        urls,
        async (url) => {
          const { job: rawJob, wasBlacklisted } = await api.importJobFromUrl(url)
          if (cancelled.current) {
            // The user cancelled mid-import. Roll back the just-created
            // job so the table stays in sync.
            await api.deleteJobs([rawJob.id])
            return null
          }
          const job = cleanJob(rawJob)
          if (wasBlacklisted) {
            const ok = confirm(
              'This job was previously deleted. Are you sure you can to add it again?'
            )
            if (!ok) {
              await api.deleteJobs([job.id])
              return null
            }
          }
          return job
        },
        {
          shouldStop: () => cancelled.current,
          onSettled: (result) => {
            setImportProgress((prev) => (prev ? { ...prev, done: prev.done + 1 } : prev))
            if (result.value) {
              added.push(result.value)
              setJobs((prev) => dedupeJobs([result.value!, ...prev]))
            }
          }
        }
      )

      if (cancelled.current) {
        setShowAddLink(false)
        setLinkUrl('')
        return
      }

      const failed = results.filter((r) => r.error)
      if (failed.length === 0) {
        setShowAddLink(false)
        setLinkUrl('')
        // One import keeps the old behavior of opening the new job; a
        // batch leaves the list to show what arrived.
        if (added.length === 1) setSelectedJob(added[0])
        return
      }
      // Keep only what did not import, so a retry is one click away.
      setLinkUrl(failed.map((f) => f.url).join(' '))
      setLinkError(failed.map((f) => `${f.url}: ${f.error}`).join('\n'))
    } finally {
      window.removeEventListener('app:import-cancelled', onCancel)
      setImporting(false)
      setImportProgress(null)
    }
  }

  function handleLinkKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !importing) {
      e.preventDefault()
      handleImportFromLink()
    }
  }

  function isValidUrl(s: string): boolean {
    try {
      const u = new URL(s)
      return u.protocol === 'http:' || u.protocol === 'https:'
    } catch {
      return false
    }
  }

  async function handleCreateManual() {
    if (!form.title || !form.company || !form.url || !form.description) return
    if (!isValidUrl(form.url)) return
    setSaving(true)
    try {
      const { job: rawJob, wasBlacklisted } = await api.createJob(form)
      const job = cleanJob(rawJob)
      if (wasBlacklisted) {
        const ok = confirm(
          'This job was previously deleted. Are you sure you can to add it again?'
        )
        if (!ok) {
          // Roll back the just-created row so the table stays in
          // sync. The deleted-jobs blacklist entry is preserved
          // (so the scanner still won't auto-re-add the job).
          await api.deleteJobs([job.id])
          return
        }
      }
      setJobs((prev) => dedupeJobs([job, ...prev]))
      setShowAddManual(false)
      setForm(EMPTY_FORM)
      setSelectedJob(job)
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(id: number) {
    if (!confirm('Delete this job and all related data?')) return
    await api.deleteJob(id)
    setJobs((prev) => prev.filter((j) => j.id !== id))
    if (selectedJob?.id === id) setSelectedJob(null)
  }

  // Quick Apply row action (Task 3). Enqueues a tailor_job_docs task
  // for the given job; the per-row Set<number> `tailoringIds` is the
  // optimistic in-progress flag (per
  // `feedback-button-optimistic-state`). loadJobs() clears the flag
  // when the job's tailor_generated_at or tailor_last_error lands in
  // the next store sync.
  async function onQuickApply(jobId: number) {
    setTailoringIds((prev) => {
      const next = new Set(prev)
      next.add(jobId)
      return next
    })
    try {
      await api.tailorQuickApply(jobId)
    } catch (err) {
      // Queue refuses to enqueue on hard failure — surface a toast and
      // clear the optimistic flag so the user can retry.
      setTailoringIds((prev) => {
        const next = new Set(prev)
        next.delete(jobId)
        return next
      })
      reportFailure({
        source: 'ai',
        message: `Quick Apply failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
        fullMessage: errorText(err),
        job: jobContext(jobs.find((j) => j.id === jobId)),
      })
    }
  }

  function updateField(field: keyof CreateJobInput, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }))
  }

  // Sibling navigation from JobDetail's back/forward buttons. Fetch
  // the target job fresh from the DB so any edits/fit updates made
  // since the user last saw the list are reflected. If the job has
  // been deleted out from under us, fall back to the row already in
  // our local state (covers the rare case where the list was updated
  // in this same tick).
  const handleNavigateSibling = useCallback(async (id: number) => {
    try {
      const fresh = await api.getJob(id)
      const next = fresh ?? jobs.find((j) => j.id === id) ?? null
      if (!next) {
        notify('Job no longer available', 'info')
        return
      }
      setSelectedJob(cleanJob(next))
    } catch (err) {
      notify(`Could not open job: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error')
    }
  }, [jobs])

  if (selectedJob) {
    return (
      <JobDetail
        job={selectedJob}
        filteredJobIds={filteredJobs.map((j) => j.id)}
        onNavigateSibling={handleNavigateSibling}
        onBack={() => {
          setSelectedJob(null)
          loadJobs()
        }}
        onUpdate={(updated) => {
          // Keep the list view in sync but do NOT reset selectedJob here.
          // Race: the user clicks Back while a JobDetail action is in flight
          // (e.g. fit recompute returning); the in-flight onUpdate would
          // otherwise re-open the detail page they just left.
          const cleaned = cleanJob(updated)
          setJobs((prev) => prev.map((j) => (j.id === cleaned.id ? cleaned : j)))
          // Also keep selectedJob in sync so JobDetail sees the fresh prop
          // immediately. Without this, JobDetail's `useEffect([job])` resets
          // its local `currentJob` to the stale reference and the user's
          // edits appear reverted (only the page refresh on navigate-back
          // makes them visible).
          if (selectedJob && selectedJob.id === cleaned.id) {
            setSelectedJob(cleaned)
          }
        }}
        onDelete={(id) => {
          setSelectedJob(null)
          setJobs((prev) => prev.filter((j) => j.id !== id))
        }}
      />
    )
  }

  return (
    <div className="page jobs-page">
      <div className="jobs-page-sticky" ref={stickyRef}>
        <div className="page-header">
          <h1>My Jobs</h1>
          <p>Source and manage job postings</p>
        </div>

        <div className="toolbar">
          <input
            className="search-input"
            placeholder="Search jobs..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="spacer" />
          {selectedIds.size > 0 && (
            <button className="btn btn-danger btn-sm" onClick={handleBatchDelete} style={{ marginRight: 8 }}>
              Delete selected ({selectedIds.size})
            </button>
          )}
          {jobs.length > 0 && jobs.some((j) => j.score != null && j.score < 0.3) && (
            <button
              className="btn btn-danger btn-sm"
              onClick={handleDeleteLowFit}
              style={{ marginRight: 8 }}
            >
              Delete Low Fit ({jobs.filter((j) => j.score != null && j.score < 0.3).length})
            </button>
          )}
          <button className="btn btn-primary" onClick={() => setShowAddLink(true)}>
            + Add from link
          </button>
        </div>

        {jobs.length === 0 && (
          <div className="alert alert-info">
            Paste a job posting URL. We'll only add the job if we can source the title, company, and description.
          </div>
        )}
      </div>

      {jobs.length === 0 ? (
        <div className="empty-state">
          <h3>No jobs yet</h3>
          <p>Paste a link to a job posting to get started.</p>
          <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => setShowAddLink(true)}>
            + Add from link
          </button>
        </div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th className="col-check">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAll}
                />
              </th>
              <th className="col-fit">
                <div className="filter-header">
                  <SortableLabel columnKey="fit" label="Fit" sortColumn={sortColumn} sortDir={sortDir} onCycle={cycleSort} />
                  <FilterSelect options={filterOptions.fits} selected={filterFit} onChange={setFilterFit} />
                </div>
              </th>
              <th>
                <div className="filter-header">
                  <SortableLabel columnKey="company" label="Company" sortColumn={sortColumn} sortDir={sortDir} onCycle={cycleSort} />
                  <FilterSelect options={filterOptions.companies} selected={filterCompany} onChange={setFilterCompany} />
                </div>
              </th>
              <th>
                <div className="filter-header">
                  <SortableLabel columnKey="title" label="Title" sortColumn={sortColumn} sortDir={sortDir} onCycle={cycleSort} />
                  <FilterSelect options={filterOptions.titles} selected={filterTitle} onChange={setFilterTitle} />
                </div>
              </th>
              <th>
                <div className="filter-header">
                  <SortableLabel columnKey="location" label="Location" sortColumn={sortColumn} sortDir={sortDir} onCycle={cycleSort} />
                  <FilterSelect options={filterOptions.locations} selected={filterLocation} onChange={setFilterLocation} />
                </div>
              </th>
              <th>
                <div className="filter-header">
                  <SortableLabel columnKey="status" label="Status" sortColumn={sortColumn} sortDir={sortDir} onCycle={cycleSort} />
                  <FilterSelect options={filterOptions.statuses} selected={filterStatus} onChange={setFilterStatus} displayMap={STATUS_LABELS} />
                </div>
              </th>
              <th>
                <div className="filter-header">
                  <SortableLabel columnKey="salary_range" label="Salary" sortColumn={sortColumn} sortDir={sortDir} onCycle={cycleSort} />
                  <SalaryFilterSelect filter={filterSalary} onChange={setFilterSalary} />
                </div>
              </th>
              <th>
                <div className="filter-header">
                  <SortableLabel columnKey="date_posted" label="Posted" sortColumn={sortColumn} sortDir={sortDir} onCycle={cycleSort} />
                  <DateFilterSelect filter={filterDatePosted} onChange={setFilterDatePosted} />
                </div>
              </th>
              <th>
                <div className="filter-header">
                  <SortableLabel columnKey="last_updated" label="Updated" sortColumn={sortColumn} sortDir={sortDir} onCycle={cycleSort} />
                  <DateFilterSelect filter={filterDateUpdated} onChange={setFilterDateUpdated} />
                </div>
              </th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filteredJobs.map((job) => (
              <tr key={job.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedJob(job)}>
                <td className="col-check" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selectedIds.has(job.id)}
                    onChange={() => toggleSelect(job.id)}
                  />
                </td>
                <td className="col-fit">
                  <FitOrb score={job.score} />
                </td>
                <td><strong>{job.company}</strong></td>
                <td>{job.title}</td>
                <td>{condenseLocation(job.location ?? '') || '—'}</td>
                <td>
                  <span
                    className="badge"
                    style={{ background: `${STATUS_COLORS[job.status]}22`, color: STATUS_COLORS[job.status] }}
                  >
                    {STATUS_LABELS[job.status]}
                  </span>
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>{hasMeaningfulSalary(job.salary_range) ? formatSalaryForDisplay(job.salary_range, job) : '—'}</td>
                <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{formatJobDate(job.date_posted)}</td>
                <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{formatJobDate(job.last_updated)}</td>
                <td>
                  <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                    {/* Quick Apply (Task 3). Per-row enqueue; the queue
                        runs the CV+CL generation in the background and
                        flips the job to `ready` when both docs land.
                        Disabled when no base_cv is configured, when the
                        job already has both documents, or when it is
                        already at `ready` / `applied` (no work to do).
                        `tailoringIds` is the per-job
                        optimistic flag — a spinner-style indicator
                        shown while the queue is still processing. */}
                    <Tooltip
                      label={tailoringIds.has(job.id)
                        ? 'Tailoring…'
                        : jobsWithAllDocs.has(job.id)
                          ? 'CV and cover letter already generated'
                          : (job.status === 'ready' || job.status === 'applied')
                            ? `Already ${job.status}`
                            : !settings?.base_cv
                              ? 'Add a base CV in Settings first'
                              : 'Quick Apply (tailor CV + cover letter)'}
                    >
                      <button
                        className="icon-btn"
                        aria-label="Quick Apply"
                        disabled={tailoringIds.has(job.id)
                          || jobsWithAllDocs.has(job.id)
                          || job.status === 'ready'
                          || job.status === 'applied'
                          || !settings?.base_cv}
                        onClick={(e) => {
                          e.stopPropagation()
                          onQuickApply(job.id)
                        }}
                      >
                        <span aria-hidden="true">{tailoringIds.has(job.id) ? '⏳' : '✦'}</span>
                      </button>
                    </Tooltip>
                    <button
                      className="icon-btn icon-btn-danger"
                      title="Delete job"
                      aria-label="Delete job"
                      onClick={(e) => {
                        e.stopPropagation()
                        handleDelete(job.id)
                      }}
                    >
                      <span aria-hidden="true">✕</span>
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <Modal
        open={showAddLink}
        title="Add job from link"
        onClose={() => {
          // Close immediately so the user isn't stuck on a modal that
          // is waiting for a slow fetch or browser scrape. If an import
          // is in flight, ask main to abort it; handleImportFromLink
          // will discard the result via the app:import-cancelled event.
          if (importing) {
            window.dispatchEvent(new CustomEvent('app:import-cancelled'))
            api.cancelImport()
          }
          setImporting(false)
          setShowAddLink(false)
        }}
        actions={
          <>
            <button
              className="btn btn-secondary"
              onClick={() => {
                if (importing) {
                  window.dispatchEvent(new CustomEvent('app:import-cancelled'))
                  api.cancelImport()
                }
                setImporting(false)
                setShowAddLink(false)
              }}
            >
              Cancel
            </button>
            <button
              className="btn btn-primary"
              onClick={handleImportFromLink}
              disabled={importing || !linkUrl.trim()}
            >
              {importing ? 'Fetching...' : 'Add job'}
            </button>
          </>
        }
      >
        <div className="form-group">
          <label>Job posting URL</label>
          <input
            ref={linkInputRef}
            value={linkUrl}
            onChange={(e) => {
              setLinkUrl(e.target.value)
              setLinkError('')
            }}
            onKeyDown={handleLinkKeyDown}
            onPaste={() => setLinkError('')}
            placeholder="https://linkedin.com/jobs/view/... or https://boards.greenhouse.io/..."
            disabled={importing}
            autoFocus
          />
          <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
            Paste one link, or several separated by spaces.
          </p>
        </div>

        {importing && (
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 8 }}>
            {importProgress && importProgress.total > 1
              ? `Fetching job ${Math.min(importProgress.done + 1, importProgress.total)} of ${importProgress.total}...`
              : 'Fetching job details...'}
          </p>
        )}

        {linkError && (
          <div className="alert alert-warning" style={{ marginTop: 12, whiteSpace: 'pre-line' }}>
            {linkError}
          </div>
        )}

        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 16, marginBottom: 12 }}>
          If details can't be sourced, you'll see an error and no job will be added.
        </p>
        <div style={{ marginTop: 8 }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setShowAddLink(false)
              setShowAddManual(true)
            }}
          >
            Add manually instead
          </button>
        </div>
      </Modal>

      <Modal
        open={showAddManual}
        title="Add job manually"
        onClose={() => setShowAddManual(false)}
        actions={
          <>
            <button className="btn btn-secondary" onClick={() => setShowAddManual(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={handleCreateManual} disabled={saving || !form.title || !form.company || !form.url || !form.description || (form.url.length > 0 && !isValidUrl(form.url))}>
              {saving ? 'Saving...' : 'Add job'}
            </button>
          </>
        }
      >
        <div className="form-row">
          <div className="form-group">
            <label>Company *</label>
            <input value={form.company} onChange={(e) => updateField('company', e.target.value)} />
          </div>
          <div className="form-group">
            <label>Job title *</label>
            <input value={form.title} onChange={(e) => updateField('title', e.target.value)} />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label>Location</label>
            <LocationAutocomplete
              value={form.location ?? ''}
              onChange={(v) => updateField('location', v)}
              clearOnFreeTextCommit={false}
              placeholder="Location"
            />
          </div>
          <div className="form-group">
            <label>Salary range</label>
            <input value={form.salary_range ?? ''} onChange={(e) => updateField('salary_range', e.target.value)} />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label>URL *</label>
            <input
              value={form.url ?? ''}
              onChange={(e) => updateField('url', e.target.value)}
              placeholder="https://..."
              style={form.url && form.url.length > 0 && !isValidUrl(form.url) ? { borderColor: 'var(--danger)' } : undefined}
            />
            {form.url && form.url.length > 0 && !isValidUrl(form.url) && (
              <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 4 }}>
                Enter a valid http(s) URL.
              </div>
            )}
          </div>
          <div className="form-group">
            <label>Source</label>
            <input value={form.source ?? ''} onChange={(e) => updateField('source', e.target.value)} placeholder="LinkedIn, Indeed, etc." />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label>Application deadline</label>
            <input
              type="date"
              value={form.application_deadline ? form.application_deadline.slice(0, 10) : ''}
              onChange={(e) => updateField('application_deadline', e.target.value)}
            />
          </div>
        </div>
        <div className="form-group">
          <label>Description *</label>
          <textarea
            rows={6}
            value={form.description ?? ''}
            onChange={(e) => updateField('description', e.target.value)}
            placeholder="Paste the full job description here..."
            style={{ width: '100%', boxSizing: 'border-box' }}
          />
        </div>
        <div className="form-group">
          <label>Notes</label>
          <textarea
            rows={2}
            value={form.notes ?? ''}
            onChange={(e) => updateField('notes', e.target.value)}
            style={{ width: '100%', boxSizing: 'border-box' }}
          />
        </div>
      </Modal>
    </div>
  )
}
