import { describe, expect, it } from 'vitest'
import { careerGoalsFromSettings, floorCurrencyFor, parseTargetTitles, parseAnnualSalaryRange, salaryFloorVerdict } from './careerIntent'

describe('parseTargetTitles', () => {
  it('splits lines and commas, trims, dedupes case-insensitively', () => {
    expect(parseTargetTitles('Staff Engineer, Engineering Manager\n staff engineer \n\n')).toEqual([
      'Staff Engineer', 'Engineering Manager'
    ])
  })
  it('returns [] for empty', () => {
    expect(parseTargetTitles('')).toEqual([])
  })
  it('caps at 10 titles', () => {
    const many = Array.from({ length: 15 }, (_, i) => `Title ${i}`).join('\n')
    expect(parseTargetTitles(many)).toHaveLength(10)
  })
})

describe('parseAnnualSalaryRange', () => {
  it('reads a stored annual range', () => {
    expect(parseAnnualSalaryRange('$80,000 - $100,000')).toEqual({ min: 80000, max: 100000, currency: 'USD' })
  })
  it('reads a single amount as min=max', () => {
    expect(parseAnnualSalaryRange('Up to $120,000')).toEqual({ min: 120000, max: 120000, currency: 'USD' })
  })
  it('keeps the ISO code when the store wrote one', () => {
    expect(parseAnnualSalaryRange('CAD 90,000 - 129,000')).toEqual({ min: 90000, max: 129000, currency: 'CAD' })
  })
  it('returns null for no salary or garbage', () => {
    expect(parseAnnualSalaryRange(null)).toBeNull()
    expect(parseAnnualSalaryRange('Competitive')).toBeNull()
  })
})

describe('salaryFloorVerdict', () => {
  // The rules: below only when the TOP of the range cannot reach the
  // floor; unknown salary and unknown currency never gate.
  it('meets when the range can reach the floor', () => {
    expect(salaryFloorVerdict('$120,000 - $160,000', 100000, 'USD')).toBe('meets')
    expect(salaryFloorVerdict('$90,000 - $120,000', 100000, 'USD')).toBe('meets') // straddles
  })
  it('is below only when the top cannot reach it', () => {
    expect(salaryFloorVerdict('$60,000 - $80,000', 100000, 'USD')).toBe('below')
  })
  it('never gates on a missing salary', () => {
    expect(salaryFloorVerdict(null, 100000, 'USD')).toBe('unknown')
  })
  it('never gates across currencies we cannot convert', () => {
    expect(salaryFloorVerdict('€90,000 - €110,000', 100000, 'USD')).toBe('currency-mismatch')
  })
  it('falls back to the location currency when the string has none', () => {
    expect(salaryFloorVerdict('$90,000 - $110,000', 100000, 'CAD', 'Toronto, ON')).toBe('meets')
  })

  // Location shapes as formatLocation actually stores them. A bare `$`
  // must pick up the location's currency, and a 2-letter REGION must not
  // be mistaken for a country (CA is California here, not Canada).
  it('reads Canadian region shapes as CAD', () => {
    const pay = '$90,000 - $110,000'
    expect(salaryFloorVerdict(pay, 100000, 'CAD', 'Toronto, ON')).toBe('meets')
    expect(salaryFloorVerdict(pay, 100000, 'CAD', 'Toronto, ON, CA')).toBe('meets')
    expect(salaryFloorVerdict(pay, 100000, 'CAD', 'Vancouver, BC')).toBe('meets')
    expect(salaryFloorVerdict(pay, 100000, 'CAD', 'Montreal, QC')).toBe('meets')
  })
  it('reads US region shapes as USD', () => {
    const pay = '$90,000 - $110,000'
    expect(salaryFloorVerdict(pay, 100000, 'USD', 'San Francisco, CA')).toBe('meets')
    expect(salaryFloorVerdict(pay, 100000, 'USD', 'Denver, CO')).toBe('meets')
    expect(salaryFloorVerdict(pay, 100000, 'USD', 'San Francisco, CA, US')).toBe('meets')
  })
  // Deliberate trade-off (no city list): in a 2-segment location a code is
  // read as a US state before a country, so a foreign city can read US.
  // If that ever changes, this test is the one that should fail.
  it('pins the region-collision trade-off: region wins over country in 2-segment shapes', () => {
    const pay = '$90,000 - $110,000'
    expect(salaryFloorVerdict(pay, 100000, 'USD', 'Berlin, DE')).toBe('meets') // Delaware
    expect(salaryFloorVerdict(pay, 100000, 'USD', 'Toronto, CA')).toBe('meets') // California
  })

  // Boundary cases.
  it('treats a floor of 0 (or less) as no gate', () => {
    expect(salaryFloorVerdict('$90,000', 0, 'USD')).toBe('unknown')
    expect(salaryFloorVerdict('$90,000', -1, 'USD')).toBe('unknown')
  })
  it('meets when the top equals the floor exactly', () => {
    expect(salaryFloorVerdict('$80,000 - $100,000', 100000, 'USD')).toBe('meets')
  })
  it('lets an explicit ISO code or symbol beat the location', () => {
    expect(salaryFloorVerdict('€90,000 - €110,000', 100000, 'EUR', 'Toronto, ON')).toBe('meets')
  })
  it('is unknown when neither the salary nor the location names a currency', () => {
    expect(salaryFloorVerdict('90,000 - 110,000', 100000, 'USD')).toBe('unknown')
  })
  it('treats a zero salary as unknown', () => {
    expect(salaryFloorVerdict('$0', 100000, 'USD')).toBe('unknown')
  })
  it('is unknown when the floor currency was never resolved', () => {
    expect(salaryFloorVerdict('$90,000 - $110,000', 100000, '')).toBe('unknown')
  })
})

describe('floorCurrencyFor', () => {
  it('uses the explicit code when set', () => {
    expect(floorCurrencyFor({ salary_currency: 'USD', user_country: 'Canada' })).toBe('USD')
  })
  it("falls back to the user's country currency", () => {
    expect(floorCurrencyFor({ salary_currency: '', user_country: 'Canada' })).toBe('CAD')
  })
  it('falls back to USD when the country is unknown', () => {
    expect(floorCurrencyFor({ salary_currency: '', user_country: '' })).toBe('USD')
  })
})

describe('careerGoalsFromSettings', () => {
  it('reads the stored intent into the fit prompt shape', () => {
    expect(careerGoalsFromSettings({
      target_titles: 'Staff Engineer, Engineering Manager',
      salary_floor: 120000,
      salary_currency: '',
      user_country: 'Canada'
    })).toEqual({
      targetTitles: ['Staff Engineer', 'Engineering Manager'],
      salaryFloor: 120000,
      salaryCurrency: 'CAD'
    })
  })

  it('is empty when the user has stated nothing', () => {
    expect(careerGoalsFromSettings({
      target_titles: '',
      salary_floor: 0,
      salary_currency: '',
      user_country: ''
    })).toEqual({ targetTitles: [], salaryFloor: 0, salaryCurrency: 'USD' })
  })
})
