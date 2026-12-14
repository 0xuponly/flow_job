import type { AIQueueItemType } from './types'

export interface TargetLock {
  acquire(rawKeys: string[]): Promise<() => void>
}

interface Waiter {
  keys: string[]
  start: () => void
}

export function documentTargetKey(documentId: number): string {
  return `doc:${documentId}`
}

export function jobLaneTargetKey(jobId: number, lane: 'cv' | 'cover_letter' | 'score'): string {
  return `job:${jobId}:${lane}`
}

export function queueItemTargetKeys(item: {
  type: AIQueueItemType
  jobId: number
  documentId?: number | null
}): string[] {
  if (item.type === 'verify' || item.type === 'regenerate_section') {
    return item.documentId != null
      ? [documentTargetKey(item.documentId)]
      : [jobLaneTargetKey(item.jobId, 'cv')]
  }
  if (item.type === 'generate_cv' || item.type === 'generate_cover_letter') {
    if (item.documentId != null) return [documentTargetKey(item.documentId)]
    return [jobLaneTargetKey(item.jobId, item.type === 'generate_cv' ? 'cv' : 'cover_letter')]
  }
  if (item.type === 'tailor_job_docs') {
    return [jobLaneTargetKey(item.jobId, 'cv'), jobLaneTargetKey(item.jobId, 'cover_letter')]
  }
  return [jobLaneTargetKey(item.jobId, 'score')]
}

export function createTargetLock(): TargetLock {
  const held = new Set<string>()
  const queue: Waiter[] = []

  const allFree = (keys: string[]): boolean => keys.every((k) => !held.has(k))

  const grant = (waiter: Waiter): void => {
    for (const k of waiter.keys) held.add(k)
    waiter.start()
  }

  const releaseKeys = (keys: string[]): void => {
    for (const k of keys) held.delete(k)
    for (let i = 0; i < queue.length; ) {
      const waiter = queue[i]
      if (allFree(waiter.keys)) {
        queue.splice(i, 1)
        grant(waiter)
      } else {
        i++
      }
    }
  }

  return {
    acquire(rawKeys: string[]): Promise<() => void> {
      const keys = Array.from(new Set(rawKeys)).sort()
      return new Promise<() => void>((resolve) => {
        let released = false
        const makeRelease = (): (() => void) => () => {
          if (released) return
          released = true
          releaseKeys(keys)
        }
        const start = (): void => {
          resolve(makeRelease())
        }
        if (keys.length === 0 || allFree(keys)) {
          for (const k of keys) held.add(k)
          start()
        } else {
          queue.push({ keys, start })
        }
      })
    }
  }
}

export const targetLock = createTargetLock()

export function withTargetLock<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
  return targetLock.acquire(keys).then(async (release) => {
    try {
      return await fn()
    } finally {
      release()
    }
  })
}
