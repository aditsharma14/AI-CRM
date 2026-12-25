// @ts-check
// What the webhook admin actions share: loading an endpoint of the actor's org (a 404 for another org's), and the audit
// entry of an admin action on one.
import WebhookEndpoint from '../models/WebhookEndpoint.js'
import { notFound } from '../utils/http.js'
import { logAdmin } from './activityLogService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('mongoose').HydratedDocument<import('../models/WebhookEndpoint.js').WebhookEndpointRecord>} EndpointDoc */

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @param {import('mongoose').ClientSession} [session] Read inside the caller's transaction.
 * @returns {Promise<EndpointDoc>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function load(actor, id, session) {
  const doc = await WebhookEndpoint.findOne({ _id: id, orgId: actor.orgId }).session(session ?? null)
  if (!doc) throw notFound('Webhook endpoint not found.')
  return doc
}

/**
 * The audit entry of an admin action on an endpoint. It names the host only: the path and query of a URL can hold a token,
 * and the secret never reaches it (audit R2-03).
 * @param {AuthUser} actor
 * @param {string} action
 * @param {{ _id: unknown, url: string }} doc
 * @param {string} what The message, with `{host}` where the host goes.
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<void>}
 */
export function audit(actor, action, doc, what, session) {
  let host = 'an endpoint'
  try {
    host = new URL(doc.url).host
  } catch {
    // The URL was checked when it was saved; an unreadable one still gets its entry.
  }
  return logAdmin(
    {
      orgId: actor.orgId,
      userId: actor.id,
      action,
      entityType: 'webhook',
      entityId: /** @type {import('mongoose').Types.ObjectId} */ (doc._id),
      message: what.replace('{host}', host),
    },
    { session },
  )
}
