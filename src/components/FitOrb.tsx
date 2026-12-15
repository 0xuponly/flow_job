import Tooltip from './Tooltip'

/**
 * The fit orb: the small colour-coded dot the job table shows beside a
 * posting, reused wherever a job is cited compactly - the notification
 * centre's per-job lines.
 *
 * One component rather than the same span copied: "the same orb" is a
 * promise about thresholds and colours, and two copies of a five-step
 * ternary drift the first time one of them is retuned.
 *
 * The size is inline because the table's rule (`.table .col-fit .fit-dot`)
 * only sizes it INSIDE the table. Outside it the class alone leaves the dot
 * 0x0, which looks exactly like not rendering it at all.
 */
export function fitColor(score: number): string {
  return score >= 0.9
    ? '#3b82f6'
    : score >= 0.75
      ? '#22c55e'
      : score >= 0.6
        ? '#eab308'
        : score >= 0.45
          ? '#f97316'
          : '#ef4444'
}

export default function FitOrb({ score }: { score: number | null | undefined }) {
  // An unscored job has no colour to claim - absence is the honest render,
  // never a grey dot that reads as "scored zero".
  if (score == null) return null
  return (
    <Tooltip label={`${Math.round(score * 100)}%`} placement="top">
      <span
        className="fit-dot"
        style={{
          display: 'inline-block',
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: fitColor(score),
        }}
      />
    </Tooltip>
  )
}
