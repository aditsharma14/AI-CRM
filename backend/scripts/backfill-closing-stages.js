// Flags the won and lost stages of orgs that predate `closes` on a pipeline stage, so closing no longer depends on
// the keys. Only a stage with no `closes` at all is touched: a flag already there, null included, is never changed.
// Usage (from backend/): node scripts/backfill-closing-stages.js           reports what would change (reads MONGO_URI from .env)
//                        node scripts/backfill-closing-stages.js --apply   writes it; running it again changes nothing
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import Organization from '../src/models/Organization.js'

const KEYS = /** @type {const} */ (['won', 'lost'])
const unflagged = (key) => ({ pipelineStages: { $elemMatch: { key, closes: { $exists: false } } } })

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, orgs: number }>} How many orgs have (dry run) or had (apply) a stage to flag.
 */
export async function backfillClosing({ apply = false } = {}) {
  const ids = new Set()
  for (const key of KEYS) {
    for (const { _id } of await Organization.find(unflagged(key)).select('_id').lean()) ids.add(String(_id))
    if (apply) {
      await Organization.collection.updateMany(
        unflagged(key),
        { $set: { 'pipelineStages.$[s].closes': key } },
        { arrayFilters: [{ 's.key': key, 's.closes': { $exists: false } }] },
      )
    }
  }
  return { apply, orgs: ids.size }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const { orgs } = await backfillClosing({ apply })
  if (!orgs) console.log('every pipeline already says which stages close')
  else if (apply) console.log(`flagged the won/lost stages of ${orgs} org(s)`)
  else console.log(`dry run: ${orgs} org(s) would change. Run with --apply to make the change.`)
  await mongoose.disconnect()
}
