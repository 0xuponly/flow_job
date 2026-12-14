export type AiPriority = 'user' | 'background'

export interface AiOperationPool {
  run<T>(priority: AiPriority, fn: () => Promise<T>): Promise<T>
  active(): number
  waiting(priority?: AiPriority): number
}

interface Waiter {
  start: () => void
}

export const MAX_CONCURRENT_AI_OPERATIONS = 5

export function resolveAiOperationConcurrency(
  raw: string | undefined = process.env.FLOW_JOB_AI_CONCURRENCY
): number {
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 1) return 1
  return Math.min(Math.floor(parsed), MAX_CONCURRENT_AI_OPERATIONS)
}

export function createAiOperationPool(capacity: number): AiOperationPool {
  let active = 0
  const userQueue: Waiter[] = []
  const backgroundQueue: Waiter[] = []

  // A background operation is blocked by every queued operation (user-class
  // included, since user work is admitted first), so the background tier
  // reports the total number of waiters. The user tier only counts waiters
  // that are ahead of it at user priority.
  const waiting = (priority?: AiPriority): number => {
    if (priority === 'user') return userQueue.length
    if (priority === 'background') return userQueue.length + backgroundQueue.length
    return userQueue.length + backgroundQueue.length
  }

  const drain = (): void => {
    while (active < capacity) {
      const next = userQueue.shift() ?? backgroundQueue.shift()
      if (!next) return
      active++
      next.start()
    }
  }

  return {
    run<T>(priority: AiPriority, fn: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const start = (): void => {
          let pending: Promise<T>
          try {
            pending = Promise.resolve(fn())
          } catch (err) {
            pending = Promise.reject(err)
          }
          pending.then(
            (value) => {
              resolve(value)
              active--
              drain()
            },
            (err) => {
              reject(err)
              active--
              drain()
            }
          )
        }
        if (active < capacity && waiting() === 0) {
          active++
          start()
        } else if (priority === 'user') {
          userQueue.push({ start })
        } else {
          backgroundQueue.push({ start })
        }
      })
    },
    active: () => active,
    waiting
  }
}
