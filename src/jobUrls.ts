/**
 * Splitting and batch-import helpers shared by the two add-by-URL
 * surfaces (the sidebar quick-add window and the Jobs page's
 * "Add job from link" modal), so both accept the same input and report
 * the same way.
 */

/**
 * Splits a URL field into the postings it holds.
 *
 * Both surfaces accept several URLs at once, separated by whitespace:
 * spaces when pasted on one line, newlines or tabs when pasted from a
 * list. A URL cannot contain unencoded whitespace, so every run of it is
 * a separator. Duplicates are dropped - the second copy would only be
 * rejected by the existing-job check.
 */
export function parseJobUrls(input: string): string[] {
  const seen = new Set<string>()
  const urls: string[] = []
  for (const token of input.split(/\s+/)) {
    if (!token || seen.has(token)) continue
    seen.add(token)
    urls.push(token)
  }
  return urls
}

export interface UrlImportResult<T> {
  url: string
  value?: T
  error?: string
}

/**
 * Imports URLs one at a time, in the order given, and never rejects.
 *
 * Sequential because the main process keeps a single import in flight
 * (one abort controller), so parallel calls would cancel each other.
 * A failure is recorded and the batch continues - one dead link should
 * not discard the rest of a paste. `shouldStop` is checked before each
 * URL, so a cancel ends the batch before the next one starts.
 */
export async function importEachUrl<T>(
  urls: string[],
  importOne: (url: string) => Promise<T>,
  opts: {
    shouldStop?: () => boolean
    onSettled?: (result: UrlImportResult<T>) => void
  } = {}
): Promise<UrlImportResult<T>[]> {
  const results: UrlImportResult<T>[] = []
  for (const url of urls) {
    if (opts.shouldStop?.()) break
    let result: UrlImportResult<T>
    try {
      result = { url, value: await importOne(url) }
    } catch (err) {
      result = { url, error: err instanceof Error ? err.message : 'Import failed' }
    }
    results.push(result)
    opts.onSettled?.(result)
  }
  return results
}
