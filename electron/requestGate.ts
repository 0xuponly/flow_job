export const MAX_IN_FLIGHT_PER_BUCKET = 2

export interface RequestGate {
  run<T>(bucket: string, fn: () => Promise<T>): Promise<T>
  inFlight(bucket: string): number
}

interface Waiter {
  start: () => void
}

interface BucketState {
  active: number
  queue: Waiter[]
}

export function createRequestGate(perBucket: number): RequestGate {
  const buckets = new Map<string, BucketState>()

  const stateOf = (bucket: string): BucketState => {
    let state = buckets.get(bucket)
    if (!state) {
      state = { active: 0, queue: [] }
      buckets.set(bucket, state)
    }
    return state
  }

  const drain = (bucket: string): void => {
    const state = stateOf(bucket)
    while (state.active < perBucket && state.queue.length > 0) {
      const next = state.queue.shift()!
      state.active++
      next.start()
    }
  }

  return {
    run<T>(bucket: string, fn: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const state = stateOf(bucket)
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
              state.active--
              drain(bucket)
            },
            (err) => {
              reject(err)
              state.active--
              drain(bucket)
            }
          )
        }
        if (state.active < perBucket) {
          state.active++
          start()
        } else {
          state.queue.push({ start })
        }
      })
    },
    inFlight(bucket: string): number {
      return stateOf(bucket).active
    }
  }
}
