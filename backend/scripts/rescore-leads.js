// Queues a win-probability score for every open lead (or every one not scored within --older-than-hours), so leads
// that existed before scoring, or whose counts moved since their last score, are refreshed. The worker also runs this
// itself every SCORE_BATCH_INTERVAL_MS; this is for a first run or after a new model. Running it again is harmless.
// Usage (from backend/): node scripts/rescore-leads.js [--org <orgId>] [--older-than-hours N]          dry run
//                        node scripts/rescore-leads.js [--org <orgId>] [--older-than-hours N] --apply   queues it
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import { scoreStaleLeads } from '../src/services/leadScoreService.js'

export { scoreStaleLeads }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (/** @type {string} */ name) => {
    const at = process.argv.indexOf(name)
    return at > -1 ? process.argv[at + 1] : undefined
  }
  const apply = process.argv.includes('--apply')
  const hours = arg('--older-than-hours')
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const { env } = await import('../src/config/index.js')
  if (apply && !env.aiEnabled) {
    console.error('AI_ENABLED is not true: nothing would be queued. Set it and run again.')
    process.exitCode = 1
  } else {
    const n = await scoreStaleLeads({
      apply,
      orgId: arg('--org'),
      ...(hours === undefined ? {} : { olderThanMs: Number(hours) * 3_600_000 }),
    })
    console.log(apply ? `queued ${n} lead(s)` : `dry run: ${n} lead(s) would be queued. Run with --apply.`)
  }
  await mongoose.disconnect()
}
