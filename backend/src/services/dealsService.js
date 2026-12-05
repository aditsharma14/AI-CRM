// @ts-check
// Stage-transition validation, win/loss side effects, logging/notifying.
import { Company, Contact } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import Organization from '../models/Organization.js'
import { missOrForbidden, scopeFor } from '../policies/ownership.js'
import { dealList } from '../schemas/deals.js'
import { badRequest, conflict, notFound } from '../utils/http.js'
import { logActivity, notify } from './activityLogService.js'
import { createCrudService } from './crudService.js'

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
  references: (body) => [
    { field: 'companyId', model: Company, ids: body.companyId },
    { field: 'contactIds', model: Contact, ids: body.contactIds },
  ],
})

/** @typedef {import('../types/index.js').AuthUser} AuthUser */

export const { list, getById, remove } = crud
/** @typedef {{ key: string, label: string, order: number }} Stage */

/**
 * The org's pipeline stages (stage keys are only meaningful per org) and its currency.
 * @param {unknown} orgId
 * @returns {Promise<{ stages: Stage[], currency: string }>}
 * @throws {import('../utils/http.js').AppError} 404 when the org document is gone
 */
async function pipelineOf(orgId) {
  const org = await Organization.findById(orgId).select('pipelineStages currency')
  if (!org) throw notFound('Organization not found.')
  return { stages: org.pipelineStages, currency: org.currency }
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
 * A new deal goes in the requested stage, which must be one of the org's,
 * or else the org's first stage (lowest `order`), never a hardcoded key; in
 * the requested currency, or else the org's.
 * Also the only way any code creates a deal (lead conversion included), so
 * these rules and close-on-create can't be skipped.
 * @param {AuthUser} actor
 * @param {import('../schemas/deals.js').DealCreateInput & { convertedFromLeadId?: unknown }} body
 * @param {import('./activityLogService.js').WriteOptions} [options] Pass a session to create inside a transaction.
 * @returns {Promise<import('mongoose').HydratedDocument<import('../models/Deal.js').DealRecord>>}
 * @throws {import('../utils/http.js').AppError} 400 VALIDATION_ERROR, 400 INVALID_OWNER, 404
 */
export async function create(actor, body, { session } = {}) {
  const { stages, currency } = await pipelineOf(actor.orgId)
  const first = [...stages].sort((a, b) => a.order - b.order)[0]
  const stageKey = body.stageKey ?? first?.key
  if (!stageKey) throw badRequest('stageKey: this organization has no pipeline stages.', 'VALIDATION_ERROR')
  const toStage = stageIn(stages, stageKey)
  const deal = await crud.create(actor, { ...body, currency: body.currency ?? currency, stageKey }, { session })
  const closing = closesAs(toStage)
  deal.stageKey = toStage.key
  if (closing) Object.assign(deal, { status: closing, closedAt: new Date() })
  // A deal created in an open stage is already in that state: no second write.
  if (deal.isModified()) await deal.save({ session })
  await recordStage(deal, toStage, actor, { isCreate: true, session })
  return deal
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
 * @param {AuthUser} actor
 * @param {string} dealId
 * @param {string} stageKey Must be one of the org's pipeline stage keys.
 * @param {string} [wonLostReason] Kept only when moving to a closing stage.
 * @returns {Promise<import('mongoose').HydratedDocument<import('../models/Deal.js').DealRecord>>}
 * @throws {import('../utils/http.js').AppError} 400 VALIDATION_ERROR, 403, 404, 409 CONFLICT
 */
export async function moveStage(actor, dealId, stageKey, wonLostReason) {
  const { orgId } = actor
  const scope = { orgId, ...scopeFor(actor, 'deal', 'write') }
  // Access first, so a 403/404 never depends on what stage was asked for.
  const deal = await Deal.findOne({ _id: dealId, ...scope })
  if (!deal) throw await missOrForbidden(Deal, actor, dealId)

  const toStage = stageIn((await pipelineOf(orgId)).stages, stageKey)
  if (deal.stageKey === toStage.key) return deal

  // Mongoose reruns the callback on a transient error (a write conflict with a parallel move); the rerun's filter
  // then misses, and that is the 409 below.
  return Deal.db.transaction(async (session) => {
    const moved = await Deal.findOneAndUpdate(
      { _id: dealId, ...scope, stageKey: deal.stageKey },
      stageChange(toStage, wonLostReason),
      { returnDocument: 'after', session },
    )
    if (!moved) {
      // Still ours but not where we read it: someone moved it first. Gone or no longer ours: the usual 404 / 403.
      if (await Deal.exists({ _id: dealId, ...scope })) {
        throw conflict('This deal was moved by someone else. Reload it and try again.')
      }
      throw await missOrForbidden(Deal, actor, dealId)
    }
    await recordStage(moved, toStage, actor, { isCreate: false, session })
    return moved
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
  const closing = closesAs(toStage)
  if (!closing) {
    return { $set: { stageKey: toStage.key, status: 'open' }, $unset: { closedAt: '', wonLostReason: '' } }
  }
  const $set = { stageKey: toStage.key, status: closing, closedAt: new Date() }
  return wonLostReason ? { $set: { ...$set, wonLostReason } } : { $set, $unset: { wonLostReason: '' } }
}

// Closing is keyed on these two keys, whatever an org labels them. Kept
// hardcoded until S2.7 (docs/known-issues.md).
const CLOSING_KEYS = ['won', 'lost']

/**
 * @param {Stage} stage
 * @returns {'won' | 'lost' | null} The status a deal gets in this stage, or null if the stage doesn't close it.
 */
function closesAs(stage) {
  // Boundary cast: includes() proved the key is 'won' or 'lost'; tsc can't narrow through it.
  return CLOSING_KEYS.includes(stage.key) ? /** @type {'won' | 'lost'} */ (stage.key) : null
}

/**
 * The audit entry and the won/lost notification for a deal that has just entered `toStage`. A move is always logged;
 * a creation is already logged by the CRUD factory, so only one that closes the deal gets an entry of its own.
 * @param {{ _id: unknown, title: string, ownerId: unknown }} deal
 * @param {Stage} toStage
 * @param {AuthUser} actor
 * @param {{ isCreate: boolean, session?: import('mongoose').ClientSession }} options
 * @returns {Promise<void>}
 */
async function recordStage(deal, toStage, actor, { isCreate, session }) {
  const closing = closesAs(toStage)
  if (!isCreate || closing) {
    await logActivity(
      {
        orgId: actor.orgId,
        userId: actor.id,
        action: isCreate ? 'close' : 'move-stage',
        entityType: 'deal',
        entityId: /** @type {import('mongoose').Types.ObjectId} */ (deal._id),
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
