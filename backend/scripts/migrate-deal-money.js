// Stores every deal's amount as whole minor units (`valueMinor`: 12.34 is 1234) and rebuilds the stage counters from them
// (docs/adr/0039). Four modes, from backend/ (reads MONGO_URI from .env):
//   node scripts/migrate-deal-money.js             DRY RUN: writes nothing; lists what it would do and every deal that
//                                                  is outside the rule (above 10 billion, more than 2 decimals, not a
//                                                  usable number). The new rule does not repair those.
//   node scripts/migrate-deal-money.js --apply     sets `valueMinor` on deals that have none and repairs a wrong one (a
//                                                  deal the previous code edited; each repair is listed), rebuilds every
//                                                  org's counters (scripts/reconcile-stage-totals.js), then marks every org
//                                                  `dealMoneyReady`: until then the board and dashboard add the decimals
//   node scripts/migrate-deal-money.js --check     verifies every deal and every counter; exit 1 when anything is off
//   node scripts/migrate-deal-money.js --rollback  the way back, per org that holds anything new: counters are rebuilt as
//                                                  decimal sums of the deals, deals lose `valueMinor`, the flag is cleared,
//                                                  in one transaction; safe to run again. Then deploy the previous code and run sync-indexes --apply.
// The decimal `value` of a deal is never changed by any mode.
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import Organization from '../src/models/Organization.js'
import { storableMinor } from '../src/utils/money.js'
import { DEAL_VALUE_MAX } from '../src/utils/validators.js'
import { reconcileStageTotals } from './reconcile-stage-totals.js'

/**
 * What the rule says of one stored decimal value.
 * @param {unknown} value
 * @returns {{ minor: number | null, problem: string | null }} `minor` is what would be stored (null: not storable);
 *   `problem` is why the deal is outside the rule (a value can be storable and still be outside it).
 */
export function classify(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return { minor: null, problem: 'not a number' }
  if (value < 0) return { minor: null, problem: 'negative' }
  const minor = storableMinor(value)
  if (minor === null) return { minor: null, problem: 'too large to store exactly' }
  if (value > DEAL_VALUE_MAX) return { minor, problem: 'above the maximum of 10 billion' }
  if (Number(value.toFixed(2)) !== value)
    return { minor, problem: 'more than 2 decimals (rounded to the nearest unit)' }
  return { minor, problem: null }
}

/** @typedef {{ id: string, orgId: string, value: unknown, problem: string, stored: boolean }} OutsideRule */

/**
 * One pass over the deals: what is outside the rule, what lacks `valueMinor`, and what holds a `valueMinor` that is not
 * the one its decimal `value` gives (a deal edited by the previous code after the migration: it only writes `value`).
 * With `write` it stores the missing amounts and repairs the wrong ones (a repair is listed); `value` is never touched.
 * @param {boolean} write
 */
async function scanDeals(write) {
  const out = {
    deals: 0,
    toMigrate: 0,
    migrated: 0,
    unstorable: 0,
    /** @type {OutsideRule[]} */ outsideRule: [],
    /** @type {{ id: string, orgId: string, value: unknown, was: unknown, now: number | null }[]} */ repairs: [],
  }
  /** @type {{ _id: unknown, minor: number | null }[]} */
  const batch = []
  const flush = async () => {
    if (!batch.length) return
    const ops = batch.splice(0).map(({ _id, minor }) => ({
      updateOne: {
        filter: { _id },
        update: minor === null ? { $unset: { valueMinor: '' } } : { $set: { valueMinor: minor } },
      },
    }))
    await Deal.collection.bulkWrite(ops, { ordered: false })
  }
  for await (const d of Deal.collection.find({}, { projection: { orgId: 1, value: 1, valueMinor: 1 } })) {
    out.deals += 1
    const { minor, problem } = classify(d.value)
    const has = d.valueMinor !== undefined && d.valueMinor !== null
    if (problem)
      out.outsideRule.push({
        id: String(d._id),
        orgId: String(d.orgId),
        value: d.value,
        problem,
        stored: minor !== null,
      })
    if (minor === null) out.unstorable += 1
    if (!has) {
      out.toMigrate += 1
      if (minor !== null) {
        if (write) batch.push({ _id: d._id, minor })
        out.migrated += write ? 1 : 0
      }
    } else if (d.valueMinor !== minor) {
      out.repairs.push({ id: String(d._id), orgId: String(d.orgId), value: d.value, was: d.valueMinor, now: minor })
      if (write) batch.push({ _id: d._id, minor })
    }
    if (batch.length >= 500) await flush()
  }
  await flush()
  return out
}

/**
 * The way back, per org, for an org that holds anything new (a counter with `valueMinor`, a deal with it, or the flag):
 * the counters are rebuilt as decimal sums of the deals (what the previous code keeps with `$inc`), the integers leave the
 * deals and the flag is cleared, in one transaction. Rows and deals that hold no `valueMinor` are never touched, so it is safe
 * to run 0, 1 or 2 times, and nothing old overwrites a later change.
 */
