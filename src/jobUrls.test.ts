import { describe, it, expect } from 'vitest'
import { importEachUrl, parseJobUrls } from './jobUrls'

describe('parseJobUrls', () => {
  it('returns one URL for a plain field', () => {
    expect(parseJobUrls('https://example.com/job/1')).toEqual(['https://example.com/job/1'])
  })

  it('splits space-separated URLs and trims the field', () => {
    expect(parseJobUrls('  https://a.example/1   https://b.example/2  ')).toEqual([
      'https://a.example/1',
      'https://b.example/2'
    ])
  })

  it('treats newlines and tabs as separators too', () => {
    expect(parseJobUrls('https://a.example/1\nhttps://b.example/2\thttps://c.example/3')).toEqual([
      'https://a.example/1',
      'https://b.example/2',
      'https://c.example/3'
    ])
  })

  it('drops duplicates, keeping the first occurrence order', () => {
    expect(parseJobUrls('https://b.example/2 https://a.example/1 https://b.example/2')).toEqual([
      'https://b.example/2',
      'https://a.example/1'
    ])
  })

  it('returns nothing for an empty or whitespace-only field', () => {
    expect(parseJobUrls('')).toEqual([])
    expect(parseJobUrls('   \n\t ')).toEqual([])
  })
})

describe('importEachUrl', () => {
  it('imports in order, one at a time', async () => {
    const events: string[] = []
    let inFlight = 0
    const results = await importEachUrl(['a', 'b', 'c'], async (url) => {
      inFlight += 1
      expect(inFlight).toBe(1)
      events.push(`start ${url}`)
      await Promise.resolve()
      events.push(`end ${url}`)
      inFlight -= 1
      return url.toUpperCase()
    })

    expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c'])
    expect(results).toEqual([
      { url: 'a', value: 'A' },
      { url: 'b', value: 'B' },
      { url: 'c', value: 'C' }
    ])
  })

  it('records a failure and keeps going with the rest', async () => {
    const results = await importEachUrl(['good', 'bad', 'also-good'], async (url) => {
      if (url === 'bad') throw new Error('Job already exists.')
      return url
    })

    expect(results).toEqual([
      { url: 'good', value: 'good' },
      { url: 'bad', error: 'Job already exists.' },
      { url: 'also-good', value: 'also-good' }
    ])
  })

  it('stops before the next URL once shouldStop is true', async () => {
    const imported: string[] = []
    let stop = false
    const results = await importEachUrl(
      ['a', 'b', 'c'],
      async (url) => {
        imported.push(url)
        stop = true
        return url
      },
      { shouldStop: () => stop }
    )

    expect(imported).toEqual(['a'])
    expect(results).toEqual([{ url: 'a', value: 'a' }])
  })

  it('reports each settled result through onSettled', async () => {
    const seen: string[] = []
    await importEachUrl(
      ['a', 'b'],
      async (url) => {
        if (url === 'b') throw new Error('nope')
        return url
      },
      { onSettled: (r) => seen.push(r.error ? `${r.url}: ${r.error}` : r.url) }
    )

    expect(seen).toEqual(['a', 'b: nope'])
  })
})
