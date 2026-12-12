// @ts-check
// Stage-transition validation, win/loss side effects, logging/notifying.
import mongoose from 'mongoose'

import { logger } from '../config/logger.js'
import { Company, Contact } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import Organization from '../models/Organization.js'
import { missOrForbidden, scopeFor } from '../policies/ownership.js'
import { scopedPopulate } from '../policies/references.js'
import { dealList } from '../schemas/deals.js'
import { badRequest, conflict, notFound } from '../utils/http.js'
import { closesOf, isUnflaggedClosing } from '../utils/pipeline.js'
import { logActivity, notify } from './activityLogService.js'
import { createCrudService } from './crudService.js'
import { enqueueIndex } from './ragIndexService.js'
import { stageGroups, trackDeal } from './stageTotalsService.js'

// Private: create() below is the only way to make a deal, so its stage rules and close-on-create
// can't be skipped. The factory's list, getById and remove are re-exported as they are.
const crud = createCrudService(Deal, {
  resource: 'deal',
  list: dealList,
  populate: [
    { path: 'companyId', select: 'name' },
    { path: 'contactIds', select: 'name' },
  ],
  activityLabel: 'Deal',
  indexAs: 'deal',
  references: (body) => [
    { field: 'companyId', model: Company, ids: body.companyId },
    { field: 'contactIds', model: Contact, ids: body.contactIds },
  ],
  // Every create, update and delete keeps the per-stage counters (stageTotalsService) in the write's transaction.
  onChange: (orgId, before, after, session) => trackDeal(orgId, before, after, session),
})

/** @typedef {import('../types/index.js').AuthUser} AuthUser */

export const { list, getById, remove } = crud
/** @typedef {{ key: string, label: string, order: number, closes: import('../utils/pipeline.js').ClosingStatus | null }} Stage */

/** Orgs already warned about unflagged closing stages, so the warning is logged once per org and process. */
const warnedUnflagged = new Set()

/**
 * The org's pipeline stages (stage keys are only meaningful per org) and its currency.
 * @param {unknown} orgId
 * @returns {Promise<{ stages: Stage[], currency: string }>}
 * @throws {import('../utils/http.js').AppError} 404 when the org document is gone
 */
export async function pipelineOf(orgId) {
  const org = await Organization.findById(orgId).select('pipelineStages currency')
  if (!org) throw notFound('Organization not found.')
  // The one place a stage's `closes` is read (utils/pipeline.js): the rest of this file sees it settled.
  const stages = org.pipelineStages.map((s) => ({ key: s.key, label: s.label, order: s.order, closes: closesOf(s) }))
  if (org.pipelineStages.some(isUnflaggedClosing) && !warnedUnflagged.has(String(orgId))) {
    warnedUnflagged.add(String(orgId))
    logger.warn(
      { orgId: String(orgId) },
      'pipeline stages carry no `closes` flag: closing on the keys won/lost. Run scripts/backfill-closing-stages.js --apply',
    )
  }
  return { stages, currency: org.currency }
}

/**
 * Same `field: message` shape validate() gives Zod errors, so a bad stage
 * reads like any other bad field.
 * @param {Stage[]} stages
 * @param {string} stageKey
 * @returns {Stage}
 * @throws {import('../utils/http.js').AppError} 400 VALIDATION_ERROR
 */
function stageIn(stages, stageKey) {
  const stage = stages.find((s) => s.key === stageKey)
  if (!stage)
    throw badRequest(`stageKey: "${stageKey}" is not a stage in this organization's pipeline.`, 'VALIDATION_ERROR')
  return stage
}

/**
 * Records that a deal has just entered `stageKey`, inside the caller's transaction, after the deal's own write. The
 * stage must still exist, and the write touches the org's pipeline revision, which removing a stage also touches: of a
 * move into a stage and that stage's removal at the same time, one hits a write conflict. The transaction reruns it,
 * and the rerun sees the other's result: the stage is gone (this 409), or holds a deal (the removal's 409).
 * Every move or create of a deal therefore writes the org document, so moves within one org serialize on it; at CRM
 * volumes that is a retry now and then, not a queue.
 * @param {unknown} orgId
 * @param {string} stageKey
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 409 CONFLICT
 */
async function claimStage(orgId, stageKey, session) {
  const { matchedCount } = await Organization.updateOne(
    { _id: orgId, 'pipelineStages.key': stageKey },
    { $inc: { pipelineRev: 1 } },
    { session },
  )
  if (!matchedCount) throw conflict('The pipeline changed while this deal was being saved. Reload and try again.')
}

