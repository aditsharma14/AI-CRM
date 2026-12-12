// The demo's stand-in for the win-probability model: a few readable rules with the same reasons text the real model
// uses (AI/app/scoring/features.py LABELS). It is NOT the trained model; the demo has no AI service.
const REASONS = {
  referral: { feature: 'source_referral', label: 'Came from a referral', direction: 'up' },
  event: { feature: 'source_event', label: 'Met at an event', direction: 'up' },
  outbound: { feature: 'source_outbound', label: 'Found by outbound outreach', direction: 'down' },
  company: { feature: 'has_company', label: 'Is linked to a company', direction: 'up' },
  stale: { feature: 'days_since_touch', label: 'Days since the last activity or note', direction: 'down' },
}

/**
 * @param {{ source?: string, companyId?: string, updatedAt: string }} lead
 * @param {Date} now
 * @returns {{ probability: number, reasons: object[], model: string, scoredAt: string }}
 */
export function demoPrediction(lead, now) {
  const source = (lead.source ?? '').toLowerCase()
  const bucket = /referr|partner/.test(source)
    ? 'referral'
    : /fair|event|webinar/.test(source)
      ? 'event'
      : /cold|outbound/.test(source)
        ? 'outbound'
        : 'other'
  const quietDays = Math.floor((now.getTime() - new Date(lead.updatedAt).getTime()) / 86_400_000)
  let p = 0.3
  const reasons = []
  if (bucket === 'referral') ((p += 0.35), reasons.push(REASONS.referral))
  if (bucket === 'event') ((p += 0.15), reasons.push(REASONS.event))
  if (bucket === 'outbound') ((p -= 0.1), reasons.push(REASONS.outbound))
  if (lead.companyId) ((p += 0.12), reasons.push(REASONS.company))
  if (quietDays > 10) ((p -= 0.12), reasons.push(REASONS.stale))
  return {
    probability: Math.round(Math.min(0.95, Math.max(0.05, p)) * 100) / 100,
    reasons: reasons.slice(0, 3),
    model: 'lead-score-v1',
    scoredAt: now.toISOString(),
  }
}
