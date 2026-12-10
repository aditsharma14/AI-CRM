// Queues a search-index update for every lead, deal, contact, company and note, so existing data becomes searchable in
// the AI chat (new writes are queued as they happen). The workers do the indexing; running it again is harmless
// (a record already waiting in the queue is not queued twice).
// Usage (from backend/): node scripts/reindex-search.js [--org <orgId>]           dry run: counts what it would queue
//                        node scripts/reindex-search.js [--org <orgId>] --apply   queues it (needs AI_ENABLED=true)
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import { reindexAll } from '../src/services/ragIndexService.js'

export { reindexAll }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const apply = process.argv.includes('--apply')
  const at = process.argv.indexOf('--org')
  const orgId = at > -1 ? process.argv[at + 1] : undefined
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const { env } = await import('../src/config/index.js')
  if (apply && !env.aiEnabled) {
    console.error('AI_ENABLED is not true: nothing would be queued. Set it and run again.')
    process.exitCode = 1
  } else {
    const counts = await reindexAll({ apply, orgId })
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    console.log(JSON.stringify(counts))
    console.log(apply ? `queued ${total} record(s)` : `dry run: ${total} record(s) would be queued. Run with --apply.`)
  }
  await mongoose.disconnect()
}