/**
 * A new deal goes in the requested stage, which must be one of the org's,
 * or else the org's first stage (lowest `order`), never a hardcoded key; in
 * the requested currency, or else the org's.
 * Also the only way any code creates a deal (lead conversion included), so
 * these rules and close-on-create can't be skipped.
 * @param {AuthUser} actor
 * @param {import('../schemas/deals.js').DealCreateInput & { convertedFromLeadId?: unknown }} body
 * @param {import('./activityLogService.js').WriteOptions} [options] Pass a session to create inside the caller's
 *   transaction; without one the deal, its audit entries and its notification commit in one of their own.
 * @returns {Promise<import('mongoose').HydratedDocument<import('../models/Deal.js').DealRecord>>}
 * @throws {import('../utils/http.js').AppError} 400 VALIDATION_ERROR, 400 INVALID_OWNER, 404
 */
export async function create(actor, body, { session } = {}) {
  // Mongoose reruns the callback after a transient error, so it only touches the database through `tx`.
  if (!session) return Deal.db.transaction((tx) => create(actor, body, { session: tx }))
  const { stages, currency } = await pipelineOf(actor.orgId)
  const first = [...stages].sort((a, b) => a.order - b.order)[0]
  const stageKey = body.stageKey ?? first?.key
  if (!stageKey) throw badRequest('stageKey: this organization has no pipeline stages.', 'VALIDATION_ERROR')
  const toStage = stageIn(stages, stageKey)
  const deal = await crud.create(actor, { ...body, currency: body.currency ?? currency, stageKey }, { session })
  const closing = toStage.closes
  deal.stageKey = toStage.key
  if (closing) Object.assign(deal, { status: closing, closedAt: new Date() })
  // A deal created in an open stage is already in that state: no second write.
  if (deal.isModified()) {
    deal.version = (deal.version ?? 1) + 1
    await deal.save({ session })
  }
  await claimStage(actor.orgId, toStage.key, session)
  await recordStage(deal, toStage, actor, { isCreate: true, session })
  return deal
}

/** @typedef {import('./stageTotalsService.js').StageGroup} BoardGroup */

/**
 * One owner's deals grouped by stage and currency: a $group on {orgId, ownerId, ...} that the owner's board indexes cover.
 * @param {{ orgId: mongoose.Types.ObjectId, ownerId?: mongoose.Types.ObjectId }} match
 * @returns {Promise<BoardGroup[]>}
 */
