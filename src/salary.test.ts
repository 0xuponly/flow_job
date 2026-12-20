import { describe, it, expect } from 'vitest'
import { parseSalaryForSort } from './salary'

describe('parseSalaryForSort', () => {
  it('returns the low end of a range', () => {
    expect(parseSalaryForSort('$80,000 - $100,000')).toBe(80000)
  })

  it('returns a single amount', () => {
    expect(parseSalaryForSort('$85,000')).toBe(85000)
  })

  it('parses an ISO-code-prefixed range', () => {
    expect(parseSalaryForSort('CAD 90,000 - 129,000')).toBe(90000)
  })

  it('returns null for garbage', () => {
    expect(parseSalaryForSort('competitive')).toBeNull()
  })

  it('returns null for null', () => {
    expect(parseSalaryForSort(null)).toBeNull()
  })

  it('returns null for empty input and zero', () => {
    expect(parseSalaryForSort('')).toBeNull()
    expect(parseSalaryForSort(undefined)).toBeNull()
    expect(parseSalaryForSort('$0')).toBeNull()
  })
})
