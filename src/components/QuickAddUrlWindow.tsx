import { useEffect, useRef, useState } from 'react'
import { importEachUrl, parseJobUrls } from '../jobUrls'

interface Props {
  onSubmit: (url: string) => Promise<{ company: string; title: string }>
}

type Status =
  | { type: 'idle' }
  | { type: 'importing'; message: string }
  | { type: 'success'; message: string }
  | { type: 'error'; message: string }

export default function QuickAddUrlWindow({ onSubmit }: Props) {
  const [url, setUrl] = useState('')
  const [status, setStatus] = useState<Status>({ type: 'idle' })
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // Defer focus so the window-manager focus settle doesn't steal it.
    const timer = setTimeout(() => inputRef.current?.focus(), 50)
    return () => clearTimeout(timer)
  }, [])

  async function handleSubmit() {
    const urls = parseJobUrls(url)
    if (urls.length === 0) return
    setStatus({ type: 'importing', message: 'Importing…' })
    let done = 0
    const results = await importEachUrl(urls, (u) => onSubmit(u), {
      onSettled: () => {
        done += 1
        if (done < urls.length) setStatus({ type: 'importing', message: `Importing… (${done}/${urls.length})` })
      }
    })

    const added = results.filter((r) => r.value)
    const failed = results.filter((r) => r.error)
    if (failed.length === 0) {
      setStatus({
        type: 'success',
        message:
          added.length === 1
            ? `Added ${added[0].value!.company} — ${added[0].value!.title}`
            : `Added ${added.length} jobs`
      })
      setUrl('')
      return
    }
    setStatus({
      type: 'error',
      message: `${failed.length} of ${results.length} failed: ${failed[0].error}`
    })
    // Keep only what did not import, so retrying is one Enter away.
    setUrl(failed.map((f) => f.url).join(' '))
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault()
      void handleSubmit()
    }
  }

  function statusClassFor(s: Status): string {
    if (s.type === 'success') return 'quickadd-status quickadd-status--success'
    if (s.type === 'error') return 'quickadd-status quickadd-status--error'
    return 'quickadd-status'
  }

  function statusTextFor(s: Status): string {
    return s.type === 'idle' ? '' : s.message
  }

  return (
    <div className="quickadd-window">
      <input
        ref={inputRef}
        type="url"
        className="quickadd-input"
        placeholder="Paste job URLs (space-separated)…"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={handleKeyDown}
        aria-label="Job URL"
      />
      <div className={statusClassFor(status)} aria-live="polite">
        {statusTextFor(status)}
      </div>
    </div>
  )
}