async function rollbackAll() {
  let orgsRolledBack = 0
  let dealsChanged = 0
  for (const orgId of await Organization.collection.distinct('_id')) {
    await Deal.db.transaction(async (session) => {
      const hasNew =
        (await DealStageTotal.collection.countDocuments({ orgId, valueMinor: { $exists: true } }, { session })) > 0 ||
        (await Deal.collection.countDocuments({ orgId, valueMinor: { $exists: true } }, { session })) > 0 ||
        (await Organization.collection.countDocuments({ _id: orgId, dealMoneyReady: true }, { session })) > 0
      if (!hasNew) return
      const sums = await Deal.collection
        .aggregate(
          [
            { $match: { orgId } },
            {
              $group: {
                _id: { stageKey: '$stageKey', currency: '$currency' },
                count: { $sum: 1 },
                value: { $sum: '$value' },
              },
            },
          ],
          { session },
        )
        .toArray()
      await DealStageTotal.collection.deleteMany({ orgId }, { session })
      if (sums.length)
        await DealStageTotal.collection.insertMany(
          sums.map((g) => ({
            orgId,
            stageKey: g._id.stageKey,
            currency: g._id.currency ?? null,
            count: g.count,
            value: g.value,
          })),
          { session },
        )
      const r = await Deal.collection.updateMany(
        { orgId, valueMinor: { $exists: true } },
        { $unset: { valueMinor: '' } },
        { session },
      )
      dealsChanged += r.modifiedCount
      await Organization.collection.updateOne({ _id: orgId }, { $set: { dealMoneyReady: false } }, { session })
      orgsRolledBack += 1
    })
  }
  return { orgsRolledBack, dealsChanged }
}

/**
 * @param {{ mode?: 'dry' | 'apply' | 'check' | 'rollback' }} [options]
 * @returns {Promise<{ mode: string, deals: number, toMigrate: number, migrated: number, outsideRule: OutsideRule[], repairs: { id: string, orgId: string, value: unknown, was: unknown, now: number | null }[], mismatched: number, unstorable: number, notReady: number, counterDrift: number, ok: boolean }>}
 */
export async function migrateDealMoney({ mode = 'dry' } = {}) {
  const base = {
    mode,
    deals: 0,
    toMigrate: 0,
    migrated: 0,
    outsideRule: /** @type {OutsideRule[]} */ ([]),
    repairs: /** @type {{ id: string, orgId: string, value: unknown, was: unknown, now: number | null }[]} */ ([]),
    mismatched: 0,
    unstorable: 0,
    notReady: 0,
    counterDrift: 0,
    ok: true,
  }
  if (mode === 'rollback') {
    const r = await rollbackAll()
    return { ...base, migrated: r.dealsChanged }
  }
  const scan = await scanDeals(mode === 'apply')
  if (mode === 'apply') {
    // Counters first (reconcile reads the deals through MINOR_OF_DEAL), the flag last: an org is read in whole minor
    // units only once its counters are.
    await reconcileStageTotals({ apply: true })
    await Organization.collection.updateMany({}, { $set: { dealMoneyReady: true } })
  }
  const r = { ...base, ...scan, mismatched: scan.repairs.length }
  if (mode === 'apply') {
    // What is left to see after the writes: the same checks as --check.
    const after = await migrateDealMoney({ mode: 'check' })
    return {
      ...r,
      mismatched: after.mismatched,
      unstorable: after.unstorable,
      notReady: after.notReady,
      counterDrift: after.counterDrift,
      ok: after.ok,
    }
  }
  if (mode === 'check') {
    const drift = await reconcileStageTotals({ apply: false })
    r.counterDrift = drift.drifted
    r.notReady = await Organization.collection.countDocuments({ dealMoneyReady: { $ne: true } })
    r.ok = r.toMigrate === 0 && r.mismatched === 0 && r.counterDrift === 0 && r.notReady === 0
  }
  return r
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const mode = process.argv.includes('--apply')
    ? 'apply'
    : process.argv.includes('--check')
      ? 'check'
      : process.argv.includes('--rollback')
        ? 'rollback'
        : 'dry'
  const r = await migrateDealMoney({ mode })
  console.log(`${mode}: ${r.deals} deals, ${r.toMigrate} without valueMinor, ${r.migrated} written`)
  for (const o of r.outsideRule)
    console.log(`  outside the rule: deal ${o.id} (org ${o.orgId}) value ${o.value}: ${o.problem}`)
  for (const x of r.repairs)
    console.log(
      `  ${mode === 'dry' ? 'would repair' : 'repaired'}: deal ${x.id} (org ${x.orgId}) value ${x.value}: valueMinor was ${x.was}, now ${x.now}`,
    )
  if (mode === 'check' || mode === 'apply')
    console.log(
      `  wrong amounts: ${r.mismatched}, deals that cannot be stored: ${r.unstorable}, orgs not ready: ${r.notReady}, counters that differ: ${r.counterDrift}, ok: ${r.ok}`,
    )
  if (mode === 'dry') console.log('dry run: nothing was written. Run with --apply.')
  await mongoose.disconnect()
  if (!r.ok) process.exitCode = 1
}
