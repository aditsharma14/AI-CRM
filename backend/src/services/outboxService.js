// @ts-check
// The transactional outbox: emitEvent() writes an OutboxEvent through the caller's session, so the event commits or rolls
// back with the write it describes. activityLogService.logActivity calls it, which makes "every CRM mutation is
// logged" (CLAUDE.md rule 6) and "every CRM mutation emits an event" the same rule; tests/outbox.test.js lists the routes.
import Activity from '../models/Activity.js'
import { Company, Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import Note from '../models/Note.js'
import OutboxEvent from '../models/OutboxEvent.js'

/** @typedef {import('mongoose').Types.ObjectId} ObjectId */

const MODELS = /** @type {const} */ ({
  lead: Lead,
  contact: Contact,
  company: Company,
  deal: Deal,
  activity: Activity,
  note: Note,
})

/** The audit log's action word, as an event's past tense. */
const PAST = /** @type {Record<string, string>} */ ({
  create: 'created',
  update: 'updated',
  delete: 'deleted',
  convert: 'converted',
  toggle: 'toggled',
  close: 'closed',
  'move-stage': 'stage_changed',
})

/**
 * @param {string} entityType
 * @param {string} action
 * @returns {string} e.g. "lead.created"
 */
export const eventType = (entityType, action) => `${entityType}.${PAST[action] ?? action.replace(/\W+/g, '_')}`

/**
 * @param {unknown} doc
 * @returns {Record<string, unknown>} plain JSON: ids and dates as strings, no __v and no orgId (the event has it)
 */
function plain(doc) {
  const { __v, orgId, ...rest } = JSON.parse(JSON.stringify(doc))
  void __v
  void orgId
  return rest
}

/**
 * @param {{ orgId: string | ObjectId, type: string, aggregateType: string, aggregateId: string | ObjectId, payload: unknown }} event
 * @param {{ session?: import('mongoose').ClientSession }} [options] The write's transaction.
 * @returns {Promise<void>}
 */
export async function emitEvent({ orgId, type, aggregateType, aggregateId, payload }, { session } = {}) {
  // Two writes to one record conflict on the record itself, so the next version cannot be taken twice; the unique index
  // is the backstop.
  const last = await OutboxEvent.findOne({ orgId, aggregateId })
    .sort({ version: -1 })
    .select('version')
    .session(session ?? null)
    .lean()
  await OutboxEvent.create(
    [{ orgId, type, aggregateType, aggregateId, version: (last?.version ?? 0) + 1, payload: plain(payload) }],
    { session },
  )
}

/**
 * The event for an audited CRM write: the record is read back inside the transaction, so the payload is what was
 * committed (a delete carries only its id).
 * @param {{ orgId: string | ObjectId, action: string, entityType: keyof typeof MODELS, entityId: string | ObjectId }} entry
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
export async function emitForWrite({ orgId, action, entityType, entityId }, { session } = {}) {
  const Model = /** @type {import('mongoose').Model<any>} */ (MODELS[entityType])
  const doc =
    action === 'delete'
      ? null
      : await Model.findOne({ _id: entityId, orgId })
          .session(session ?? null)
          .lean()
  await emitEvent(
    {
      orgId,
      type: eventType(entityType, action),
      aggregateType: entityType,
      aggregateId: entityId,
      payload: doc ?? { _id: entityId },
    },
    { session },
  )
}
