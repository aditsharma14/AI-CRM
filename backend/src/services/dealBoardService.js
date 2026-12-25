// @ts-check
// The pipeline board: per-stage totals and the top cards of each stage.
import mongoose from 'mongoose'

import Deal from '../models/Deal.js'
import { scopedPopulate } from '../policies/references.js'
import { fromMinor, minorExpr } from '../utils/money.js'
import { pipelineOf } from './dealsService.js'
import { dealMoneyReady, stageGroups } from './stageTotalsService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('./stageTotalsService.js').StageGroup} BoardGroup */
/** @typedef {import('./dealsService.js').Stage} Stage */

/**
 * One owner's deals grouped by stage and currency: a $group on {orgId, ownerId, ...} that the owner's board indexes cover.
 * @param {{ orgId: mongoose.Types.ObjectId, ownerId?: mongoose.Types.ObjectId }} match
 * @returns {Promise<BoardGroup[]>}
 */
async function groupDeals(match) {
  const ready = await dealMoneyReady(match.orgId)
  const rows = await Deal.aggregate(
    /** @type {import('mongoose').PipelineStage[]} */ ([
      { $match: match },
      {
        $group: {
          _id: { stageKey: '$stageKey', currency: '$currency' },
          count: { $sum: 1 },
          valueMinor: { $sum: minorExpr(ready) },
        },
      },
    ]),
  )
  return /** @type {BoardGroup[]} */ (rows.map((r) => ({ ...r, value: fromMinor(r.valueMinor) })))
}

/** Cards per stage on the board; the column's `count` says how many more there are. */
export const BOARD_CARDS = 20

/**
 * @typedef {{ currency: string, value: number }} CurrencyTotal
 * @typedef {{ count: number, totals: CurrencyTotal[], deals: unknown[] }} BoardColumn
 */

/**
 * The Kanban board in one read: per stage in pipeline order, how many deals it holds, their value per currency (both
 * over every deal in the stage, read from the per-stage counters; one owner's from an aggregation) and its newest cards. A deal in a stage
 * the pipeline no longer has (data from before removal was refused) is reported under `orphans`, so it can still be
 * dragged out. Whole org, or one owner's with `ownerId`; scoped by the caller's org either way.
 * @param {AuthUser} actor
 * @param {import('../schemas/deals.js').DealBoardQuery} query
 * @returns {Promise<{ stages: (Stage & BoardColumn)[], orphans: BoardColumn }>}
 * @throws {import('../utils/http.js').AppError} 404 when the org document is gone
 */
export async function board(actor, { ownerId }) {
  const orgId = new mongoose.Types.ObjectId(String(actor.orgId))
  const match = { orgId, ...(ownerId ? { ownerId: new mongoose.Types.ObjectId(ownerId) } : {}) }
  const [{ stages }, groups] = await Promise.all([
    pipelineOf(actor.orgId),
    // Whole org: the counters (a few rows). One owner's: grouped over that owner's deals (the { orgId, ownerId, ... } index).
    ownerId ? groupDeals(match) : stageGroups(orgId),
  ])
  const known = new Set(stages.map((s) => s.key))
  /**
   * @param {(key: string) => boolean} inColumn
   * @returns {{ count: number, totals: CurrencyTotal[] }}
   */
  const columnOf = (inColumn) => {
    const mine = groups.filter((g) => inColumn(g._id.stageKey))
    return {
      count: mine.reduce((n, g) => n + g.count, 0),
      totals: mine
        // Added in whole minor units, converted once: a stage's total is an integer sum.
        .reduce((/** @type {{ currency: string, minor: number }[]} */ all, g) => {
          const t = all.find((x) => x.currency === g._id.currency)
          if (t) t.minor += g.valueMinor
          else all.push({ currency: g._id.currency, minor: g.valueMinor })
          return all
        }, [])
        .map(({ currency, minor }) => ({ currency, value: fromMinor(minor) }))
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    }
  }
  /**
   * @param {string | string[]} stageKeys
   * @returns {Promise<unknown[]>}
   */
  const cards = (stageKeys) =>
    Deal.find({ ...match, stageKey: typeof stageKeys === 'string' ? stageKeys : { $in: stageKeys } })
      .sort({ createdAt: -1, _id: -1 })
      .limit(BOARD_CARDS)
      .populate(scopedPopulate({ path: 'companyId', select: 'name' }, actor.orgId))
  const orphanKeys = [...new Set(groups.map((g) => g._id.stageKey).filter((key) => !known.has(key)))]
  const [columns, orphanCards] = await Promise.all([
    Promise.all(
      [...stages]
        .sort((a, b) => a.order - b.order)
        .map(async (stage) => ({ ...stage, ...columnOf((key) => key === stage.key), deals: await cards(stage.key) })),
    ),
    orphanKeys.length ? cards(orphanKeys) : [],
  ])
  return { stages: columns, orphans: { ...columnOf((key) => !known.has(key)), deals: orphanCards } }
}
