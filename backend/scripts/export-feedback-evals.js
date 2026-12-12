// Turns saved chat feedback into eval cases for the agent's golden-set format (AI/evals/agent), so what people marked
// wrong becomes something the next prompt or model is measured against. Questions are the users' own words: the file is
// written where you say, for you to review, and is never committed (AI/evals/feedback/ is git-ignored).
// Usage (from backend/): node scripts/export-feedback-evals.js [--org <orgId>] [--rating down|up|all]
//                        node scripts/export-feedback-evals.js --out ../AI/evals/feedback/cases.json   writes the file
import 'dotenv/config'

import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import { ChatFeedback } from '../src/models/ChatFeedback.js'

/**
 * @param {{ orgId?: string, rating?: 'up' | 'down' | 'all' }} [options]
 * @returns {Promise<{ id: string, kind: string, q: string, obs: never[], rating: string, note: string, answered: boolean, cited: string[], expect: { kind: string } }[]>}
 */
export async function feedbackCases({ orgId, rating = 'down' } = {}) {
  const rows = await ChatFeedback.find({ ...(orgId ? { orgId } : {}), ...(rating === 'all' ? {} : { rating }) })
    .sort({ createdAt: 1 })
    .select('question answered rating note citedIds')
    .lean()
  return rows
    .filter((r) => r.question)
    .map((r) => ({
      id: `feedback-${r._id}`,
      kind: 'feedback',
      q: r.question,
      obs: [],
      rating: r.rating,
      note: r.note ?? '',
      answered: r.answered !== false,
      // Only the types: an id means nothing outside the org it came from.
      cited: [...new Set((r.citedIds ?? []).map((c) => c.recordType ?? 'record'))],
      // What the person wanted is not known: the run reports what the agent does with the question, unscored.
      expect: { kind: 'unreviewed' },
    }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (/** @type {string} */ name) => {
    const at = process.argv.indexOf(name)
    return at > -1 ? process.argv[at + 1] : undefined
  }
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const cases = await feedbackCases({
    orgId: arg('--org'),
    rating: /** @type {'up' | 'down' | 'all'} */ (arg('--rating') ?? 'down'),
  })
  const out = arg('--out')
  if (out) {
    writeFileSync(out, `${JSON.stringify({ cases }, null, 2)}\n`)
    console.log(`wrote ${cases.length} case(s) to ${out}`)
  } else {
    console.log(`dry run: ${cases.length} case(s) would be written. Run with --out <file>.`)
  }
  await mongoose.disconnect()
}
