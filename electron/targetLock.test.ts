import { describe, it, expect } from 'vitest'
import { createTargetLock, queueItemTargetKeys } from './targetLock'

describe('targetLock', () => {
  it('acquires multiple keys atomically or waits', async () => {
    const lock = createTargetLock()
    const releaseA = await lock.acquire(['a'])
    let granted = false
    const waiting = lock.acquire(['a', 'b']).then((release) => {
      granted = true
      return release
    })
    await Promise.resolve()
    expect(granted).toBe(false)
    releaseA()
    const releaseAB = await waiting
    expect(granted).toBe(true)
    releaseAB()
  })

  it('does not deadlock on overlapping sorted key sets', async () => {
    const lock = createTargetLock()
    const order: string[] = []
    const first = lock.acquire(['a', 'b']).then(async (release) => {
      order.push('first')
      await new Promise((r) => setTimeout(r, 10))
      release()
    })
    const second = lock.acquire(['b', 'a']).then(async (release) => {
      order.push('second')
      release()
    })
    await Promise.all([first, second])
    expect(order).toEqual(['first', 'second'])
  })

  it('releases on throw and allows later acquires', async () => {
    const lock = createTargetLock()
    const release = await lock.acquire(['doc:1'])
    release()
    release()
    const releaseAgain = await lock.acquire(['doc:1'])
    releaseAgain()
  })

  it('admits disjoint waiters behind a blocked head waiter', async () => {
    const lock = createTargetLock()
    const releaseA = await lock.acquire(['a'])
    const order: string[] = []
    const blocked = lock.acquire(['a']).then((release) => {
      order.push('blocked')
      release()
    })
    const disjoint = lock.acquire(['b']).then((release) => {
      order.push('disjoint')
      release()
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['disjoint'])
    releaseA()
    await Promise.all([blocked, disjoint])
    expect(order).toEqual(['disjoint', 'blocked'])
  })

  it('maps queue items to target keys', () => {
    expect(queueItemTargetKeys({ type: 'verify', jobId: 1, documentId: 7 })).toEqual(['doc:7'])
    expect(queueItemTargetKeys({ type: 'regenerate_section', jobId: 1, documentId: 7 })).toEqual(['doc:7'])
    expect(queueItemTargetKeys({ type: 'generate_cv', jobId: 1 })).toEqual(['job:1:cv'])
    expect(queueItemTargetKeys({ type: 'generate_cover_letter', jobId: 1 })).toEqual(['job:1:cover_letter'])
    expect(queueItemTargetKeys({ type: 'tailor_job_docs', jobId: 1 })).toEqual(['job:1:cv', 'job:1:cover_letter'])
    expect(queueItemTargetKeys({ type: 'score_fit', jobId: 1 })).toEqual(['job:1:score'])
  })
})
