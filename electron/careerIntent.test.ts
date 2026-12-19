import { describe, expect, it } from 'vitest'
import { parseTargetTitles, parseAnnualSalaryRange, salaryFloorVerdict } from './careerIntent'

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
    expect(salaryFloorVerdict('$90,000 - $110,000', 100000, 'CAD', 'Toronto, Canada')).toBe('meets')
  })
})
