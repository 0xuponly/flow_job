import { describe, it, expect, vi, beforeEach } from 'vitest'

// A fresh module instance per test: the dataset is module-level state,
// so this is the only way to observe "before it was loaded".
async function freshLocations() {
  vi.resetModules()
  return await import('./locations')
}

describe('locations dataset is loaded on demand', () => {
  beforeEach(() => vi.resetModules())

  it('is not loaded at import time', async () => {
    const l = await freshLocations()
    expect(l.isLocationDataLoaded()).toBe(false)
  })

  it('serves no suggestions before the dataset is loaded', async () => {
    const l = await freshLocations()
    expect(l.findByPrefix('Vancouver')).toEqual([])
    expect(l.getCountries()).toEqual([])
  })

  it('serves suggestions after ensureLocationData resolves', async () => {
    const l = await freshLocations()
    await l.ensureLocationData()
    expect(l.isLocationDataLoaded()).toBe(true)
    expect(l.findByPrefix('Vancouver').length).toBeGreaterThan(0)
    expect(l.getCountries()).toContain('Canada')
  })

  it('ensureLocationData is idempotent and caches the load', async () => {
    const l = await freshLocations()
    await Promise.all([l.ensureLocationData(), l.ensureLocationData()])
    await l.ensureLocationData()
    expect(l.isLocationDataLoaded()).toBe(true)
  })
})
