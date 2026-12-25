// Gives every deal that has no currency its organization's currency (USD for an org from before orgs had one), so
// `currency` can be required on Deal and the dashboard can group on it with no fallback. Only a deal with a missing or
// null currency is touched; one that has a currency is never changed.
// Usage (from backend/): node scripts/backfill-deal-currency.js           reports what would change (reads MONGO_URI from .env)
//                        node scripts/backfill-deal-currency.js --apply   writes it; running it again changes nothing
// Per org, one transaction: the write and the per-stage counters (stageTotalsService) that count those deals.
// On an existing database run this first, then node scripts/sync-indexes.js --apply (CLAUDE.md §6).
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import { applyDeltas } from '../src/services/stageTotalsService.js'
import { MINOR_OF_DEAL } from '../src/utils/money.js'

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, orgs: number, deals: number }>} How many orgs and deals have (dry run) or had
 *   (apply) a deal without a currency.
 */
export async function backfillDealCurrency({ apply = false } = {}) {
  // `currency: null` matches a missing field as well as a null one.
  const missing = await Deal.collection
    .aggregate([{ $match: { currency: null } }, { $group: { _id: '$orgId', n: { $sum: 1 } } }])
    .toArray()
  let deals = 0
  for (const { _id: orgId, n } of missing) {
    deals += n
    if (!apply) continue
    // Read raw: Mongoose would fill in a default the stored document doesn't have.
    const org = await Organization.collection.findOne({ _id: orgId }, { projection: { currency: 1 } })
    const currency = org?.currency ?? 'USD'
    await Deal.db.transaction(async (session) => {
      const stages = await Deal.collection
        .aggregate(
          [
            { $match: { orgId, currency: null } },
            { $group: { _id: '$stageKey', count: { $sum: 1 }, valueMinor: { $sum: MINOR_OF_DEAL } } },
          ],
          { session },
        )
        .toArray()
      await Deal.collection.updateMany({ orgId, currency: null }, { $set: { currency } }, { session })
      await applyDeltas(
        orgId,
        stages.flatMap((g) => [
          { stageKey: g._id, currency: null, count: -g.count, valueMinor: -g.valueMinor },
          { stageKey: g._id, currency, count: g.count, valueMinor: g.valueMinor },
        ]),
        session,
      )
    })
  }
  return { apply, orgs: missing.length, deals }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const { orgs, deals } = await backfillDealCurrency({ apply })
  if (!deals) console.log('every deal already has a currency')
  else if (apply) console.log(`gave ${deals} deal(s) in ${orgs} org(s) their org's currency`)
  else console.log(`dry run: ${deals} deal(s) in ${orgs} org(s) would change. Run with --apply to make the change.`)
  await mongoose.disconnect()
}
