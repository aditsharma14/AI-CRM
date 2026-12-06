// @ts-check
// Cross-collection search query and dashboard/report aggregations.
import mongoose from 'mongoose'

import { Company, Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import { ActivityLog } from '../models/Logs.js'
import { scopedPopulate } from '../policies/references.js'

// Aggregation output shapes. Mongoose types every pipeline result as any[],
// so each pipeline's rows are named here and the result cast once at the call.
/** @typedef {{ _id: string, count: number }} CountRow */
/** One currency's sum. Currencies are never added together: there are no exchange rates. */
/** @typedef {{ currency: string, value: number }} CurrencyTotal */
/** @typedef {{ _id: string, count: number, totals: CurrencyTotal[] }} StageRow */
/** @typedef {{ _id: string, value: number }} CurrencyRow */
/** @typedef {{ _id: { year: number, month: number, status: 'won' | 'lost' }, count: number, totals: CurrencyTotal[] }} MonthRow */

/**
 * Per-currency totals in a stable order (currency code), so a response doesn't depend on how Mongo grouped.
 * @param {CurrencyTotal[]} totals
 * @returns {CurrencyTotal[]}
 */
const byCurrency = (totals) => [...totals].sort((a, b) => a.currency.localeCompare(b.currency))

/**
 * @param {string} s
 * @returns {string}
 */
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * @param {string} orgId
 * @param {string} q
 * @param {number} [limit]
 * @returns The first `limit` matches per entity type.
 */
export async function search(orgId, q, limit = 5) {
  if (!q?.trim()) return { leads: [], contacts: [], companies: [], deals: [] }

  const textFilter = { orgId, $text: { $search: q } }
  const dealFilter = { orgId, title: new RegExp(escapeRegex(q), 'i') } // Deal has no text index

  // The search palette shows a name (or a deal's title) and links by _id; that's all it gets. Lean: read-only rows.
  const [leads, contacts, companies, deals] = await Promise.all([
    Lead.find(textFilter).select('name').limit(limit).lean(),
    Contact.find(textFilter).select('name').limit(limit).lean(),
    Company.find(textFilter).select('name').limit(limit).lean(),
    Deal.find(dealFilter).select('title').limit(limit).lean(),
  ])
  return { leads, contacts, companies, deals }
}

// A lead's status is one of the schema's enum values, so counting each is complete.
// Boundary cast: Mongoose types a path's enumValues loosely; this one is LeadRecord's status enum.
const statusPath = /** @type {{ enumValues: unknown }} */ (/** @type {unknown} */ (Lead.schema.path('status')))
const LEAD_STATUSES = /** @type {NonNullable<import('../models/CRM.js').LeadRecord['status']>[]} */ (
  statusPath.enumValues
)

/**
 * One count per status, in parallel: each is a COUNT_SCAN of just that status's range in {orgId, status, ...}, where a
 * $group by status walks every lead's index key (100k leads: 65 ms vs about 40 ms for all five, bench/sde1-baseline.md).
 * Statuses with no leads are left out, as the $group did.
 * @param {mongoose.Types.ObjectId} orgId
 * @returns {Promise<CountRow[]>}
 */
async function leadCountsByStatus(orgId) {
  const counts = await Promise.all(LEAD_STATUSES.map((status) => Lead.countDocuments({ orgId, status })))
  return LEAD_STATUSES.map((status, i) => ({ _id: status, count: counts[i] ?? 0 })).filter((row) => row.count > 0)
}

/**
 * @param {string} orgId
 * @returns Lead/deal counts, per-currency deal and open pipeline totals, and the latest audit entries.
 */
export async function dashboardOverview(orgId) {
  const oid = new mongoose.Types.ObjectId(orgId)

  const [leadsByStatus, dealsByStage, openPipeline, recentActivity] = await Promise.all([
    leadCountsByStatus(oid),
    /** @type {Promise<StageRow[]>} */ (
      // $match on orgId first, then a $group on {stageKey, currency} that the {orgId, stageKey, currency, value} index
      // answers alone (no document read); the second $group only folds the few (stage, currency) rows per stage.
      Deal.aggregate([
        { $match: { orgId: oid } },
        {
          $group: {
            _id: { stageKey: '$stageKey', currency: '$currency' },
            count: { $sum: 1 },
            value: { $sum: '$value' },
          },
        },
        {
          $group: {
            _id: '$_id.stageKey',
            count: { $sum: '$count' },
            totals: { $push: { currency: '$_id.currency', value: '$value' } },
          },
        },
      ]).exec()
    ),
    /** @type {Promise<CurrencyRow[]>} */ (
      Deal.aggregate([
        { $match: { orgId: oid, status: 'open' } },
        { $group: { _id: '$currency', value: { $sum: '$value' } } },
      ]).exec()
    ),
    ActivityLog.find({ orgId })
      .sort({ createdAt: -1 })
      .limit(10)
      .populate(scopedPopulate({ path: 'userId', select: 'name' }, orgId))
      .lean(),
  ])

  return {
    leadsByStatus: Object.fromEntries(leadsByStatus.map((r) => [r._id, r.count])),
    dealsByStage: dealsByStage.map((r) => ({ stageKey: r._id, count: r.count, totals: byCurrency(r.totals) })),
    openPipelineTotals: byCurrency(openPipeline.map((r) => ({ currency: r._id, value: r.value }))),
    recentActivity,
  }
}

/**
 * @param {string} orgId
 * @returns Won/lost counts and per-currency value per month, plus the overall win rate (null with no closed deals).
 */
export async function dashboardReports(orgId) {
  const oid = new mongoose.Types.ObjectId(orgId)

  const [wonLostByMonth, winRateInputs] = await Promise.all([
    /** @type {Promise<MonthRow[]>} */ (
      Deal.aggregate([
        { $match: { orgId: oid, status: { $in: ['won', 'lost'] }, closedAt: { $ne: null } } },
        {
          $group: {
            _id: {
              year: { $year: '$closedAt' },
              month: { $month: '$closedAt' },
              status: '$status',
              currency: '$currency',
            },
            count: { $sum: 1 },
            value: { $sum: '$value' },
          },
        },
        {
          $group: {
            _id: { year: '$_id.year', month: '$_id.month', status: '$_id.status' },
            count: { $sum: '$count' },
            totals: { $push: { currency: '$_id.currency', value: '$value' } },
          },
        },
        { $sort: { '_id.year': 1, '_id.month': 1, '_id.status': 1 } },
      ]).exec()
    ),
    /** @type {Promise<CountRow[]>} */ (
      Deal.aggregate([
        { $match: { orgId: oid, status: { $in: ['won', 'lost'] } } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]).exec()
    ),
  ])

  const won = winRateInputs.find((r) => r._id === 'won')?.count ?? 0
  const lost = winRateInputs.find((r) => r._id === 'lost')?.count ?? 0
  const winRate = won + lost > 0 ? won / (won + lost) : null

  return {
    wonLostByMonth: wonLostByMonth.map((r) => ({ ...r, totals: byCurrency(r.totals) })),
    winRate,
    won,
    lost,
  }
}