async function groupDeals(match) {
  const rows = await Deal.aggregate(
    /** @type {import('mongoose').PipelineStage[]} */ ([
      { $match: match },
      {
        $group: {
          _id: { stageKey: '$stageKey', currency: '$currency' },
          count: { $sum: 1 },
          value: { $sum: '$value' },
        },
      },
    ]),
  )
  return /** @type {BoardGroup[]} */ (rows)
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
        .reduce((/** @type {CurrencyTotal[]} */ all, g) => {
          const t = all.find((x) => x.currency === g._id.currency)
          if (t) t.value += g.value
          else all.push({ currency: g._id.currency, value: g.value })
          return all
        }, [])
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

/**
 * Everything but the stage. A stage change has side effects (status,
 * closedAt, the audit log, the won/lost notification) that only moveStage
 * performs, so the plain update refuses stageKey outright rather than
 * silently skipping them. Checked before the write: the answer depends only
 * on the body, so it reveals nothing about the deal.
 * @param {AuthUser} actor
 * @param {string} id
 * @param {import('../schemas/deals.js').DealUpdateInput} body
 * @returns {Promise<import('mongoose').HydratedDocument<import('../models/Deal.js').DealRecord>>}
 * @throws {import('../utils/http.js').AppError} 400 VALIDATION_ERROR, 403, 404
 */
export async function update(actor, id, body) {
  if (body.stageKey !== undefined) {
    throw badRequest("stageKey: use PATCH /deals/:id/move-stage to change a deal's stage.", 'VALIDATION_ERROR')
  }
  return crud.update(actor, id, body)
}

/**
 * One conditional write: the deal changes only while it is still in the stage this request read it in, and its audit
 * entry and notification are written in the same transaction. Of two moves at once, one wins; the other finds the
 * deal moved and gets 409 CONFLICT, having written nothing. A move to the stage the deal is already in does nothing.
 * With `fields` the deal's other fields are updated in the same transaction (the edit dialog's one save): if either
 * half fails, neither is kept.
 * @param {AuthUser} actor
 * @param {string} dealId
 * @param {string} stageKey Must be one of the org's pipeline stage keys.
 * @param {string} [wonLostReason] Kept only when moving to a closing stage.
 * @param {Record<string, unknown>} [fields] A validated update body without `stageKey`.
 * @returns {Promise<import('mongoose').HydratedDocument<import('../models/Deal.js').DealRecord>>}
 * @throws {import('../utils/http.js').AppError} 400 VALIDATION_ERROR, 403, 404, 409 CONFLICT
 */
export async function moveStage(actor, dealId, stageKey, wonLostReason, fields) {
  const { orgId } = actor
  const scope = { orgId, ...scopeFor(actor, 'deal', 'write') }
  // Access first, so a 403/404 never depends on what stage was asked for.
  const deal = await Deal.findOne({ _id: dealId, ...scope })
  if (!deal) throw await missOrForbidden(Deal, actor, dealId)

  const toStage = stageIn((await pipelineOf(orgId)).stages, stageKey)
  if (deal.stageKey === toStage.key) return fields ? crud.update(actor, dealId, fields) : deal

  // Mongoose reruns the callback on a transient error (a write conflict with a parallel move); the rerun's filter
  // then misses, and that is the 409 below.
  return Deal.db.transaction(async (session) => {
    const moved = await Deal.findOneAndUpdate(
      { _id: dealId, ...scope, stageKey: deal.stageKey },
      stageChange(toStage, wonLostReason),
      { returnDocument: 'after', runValidators: true, session },
    )
    if (!moved) {
      // Still ours but not where we read it: someone moved it first. Gone or no longer ours: the usual 404 / 403.
      if (await Deal.exists({ _id: dealId, ...scope })) {
        throw conflict('This deal was moved by someone else. Reload it and try again.')
      }
      throw await missOrForbidden(Deal, actor, dealId)
    }
    await claimStage(orgId, toStage.key, session)
    await enqueueIndex(orgId, 'deal', moved._id, 'index', { session })
    // Value and currency are what the write just saw (a move leaves them alone): the deal leaves the stage it was
    // claimed in and enters the new one.
    await trackDeal(orgId, { stageKey: deal.stageKey, currency: moved.currency, value: moved.value }, moved, session)
    await recordStage(moved, toStage, actor, { isCreate: false, session })
    return fields ? crud.update(actor, dealId, fields, { session }) : moved
  })
}

/**
 * The update for a deal entering `toStage`: a closing stage closes it (status, closedAt, the reason if given, else none
 * left over from an earlier close); any other stage reopens it and clears all three.
 * @param {Stage} toStage
 * @param {string} [wonLostReason]
 * @returns {import('mongoose').UpdateQuery<import('../models/Deal.js').DealRecord>}
 */
function stageChange(toStage, wonLostReason) {
  const closing = toStage.closes
  if (!closing) {
    return {
      $set: { stageKey: toStage.key, status: 'open' },
      $unset: { closedAt: '', wonLostReason: '' },
      $inc: { version: 1 },
    }
  }
  const $set = { stageKey: toStage.key, status: closing, closedAt: new Date() }
  const $inc = { version: 1 }
  return wonLostReason ? { $set: { ...$set, wonLostReason }, $inc } : { $set, $unset: { wonLostReason: '' }, $inc }
}

/**
 * The audit entry and the won/lost notification for a deal that has just entered `toStage`. A move is always logged;
 * a creation is already logged by the CRUD factory, so only one that closes the deal gets an entry of its own.
 * @param {{ _id: unknown, title: string, ownerId: unknown, version?: number | null }} deal
 * @param {Stage} toStage
 * @param {AuthUser} actor
 * @param {{ isCreate: boolean, session?: import('mongoose').ClientSession }} options
 * @returns {Promise<void>}
 */
async function recordStage(deal, toStage, actor, { isCreate, session }) {
  const closing = toStage.closes
  if (!isCreate || closing) {
    await logActivity(
      {
        orgId: actor.orgId,
        userId: actor.id,
        action: isCreate ? 'close' : 'move-stage',
        entityType: 'deal',
        entityId: /** @type {import('mongoose').Types.ObjectId} */ (deal._id),
        record: deal,
        message: isCreate
          ? `Created deal "${deal.title}" in ${toStage.label}`
          : `Moved deal "${deal.title}" to ${toStage.label}`,
      },
      { session },
    )
  }

  if (closing) {
    await notify(
      {
        orgId: actor.orgId,
        userId: /** @type {import('mongoose').Types.ObjectId} */ (deal.ownerId),
        entityType: 'deal',
        entityId: /** @type {import('mongoose').Types.ObjectId} */ (deal._id),
        message: `Deal "${deal.title}" was marked ${toStage.key}.`,
      },
      { session },
    )
  }
}
