// A lead's win-probability chip (hot / warm / cool and the percentage) and, on the lead's page, the reasons behind it.
// The score is advice: it is never the only thing shown and nothing is hidden or blocked by it.
import { ArrowDown, ArrowUp } from 'lucide-react'

import { Badge } from '../../components/ui/Badge.jsx'
import { scoreBand } from './scoreBand.js'

/**
 * @param {{ prediction?: { probability: number, reasons?: { label: string }[] } }} props
 */
export function ScoreChip({ prediction }) {
  if (!prediction) return <span className="text-muted">—</span>
  const { band, variant } = scoreBand(prediction.probability)
  const percent = Math.round(prediction.probability * 100)
  return (
    <Badge variant={variant}>
      <span className="sr-only">Win chance: </span>
      {band} {percent}%
    </Badge>
  )
}

/**
 * @param {{ prediction?: { probability: number, model: string, scoredAt: string, reasons: { feature: string, label: string, direction: 'up' | 'down' }[] } }} props
 */
export function ScoreReasons({ prediction }) {
  if (!prediction) return null
  return (
    <section aria-labelledby="score-heading" className="mb-6 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="score-heading" className="font-serif text-lg font-semibold">
          Win chance
        </h2>
        <ScoreChip prediction={prediction} />
      </div>
      {prediction.reasons.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {prediction.reasons.map((r) => (
            <li key={r.feature} className="flex items-center gap-2">
              {r.direction === 'up' ? (
                <ArrowUp aria-label="raises the score" className="size-4 text-success" />
              ) : (
                <ArrowDown aria-label="lowers the score" className="size-4 text-danger" />
              )}
              {r.label}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted">
        An estimate from counts and ages only ({prediction.model}), not a promise. Scored{' '}
        {new Date(prediction.scoredAt).toLocaleDateString()}.
      </p>
    </section>
  )
}
