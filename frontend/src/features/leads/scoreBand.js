// The win-probability bands of a lead's score chip (thresholds in lib/constants.js).
import { SCORE_HOT, SCORE_WARM } from '../../lib/constants.js'

/**
 * @param {number} probability 0..1
 * @returns {{ band: 'hot' | 'warm' | 'cool', variant: 'success' | 'warning' | 'default' }}
 */
export function scoreBand(probability) {
  if (probability >= SCORE_HOT) return { band: 'hot', variant: 'success' }
  if (probability >= SCORE_WARM) return { band: 'warm', variant: 'warning' }
  return { band: 'cool', variant: 'default' }
}
