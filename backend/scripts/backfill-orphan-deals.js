// Moves deals whose stage no longer exists in their org's pipeline (a stage removed before removal was refused while
// it held deals) into the org's first open stage, reopening them, and writes a move-stage audit entry for each.
// A deal in a stage that exists is never touched; an org with no open stage is reported and skipped.
// Per org, one transaction: the move, its audit entries and the per-stage counters (stageTotalsService).
// Usage (from backend/): node scripts/backfill-orphan-deals.js           reports what would change (reads MONGO_URI from .env)
//                        node scripts/backfill-orphan-deals.js --apply   writes it; running it again changes nothing
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import Deal from '../src/models/Deal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import { applyDeltas } from '../src/services/stageTotalsService.js'
import { toMinor } from '../src/utils/money.js'
import { closesOf } from '../src/utils/pipeline.js'

/** A deal's amount in minor units, from `valueMinor` or, before the migration, from the decimal `value`. */
const minorOf = (d) => d.valueMinor ?? toMinor(d.value ?? 0)

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, orgs: number, deals: number, skipped: number }>} Orgs and deals that have (dry
 *   run) or had (apply) an orphan; `skipped` counts orgs with orphans but no open stage to move them to.
 */
export async function backfillOrphanDeals({ apply = false } = {}) {
  let orgs = 0
  let deals = 0
  let skipped = 0
  for await (const org of Organization.find().select('pipelineStages ownerId').lean()) {
    const keys = org.pipelineStages.map((s) => s.key)
    const orphans = await Deal.collection
      .find(
        { orgId: org._id, stageKey: { $nin: keys } },
        { projection: { title: 1, stageKey: 1, ownerId: 1, currency: 1, value: 1, valueMinor: 1 } },
      )
      .toArray()
    if (!orphans.length) continue
    const target = [...org.pipelineStages].sort((a, b) => a.order - b.order).find((s) => closesOf(s) === null)
    if (!target) {
      skipped += 1
      continue
    }
    orgs += 1
    deals += orphans.length
    if (!apply) continue
    const ids = orphans.map((d) => d._id)
    await Deal.db.transaction(async (session) => {
      await Deal.collection.updateMany(
        { _id: { $in: ids } },
        { $set: { stageKey: target.key, status: 'open' }, $unset: { closedAt: '', wonLostReason: '' } },
        { session },
      )
      await ActivityLog.insertMany(
        orphans.map((d) => ({
          orgId: org._id,
          userId: org.ownerId ?? d.ownerId,
          action: 'move-stage',
          entityType: 'deal',
          entityId: d._id,
          message: `Moved deal "${d.title}" to ${target.label}: its stage "${d.stageKey}" no longer exists`,
        })),
        { session },
      )
      await applyDeltas(
        org._id,
        orphans.flatMap((d) => [
          { stageKey: d.stageKey, currency: d.currency ?? null, count: -1, valueMinor: -minorOf(d) },
          { stageKey: target.key, currency: d.currency ?? null, count: 1, valueMinor: minorOf(d) },
        ]),
        session,
      )
    })
  }
  return { apply, orgs, deals, skipped }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const { orgs, deals, skipped } = await backfillOrphanDeals({ apply })
  if (skipped)
    console.log(`${skipped} org(s) have orphaned deals but no open stage: add one in Settings, then run again`)
  if (!deals) console.log('no deal is in a stage that does not exist')
  else if (apply) console.log(`moved ${deals} orphaned deal(s) in ${orgs} org(s) to their first open stage`)
  else console.log(`dry run: ${deals} deal(s) in ${orgs} org(s) would move. Run with --apply to make the change.`)
  await mongoose.disconnect()
}
