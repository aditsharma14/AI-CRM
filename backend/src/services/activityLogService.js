// @ts-check
// Single choke point for writing to Logs: logActivity() and notify().
import { ActivityLog, Notification } from '../models/Logs.js'
import { emitForWrite } from './outboxService.js'

/** @typedef {import('mongoose').Types.ObjectId} ObjectId */
/** @typedef {'lead' | 'contact' | 'company' | 'deal' | 'activity' | 'note' | 'webhook'} LoggedEntity */
/** @typedef {'webhook' | 'member' | 'invite' | 'team' | 'pipeline' | 'org' | 'email_template'} AdminEntity */

/**
 * @typedef {object} LogEntry
 * @property {string | ObjectId} orgId
 * @property {string | ObjectId} userId Who acted (audit log) or who is told (notification).
 * @property {LoggedEntity} entityType
 * @property {string | ObjectId} entityId
 * @property {string} message
 */

/**
 * @typedef {object} WriteRecord
 * @property {{ version?: number | null }} record The record as the write left it (as it was, for a delete): the
 *   outbox event's payload and version come from it, so the event costs no extra read.
 */

/**
 * @typedef {object} WriteOptions
 * @property {import('mongoose').ClientSession} [session] Write inside this transaction, so the entry rolls back with it.
 */

/**
 * Audit trail — who did what, to which record, when. Never mutated after insert.
 * @param {LogEntry & WriteRecord & { action: string }} entry A logged write also leaves an OutboxEvent.
 * @param {WriteOptions} [options]
 * @returns {Promise<void>}
 */
export async function logActivity({ orgId, userId, action, entityType, entityId, message, record }, { session } = {}) {
  // Array form: Model.create only accepts a session that way.
  await ActivityLog.create([{ orgId, userId, action, entityType, entityId, message }], { session })
  // The same transaction, the same rule: a logged write is an announced write (outboxService).
  await emitForWrite({ orgId, action, entityType, entityId, record }, { session })
}

/**
 * Audit entry for an action that is not one record's write: a CSV export, a finished import, a revoked invite.
 * @param {{ orgId: string | ObjectId, userId: string | ObjectId, action: 'import' | 'export' | 'invite_revoked', message: string }} entry
 * @param {WriteOptions} [options]
 * @returns {Promise<void>}
 */
export async function logBulk({ orgId, userId, action, message }, { session } = {}) {
  await ActivityLog.create([{ orgId, userId, action, message }], { session })
}

/**
 * In-app notification for one specific user.
 * @param {LogEntry} entry
 * @param {WriteOptions} [options]
 * @returns {Promise<void>}
 */
export async function notify({ orgId, userId, entityType, entityId, message }, { session } = {}) {
  await Notification.create([{ orgId, userId, entityType, entityId, message }], { session })
}

/**
 * A short, human-readable label for whatever record just changed.
 * @param {{ _id?: unknown, name?: unknown, title?: unknown, body?: unknown } | null | undefined} doc
 * @returns {string}
 */
export function labelFor(doc) {
  // Same precedence as the original `name ?? title ?? (body ? … : _id)`:
  // name/title win whenever present (even ''), body only when non-empty.
  if (typeof doc?.name === 'string') return doc.name
  if (typeof doc?.title === 'string') return doc.title
  if (typeof doc?.body === 'string' && doc.body) return `${doc.body.slice(0, 40)}…`
  return String(doc?._id ?? '')
}

/**
 * Audit entry for an admin action (a webhook, a member, a team, the pipeline, the org profile, an email template): who did
 * it, to what, and in words, never a secret or a token (audit R2-03). Pass the write's `session`, so the entry rolls back
 * with the write.
 * @param {{ orgId: string | ObjectId, userId: string | ObjectId, action: string, entityType: AdminEntity, entityId: string | ObjectId, message: string }} entry
 * @param {WriteOptions} [options]
 * @returns {Promise<void>}
 */
export async function logAdmin({ orgId, userId, action, entityType, entityId, message }, { session } = {}) {
  await ActivityLog.create([{ orgId, userId, action, entityType, entityId, message }], { session })
}
