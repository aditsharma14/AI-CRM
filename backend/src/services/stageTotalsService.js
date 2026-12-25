// @ts-check
// The per-stage deal counters (DealStageTotal): kept by $inc in the same transaction as every deal write that changes a
// deal's stage, value, currency or existence, and read by the board and the dashboard instead of grouping every deal.
import mongoose from 'mongoose'

import { logger } from '../config/logger.js'
import Deal from '../models/Deal.js'
import DealStageTotal from '../models/DealStageTotal.js'
import Organization from '../models/Organization.js'
import { stageDrift } from '../telemetry/metrics.js'
import { fromMinor, MINOR_OF_DEAL, minorOrZero } from '../utils/money.js'

/**
 * @typedef {{ stageKey: string, currency?: string | null, value?: number, valueMinor?: number | null }} DealState What a
 *   counter needs to know of a deal at one moment (its decimal `value`: the counters add `minorOrZero(value)`).
 * @typedef {{ stageKey: string, currency: string | null, count: number, valueMinor: number }} Delta
 * @typedef {{ _id: { stageKey: string, currency: string }, count: number, valueMinor: number, value: number }} StageGroup
 *   `valueMinor` is the sum in whole minor units (add these); `value` is the same as a decimal, for display.
 */

/**
 * @param {DealState | null} state
 * @param {1 | -1} sign 1 for a deal that arrives in the state, -1 for one that leaves it.
 * @returns {Delta[]}
 */
const deltaOf = (state, sign) =>
  state
    ? [
        {
          stageKey: state.stageKey,
          currency: state.currency ?? null,
          count: sign,
          valueMinor: sign * minorOrZero(state.value),
        },
      ]
    : []

/**
 * Adds the deltas to the org's counters (rows are made on first use), inside `session`. Rows that cancel out are
 * written as one $inc each; a delta of nothing is skipped.
 * @param {unknown} orgId
 * @param {Delta[]} deltas
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<void>}
 */
export async function applyDeltas(orgId, deltas, session) {
  const oid = new mongoose.Types.ObjectId(String(orgId))
  /** @type {Map<string, Delta>} */
  const merged = new Map()
  for (const d of deltas) {
    const key = `${d.stageKey}\u0000${d.currency}`
    const seen = merged.get(key)
    if (seen) Object.assign(seen, { count: seen.count + d.count, valueMinor: seen.valueMinor + d.valueMinor })
    else merged.set(key, { ...d })
  }
  const ops = [...merged.values()]
    .filter((d) => d.count !== 0 || d.valueMinor !== 0)
    .map((d) => ({
      updateOne: {
        filter: { orgId: oid, stageKey: d.stageKey, currency: d.currency },
        update: { $inc: { count: d.count, valueMinor: d.valueMinor } },
        upsert: true,
      },
    }))
  if (ops.length) await DealStageTotal.bulkWrite(ops, { session, ordered: true })
}

/**
 * A deal changing from `before` to `after` (null for a deal that did not exist, or no longer does). Call it in the
 * transaction of the write, with the state the write really saw: a rerun after a write conflict calls it again, and
 * the rolled-back first attempt left nothing behind.
 * @param {unknown} orgId
 * @param {DealState | null} before
 * @param {DealState | null} after
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<void>}
 */
export async function trackDeal(orgId, before, after, session) {
  await applyDeltas(orgId, [...deltaOf(before, -1), ...deltaOf(after, 1)], session)
}

/**
 * The org's deals grouped by stage and currency, by walking the deals (what the counters must equal).
 * @param {unknown} orgId
 * @param {import('mongoose').ClientSession} [session]
 * @returns {Promise<StageGroup[]>}
 */
export async function groupDeals(orgId, session) {
  const oid = new mongoose.Types.ObjectId(String(orgId))
  const rows = await Deal.aggregate([
    { $match: { orgId: oid } },
    {
      $group: {
        _id: { stageKey: '$stageKey', currency: '$currency' },
        count: { $sum: 1 },
        valueMinor: { $sum: MINOR_OF_DEAL },
      },
    },
  ]).session(session ?? null)
  return /** @type {StageGroup[]} */ (rows.map((r) => ({ ...r, value: fromMinor(r.valueMinor) })))
}

/**
 * Whether the org's deals all hold `valueMinor` (its `dealMoneyReady` flag): the sums over deals read `$valueMinor` (and
 * their covered indexes) only then, and `MINOR_OF_DEAL` before.
 * @param {unknown} orgId
 * @returns {Promise<boolean>}
 */
export async function dealMoneyReady(orgId) {
  const org = await Organization.findById(String(orgId)).select('+dealMoneyReady').lean()
  return Boolean(org?.dealMoneyReady)
}

/**
 * Per (stage, currency): the org's counters, one read of a few rows, once the org is marked `stageTotalsReady` (at
 * registration, or by scripts/reconcile-stage-totals.js --apply). Before that the counters may hold only what the first
 * writes after a deploy made, so the org's deals are grouped instead. A negative counter is drift: it is logged with its
 * org, stage and currency, and the row is left out (reconcile repairs it).
 * @param {unknown} orgId
 * @returns {Promise<StageGroup[]>}
 */
export async function stageGroups(orgId) {
  const oid = new mongoose.Types.ObjectId(String(orgId))
  const org = await Organization.findById(oid).select('+stageTotalsReady +dealMoneyReady').lean()
  // Counters in whole minor units exist only once the org is migrated too (a database from before has `value` rows).
  if (!org?.stageTotalsReady || !org.dealMoneyReady) return groupDeals(orgId)
  const rows = await DealStageTotal.find({ orgId: oid }).select('stageKey currency count valueMinor').lean()
  for (const r of rows) {
    if (r.count < 0 || r.valueMinor < 0) {
      stageDrift.inc()
      logger.warn(
        { orgId: String(orgId), stageKey: r.stageKey, currency: r.currency, count: r.count, valueMinor: r.valueMinor },
        'negative deal stage counter: drift, run scripts/reconcile-stage-totals.js --apply',
      )
    }
  }
  return rows
    .filter((r) => r.count > 0)
    .map((r) => ({
      _id: { stageKey: r.stageKey, currency: /** @type {string} */ (r.currency) },
      count: r.count,
      valueMinor: r.valueMinor,
      value: fromMinor(r.valueMinor),
    }))
}
