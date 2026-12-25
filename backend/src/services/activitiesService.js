// @ts-check
// Tasks and calendar events: listing by type/date, scoped writes, the done/open toggle.
import Activity from '../models/Activity.js'
import { missOrForbidden, scopeFor } from '../policies/ownership.js'
import { entityModel, scopedPopulate } from '../policies/references.js'
import { endsAfterStart } from '../schemas/activities.js'
import { badRequest } from '../utils/http.js'
import { logActivity } from './activityLogService.js'
import { createCrudService } from './crudService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('../types/index.js').PageMeta} PageMeta */
/** @typedef {import('mongoose').HydratedDocument<import('../models/Activity.js').ActivityRecord>} ActivityDoc */

// get/create/update/remove come from the factory, scoped by assigneeId; each is audit-logged with the activity's own
// type in the message ("Created task ..."), in the same transaction as the write.
export const crud = createCrudService(Activity, {
  resource: 'activity',
  activityLabel: 'Activity',
  describe: (doc) => `${doc.type} "${doc.title}"`,
  populate: { path: 'assigneeId', select: 'name' },
  references: (body) => {
    const linkedTo = /** @type {{ entityType?: unknown, entityId?: unknown } | undefined} */ (body.linkedTo)
    if (!linkedTo) return []
    const model = entityModel('linkedTo.entityType', linkedTo.entityType)
    return [{ field: 'linkedTo.entityId', model, ids: linkedTo.entityId, lock: true }]
  },
})

/**
 * Filters by type/status/assignee and a date range on whichever date field the type uses.
 * @param {AuthUser} actor
 * @param {import('../schemas/activities.js').ActivityListQuery} query
 * @returns {Promise<{ items: ActivityDoc[], meta: PageMeta }>}
 */
export async function list(actor, { page, limit, type, status, assigneeId, entityType, entityId, dateFrom, dateTo }) {
  /** @type {Record<string, unknown>} */
  const filter = { orgId: actor.orgId, ...scopeFor(actor, 'activity', 'read') }
  if (type) filter.type = type
  if (status) filter.status = status
  if (assigneeId) filter.assigneeId = assigneeId
  if (entityType && entityId)
    Object.assign(filter, { 'linkedTo.entityType': entityType, 'linkedTo.entityId': entityId })

  // Tasks live on dueDate; calendar events live on startAt — filter
  // whichever date field this request's type actually uses.
  const dateField = type === 'task' ? 'dueDate' : 'startAt'
  if (dateFrom || dateTo) {
    /** @type {{ $gte?: Date, $lte?: Date }} */
    const range = {}
    if (dateFrom) range.$gte = new Date(dateFrom)
    if (dateTo) range.$lte = new Date(dateTo)
    filter[dateField] = range
  }

  const skip = (page - 1) * limit
  const [items, total] = await Promise.all([
    Activity.find(filter)
      .sort({ [dateField]: 1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate(scopedPopulate({ path: 'assigneeId', select: 'name' }, actor.orgId)),
    Activity.countDocuments(filter),
  ])
  return { items, meta: { page, limit, total, hasMore: skip + items.length < total } }
}

/**
 * Factory create (owner rules, same-org assignee check), which logs the type-aware message in its own transaction.
 * @param {AuthUser} actor
 * @param {import('../schemas/activities.js').ActivityCreateInput} body
 * @param {import('./activityLogService.js').WriteOptions} [options] Pass a session to create inside a transaction.
 * @returns {Promise<ActivityDoc>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_OWNER
 */
export async function create(actor, body, options) {
  return crud.create(actor, body, options)
}

/**
 * Factory update, plus the one rule a body alone cannot show: an event cannot end before it starts, also when the PATCH
 * carries only one of the two (checked against the stored record, in the write's own transaction, so a save that lands
 * in between conflicts instead of passing it).
 * @param {AuthUser} actor
 * @param {string} id
 * @param {import('../schemas/activities.js').ActivityUpdateInput} body
 * @param {import('./activityLogService.js').WriteOptions} [options]
 * @returns {Promise<ActivityDoc>}
 * @throws {import('../utils/http.js').AppError} 400 VALIDATION_ERROR, 403, 404
 */
export async function update(actor, id, body, options = {}) {
  const oneSide = (body.startAt === undefined) !== (body.endAt === undefined)
  if (!oneSide) return crud.update(actor, id, body, options)
  return Activity.db.transaction(async (session) => {
    const stored = await Activity.findOne({ _id: id, orgId: actor.orgId }, { startAt: 1, endAt: 1 })
      .session(options.session ?? session)
      .lean()
    const startAt = body.startAt === undefined ? stored?.startAt : body.startAt
    const endAt = body.endAt === undefined ? stored?.endAt : body.endAt
    if (!endsAfterStart({ startAt, endAt })) {
      throw badRequest('endAt: must not be before startAt', 'VALIDATION_ERROR')
    }
    return crud.update(actor, id, body, { session: options.session ?? session })
  })
}

/**
 * Flips done/open and logs it ("Marked task ... as done" / "Reopened task ..."), in one transaction.
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<ActivityDoc>}
 * @throws {import('../utils/http.js').AppError} 403, 404
 */
export async function toggleStatus(actor, id) {
  // Mongoose reruns the callback after a transient error: it reads the status afresh each time and keeps no state.
  return Activity.db.transaction(async (session) => {
    const doc = await Activity.findOne({
      _id: id,
      orgId: actor.orgId,
      ...scopeFor(actor, 'activity', 'write'),
    }).session(session)
    if (!doc) throw await missOrForbidden(Activity, actor, id)
    doc.status = doc.status === 'done' ? 'open' : 'done'
    doc.version = (doc.version ?? 1) + 1
    await doc.save({ session })
    await logActivity(
      {
        orgId: actor.orgId,
        userId: actor.id,
        action: 'toggle',
        entityType: 'activity',
        entityId: doc._id,
        record: doc,
        message: `${doc.status === 'done' ? 'Marked' : 'Reopened'} ${doc.type} "${doc.title}"${doc.status === 'done' ? ' as done' : ''}`,
      },
      { session },
    )
    return doc
  })
}
