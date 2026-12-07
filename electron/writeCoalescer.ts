// Collapse a burst of "the store changed" signals into one write.
//
// Every mutation calls persistStore(), and a write is a full JSON
// serialize + AES encrypt + 4MB file write on the MAIN process (78 call
// sites; measured ~6ms of CPU per write before the disk write). A single
// queue item or scan step mutates several rows in a row, so without
// coalescing the main thread blocks once per mutation and the UI
// stutters in proportion.
//
// The contract is deliberately tiny and owns no I/O: schedule() marks
// the state dirty and arms one timer, flush() writes now (the quit path
// uses this so nothing is lost on exit), cancel() drops a pending write
// (tests and reload-from-disk).
export interface WriteCoalescer {
  /** Request a write; repeated calls inside the delay collapse into one. */
  schedule(): void
  /** Write now if anything is pending, and cancel the timer. */
  flush(): void
  /** Drop a pending write without writing. */
  cancel(): void
}

export function createWriteCoalescer(delayMs: number, write: () => void): WriteCoalescer {
  let timer: ReturnType<typeof setTimeout> | null = null
  let dirty = false

  const fire = (): void => {
    timer = null
    if (!dirty) return
    dirty = false
    write()
  }

  return {
    schedule(): void {
      dirty = true
      if (timer !== null) return
      timer = setTimeout(fire, delayMs)
    },
    flush(): void {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (!dirty) return
      dirty = false
      write()
    },
    cancel(): void {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      dirty = false
    }
  }
}
