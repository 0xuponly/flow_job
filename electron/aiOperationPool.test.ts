import { describe, it, expect } from 'vitest'
import { createAiOperationPool, resolveAiOperationConcurrency, MAX_CONCURRENT_AI_OPERATIONS } from './aiOperationPool'

function deferred<T = string>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('aiOperationPool', () => {
  it('defaults to one operation and caps at five', () => {
    const saved = process.env.FLOW_JOB_AI_CONCURRENCY
    delete process.env.FLOW_JOB_AI_CONCURRENCY
    try {
      expect(resolveAiOperationConcurrency(undefined)).toBe(1)
    } finally {
      if (saved === undefined) delete process.env.FLOW_JOB_AI_CONCURRENCY
      else process.env.FLOW_JOB_AI_CONCURRENCY = saved
    }
    expect(resolveAiOperationConcurrency('0')).toBe(1)
    expect(resolveAiOperationConcurrency('abc')).toBe(1)
    expect(resolveAiOperationConcurrency('3')).toBe(3)
    expect(resolveAiOperationConcurrency('99')).toBe(MAX_CONCURRENT_AI_OPERATIONS)
    expect(MAX_CONCURRENT_AI_OPERATIONS).toBe(5)
  })

  it('reads the concurrency default from the environment when unset', () => {
    const saved = process.env.FLOW_JOB_AI_CONCURRENCY
    process.env.FLOW_JOB_AI_CONCURRENCY = '3'
    try {
      expect(resolveAiOperationConcurrency(undefined)).toBe(3)
    } finally {
      if (saved === undefined) delete process.env.FLOW_JOB_AI_CONCURRENCY
      else process.env.FLOW_JOB_AI_CONCURRENCY = saved
    }
  })

  it('runs up to capacity and reports active/waiting counts', async () => {
    const pool = createAiOperationPool(2)
    const gates = [deferred(), deferred(), deferred()]
    const starts: number[] = []
    const runs = gates.map((d, i) =>
      pool.run('background', async () => {
        starts.push(i)
        return d.promise
      })
    )
    await Promise.resolve()
    expect(starts).toEqual([0, 1])
    expect(pool.active()).toBe(2)
    expect(pool.waiting()).toBe(1)
    expect(pool.waiting('background')).toBe(1)
    expect(pool.waiting('user')).toBe(0)
    gates[0].resolve('a')
    await runs[0]
    await Promise.resolve()
    expect(starts).toEqual([0, 1, 2])
    gates[1].resolve('b')
    gates[2].resolve('c')
    await Promise.all(runs)
    expect(pool.active()).toBe(0)
    expect(pool.waiting()).toBe(0)
  })

  it('admits waiting user operations before background operations', async () => {
    const pool = createAiOperationPool(1)
    const order: string[] = []
    const hold = deferred()
    const first = pool.run('background', async () => {
      order.push('holder')
      await hold.promise
    })
    const bg = pool.run('background', async () => {
      order.push('bg')
    })
    const user = pool.run('user', async () => {
      order.push('user')
    })
    expect(pool.waiting('user')).toBe(1)
    expect(pool.waiting('background')).toBe(1)
    expect(pool.waiting()).toBe(2)
    hold.resolve()
    await Promise.all([first, bg, user])
    expect(order).toEqual(['holder', 'user', 'bg'])
  })

  it('reports waiting counts per class', async () => {
    const pool = createAiOperationPool(1)
    const hold = deferred()
    const first = pool.run('background', async () => {
      await hold.promise
    })
    await Promise.resolve()
    const u1 = pool.run('user', async () => 'u1')
    const u2 = pool.run('user', async () => 'u2')
    const b1 = pool.run('background', async () => 'b1')
    expect(pool.active()).toBe(1)
    expect(pool.waiting()).toBe(3)
    expect(pool.waiting('user')).toBe(2)
    expect(pool.waiting('background')).toBe(1)
    hold.resolve()
    await Promise.all([first, u1, u2, b1])
  })

  it('clamps a capacity below one to a single operation', async () => {
    const pool = createAiOperationPool(0)
    let running = 0
    let max = 0
    const hold = deferred()
    const first = pool.run('background', async () => {
      running++
      max = Math.max(max, running)
      await hold.promise
      running--
    })
    await Promise.resolve()
    const second = pool.run('user', async () => {
      running++
      max = Math.max(max, running)
      running--
    })
    await Promise.resolve()
    expect(max).toBe(1)
    expect(pool.active()).toBe(1)
    hold.resolve()
    await Promise.all([first, second])
    expect(pool.active()).toBe(0)
    expect(pool.waiting()).toBe(0)
  })

  it('clamps a fractional capacity down to a whole number of operations', async () => {
    const pool = createAiOperationPool(2.5)
    let running = 0
    let max = 0
    const gates = [deferred(), deferred(), deferred()]
    const runs = gates.map((d) =>
      pool.run('background', async () => {
        running++
        max = Math.max(max, running)
        await d.promise
        running--
      })
    )
    await Promise.resolve()
    expect(max).toBe(2)
    expect(pool.active()).toBe(2)
    expect(pool.waiting()).toBe(1)
    gates.forEach((g) => g.resolve())
    await Promise.all(runs)
    expect(max).toBe(2)
    expect(pool.active()).toBe(0)
  })

  it('does not preempt a running operation when a user operation arrives', async () => {
    const pool = createAiOperationPool(1)
    const order: string[] = []
    let running = 0
    let max = 0
    const first = pool.run('background', async () => {
      running++
      max = Math.max(max, running)
      order.push('bg-start')
      await new Promise((r) => setTimeout(r, 15))
      order.push('bg-end')
      running--
    })
    await Promise.resolve()
    const user = pool.run('user', async () => {
      order.push('user')
    })
    await Promise.all([first, user])
    expect(order).toEqual(['bg-start', 'bg-end', 'user'])
    expect(max).toBe(1)
  })

  it('preserves FIFO within a class', async () => {
    const pool = createAiOperationPool(1)
    const order: string[] = []
    const first = pool.run('background', async () => {
      order.push('bg1')
      await new Promise((r) => setTimeout(r, 10))
    })
    const second = pool.run('background', async () => {
      order.push('bg2')
    })
    const third = pool.run('background', async () => {
      order.push('bg3')
    })
    await Promise.all([first, second, third])
    expect(order).toEqual(['bg1', 'bg2', 'bg3'])
  })

  it('releases the slot when an operation throws', async () => {
    const pool = createAiOperationPool(1)
    await expect(
      pool.run('background', async () => {
        throw new Error('operation failed')
      })
    ).rejects.toThrow('operation failed')
    await expect(pool.run('user', async () => 'ok')).resolves.toBe('ok')
    expect(pool.active()).toBe(0)
  })
})
