import { describe, it, expect } from 'vitest'
import { createRequestGate, MAX_IN_FLIGHT_PER_BUCKET } from './requestGate'

function deferred<T = string>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('requestGate', () => {
  it('defaults to two in-flight requests per bucket', () => {
    expect(MAX_IN_FLIGHT_PER_BUCKET).toBe(2)
  })

  it('serializes one bucket up to the limit and not beyond', async () => {
    const gate = createRequestGate(2)
    const gates = [deferred(), deferred(), deferred()]
    const starts: number[] = []
    const runs = gates.map((d, i) =>
      gate.run('bucket-a', async () => {
        starts.push(i)
        return d.promise
      })
    )
    await Promise.resolve()
    expect(starts).toEqual([0, 1])
    expect(gate.inFlight('bucket-a')).toBe(2)
    gates[0].resolve('a')
    await runs[0]
    await Promise.resolve()
    expect(starts).toEqual([0, 1, 2])
    gates[1].resolve('b')
    gates[2].resolve('c')
    await Promise.all(runs)
    expect(gate.inFlight('bucket-a')).toBe(0)
  })

  it('runs different buckets concurrently', async () => {
    const gate = createRequestGate(2)
    const a = deferred()
    const b = deferred()
    const runA = gate.run('bucket-a', () => a.promise)
    const runB = gate.run('bucket-b', () => b.promise)
    expect(gate.inFlight('bucket-a')).toBe(1)
    expect(gate.inFlight('bucket-b')).toBe(1)
    a.resolve('a')
    b.resolve('b')
    await expect(Promise.all([runA, runB])).resolves.toEqual(['a', 'b'])
  })

  it('releases the slot when a request rejects', async () => {
    const gate = createRequestGate(1)
    await expect(
      gate.run('bucket-a', async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    await expect(gate.run('bucket-a', async () => 'ok')).resolves.toBe('ok')
    expect(gate.inFlight('bucket-a')).toBe(0)
  })

  it('admits waiters in FIFO order within a bucket', async () => {
    const gate = createRequestGate(1)
    const order: string[] = []
    const releases: (() => void)[] = []
    const run = (label: string) =>
      gate.run(
        'bucket-a',
        () =>
          new Promise<void>((resolve) => {
            order.push(label)
            releases.push(resolve)
          })
      )
    const p1 = run('first')
    const p2 = run('second')
    const p3 = run('third')
    await Promise.resolve()
    expect(order).toEqual(['first'])
    releases.shift()!()
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['first', 'second'])
    releases.shift()!()
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['first', 'second', 'third'])
    releases.shift()!()
    await Promise.all([p1, p2, p3])
  })
})
