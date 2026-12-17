import type { AtsKeyword } from '../types'
import { ATS_CATEGORY_LABELS } from './atsCategoryLabels'

/**
 * The ATS-shaped keyword set: canonical, unique, ranked. Badges say
 * whether the screener treats an entry as a must-have and whether it is
 * a credential (verifiable - never claim it without base-CV evidence).
 */
export function AtsKeywordPanel({ keywords }: { keywords: AtsKeyword[] }) {
  if (keywords.length === 0) return null
  return (
    <section aria-label="ATS keywords">
      {(['title', 'skill', 'cert'] as const).map((category) => {
        const entries = keywords.filter((k) => k.category === category)
        if (entries.length === 0) return null
        return (
          <section key={category} style={{ marginBottom: 12 }}>
            <h4 style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--text-muted)', marginBottom: 6 }}>
              {ATS_CATEGORY_LABELS[category]}
            </h4>
            <div className="chip-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {entries.map((k) => (
                <span
                  key={k.phrase}
                  className="chip"
                  title={k.variants.length > 1 ? `Also matches: ${k.variants.join(', ')}` : undefined}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 10, background: 'var(--bg-secondary)', fontSize: 11, color: 'var(--text-muted)' }}
                >
                  {k.phrase}
                  {k.must && (
                    <span data-badge="must" style={{ fontSize: 9, textTransform: 'uppercase', color: '#22c55e' }}>must</span>
                  )}
                  {k.credential && (
                    <span data-badge="credential" style={{ fontSize: 9, textTransform: 'uppercase', color: '#eab308' }}>credential</span>
                  )}
                </span>
              ))}
            </div>
          </section>
        )
      })}
    </section>
  )
}
