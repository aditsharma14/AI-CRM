// @ts-check
// The transactional outbox: emitEvent() writes an OutboxEvent through the caller's session, so the event commits or rolls
// back with the write it describes. activityLogService.logActivity calls it, which makes "every CRM mutation is
// logged" (CLAUDE.md rule 6) and "every CRM mutation emits an event" the same rule; tests/outbox.test.js lists the routes.
import OutboxEvent from '../models/OutboxEvent.js'
import { currentTraceparent } from '../telemetry/tracing.js'

/** @typedef {import('mongoose').Types.ObjectId} ObjectId */

/** The audit log's action word, as an event's past tense. */
/**
 * @param {string} action
 * @returns {string | undefined}
 */
function past(action) {
  return /** @type {Record<string, string>} */ ({
    create: 'created',
    update: 'updated',
    delete: 'deleted',
    convert: 'converted',
    toggle: 'toggled',
    close: 'closed',
    'move-stage': 'stage_changed',
  })[action]
}

/**
 * @param {string} entityType
 * @param {string} action
 * @returns {string} e.g. "lead.created"
 */
export const eventType = (entityType, action) => `${entityType}.${past(action) ?? action.replace(/\W+/g, '_')}`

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
 * @param {{ orgId: string | ObjectId, type: string, aggregateType: string, aggregateId: string | ObjectId, version: number, payload: unknown }} event
 * @param {{ session?: import('mongoose').ClientSession }} [options] The write's transaction.
 * @returns {Promise<void>}
 */
export async function emitEvent({ orgId, type, aggregateType, aggregateId, version, payload }, { session } = {}) {
  // The version comes from the aggregate's own write ($inc in its update), so two events of one record cannot share one:
  // the writes conflict first, and the unique index is the backstop.
  await OutboxEvent.create(
    [{ orgId, type, aggregateType, aggregateId, version, payload: plain(payload), traceparent: currentTraceparent() }],
    { session },
  )
}

/**
 * The event for an audited CRM write, built from the record the write returned: no read of its own. A delete carries
 * only the id, at the version after the last one.
 * @param {{ orgId: string | ObjectId, action: string, entityType: string, entityId: string | ObjectId, record: { version?: number | null } }} entry
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
export async function emitForWrite({ orgId, action, entityType, entityId, record }, { session } = {}) {
  const deleted = action === 'delete'
  await emitEvent(
    {
      orgId,
      type: eventType(entityType, action),
      aggregateType: entityType,
      aggregateId: entityId,
      version: deleted ? (record.version ?? 0) + 1 : (record.version ?? 1),
      payload: deleted ? { _id: entityId } : record,
    },
    { session },
  )
}
