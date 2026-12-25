// Rebuilds the per-stage deal counters (DealStageTotal) from the deals themselves, per org, in one transaction each. It is
// the drift guard, and the step that creates the counters on a database from before they existed: run it after the
// backfills and `sync-indexes --apply` (CLAUDE.md §6). Rows that differ from the deals are replaced, rows with no deals
// behind them are deleted, and an org that already matches keeps its rows. --apply also marks every org `stageTotalsReady`, in the transaction that
// rebuilds its rows: only then do the board and dashboard read the counters (stageTotalsService.stageGroups).
// Usage (from backend/): node scripts/reconcile-stage-totals.js           reports the orgs that differ (reads MONGO_URI from .env)
//                        node scripts/reconcile-stage-totals.js --apply   rewrites them; running it again changes nothing
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import Organization from '../src/models/Organization.js'
import { groupDeals } from '../src/services/stageTotalsService.js'

/** @param {{ stageKey: string, currency: string | null, count: number, valueMinor: number }[]} rows */
const keyed = (rows) =>
  new Map(
    rows
      // A row with no `valueMinor` is a row of the previous code (it kept `value`): never equal to the integer one.
      .filter((r) => r.count !== 0 || r.valueMinor !== 0)
      .map((r) => [`${r.stageKey}\u0000${r.currency}`, r]),
  )

/** Same rows, counts and whole-unit sums equal exactly: integers add the same in any order. */
function same(truth, stored) {
  const a = keyed(truth)
  const b = keyed(stored)
  if (a.size !== b.size) return false
  for (const [key, row] of a) {
    const other = b.get(key)
    if (!other || other.count !== row.count || other.valueMinor !== row.valueMinor) return false
  }
  return true
}

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, orgs: number, drifted: number }>} Orgs looked at, and orgs whose counters differ
 *   (dry run) or differed (apply).
 */
export async function reconcileStageTotals({ apply = false } = {}) {
  // Every org: each one is marked ready by --apply, whether or not it has deals or rows.
  const orgIds = await Organization.collection.distinct('_id')
  let drifted = 0
  for (const orgId of orgIds) {
    const check = async (/** @type {import('mongoose').ClientSession | undefined} */ session) => {
      const truth = (await groupDeals(orgId, session)).map((g) => ({
        stageKey: g._id.stageKey,
        currency: g._id.currency ?? null,
        count: g.count,
        valueMinor: g.valueMinor,
      }))
      const stored = await DealStageTotal.find({ orgId })
        .session(session ?? null)
        .lean()
      if (session) await Organization.updateOne({ _id: orgId }, { $set: { stageTotalsReady: true } }, { session })
      if (
        same(
          truth,
          stored.map((r) => ({ ...r, currency: r.currency ?? null })),
        )
      )
        return false
      if (session) {
        await DealStageTotal.deleteMany({ orgId }, { session })
        if (truth.length)
          await DealStageTotal.insertMany(
            truth.map((t) => ({ ...t, orgId })),
            { session },
          )
      }
      return true
    }
    // The read and the rewrite share a snapshot: a deal written meanwhile conflicts with the delete and reruns this.
    const differs = apply ? await Deal.db.transaction((session) => check(session)) : await check(undefined)
    if (differs) drifted += 1
  }
  return { apply, orgs: orgIds.length, drifted }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const { orgs, drifted } = await reconcileStageTotals({ apply })
  if (!drifted) console.log(`the stage counters of all ${orgs} org(s) match their deals`)
  else if (apply) console.log(`rewrote the stage counters of ${drifted} of ${orgs} org(s)`)
  else console.log(`dry run: ${drifted} of ${orgs} org(s) have counters that differ. Run with --apply to rewrite them.`)
  await mongoose.disconnect()
}
