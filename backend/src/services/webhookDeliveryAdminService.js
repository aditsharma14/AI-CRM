// @ts-check
// The delivery log of a webhook endpoint, for its admins: list, redeliver, purge the dead ones. A sender removed or
// demoted since `auth` changes nothing (the standing check opens each write's transaction; audit N5-01, ADR 0037).
import WebhookDelivery from '../models/WebhookDelivery.js'
import { notFound } from '../utils/http.js'
import { assertActorStillMay, rolesThatMay } from './actorStanding.js'
import { audit, load } from './webhookSupport.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @param {import('../schemas/integrations.js').DeliveryListInput} query
 * @returns {Promise<Record<string, unknown>[]>} Newest first. The body is left out of the list (it can be large).
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function listDeliveries(actor, id, { state, limit }) {
  const endpoint = await load(actor, id)
  return WebhookDelivery.find({ orgId: actor.orgId, endpointId: endpoint._id, ...(state ? { state } : {}) })
    .select('-body -traceparent -lockedBy -lockedUntil')
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean()
}

/**
 * Sends a delivery again: attempts start over, the order rule still applies. Any state may be redelivered.
 * @param {AuthUser} actor
 * @param {string} id
 * @param {string} deliveryId
 * @returns {Promise<Record<string, unknown>>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function redeliver(actor, id, deliveryId) {
  return WebhookDelivery.db.transaction(async (session) => {
    await assertActorStillMay(actor, rolesThatMay('integrations', 'manage'), session)
    const endpoint = await load(actor, id, session)
    const doc = await WebhookDelivery.findOneAndUpdate(
      { _id: deliveryId, orgId: actor.orgId, endpointId: endpoint._id, state: { $ne: 'running' } },
      {
        $set: {
          state: 'queued',
          attempts: 0,
          nextAttemptAt: new Date(),
          lastError: null,
          lastStatus: null,
          finishedAt: null,
        },
        $unset: { expireAt: 1 },
        $inc: { redeliveries: 1 },
      },
      { returnDocument: 'after', session },
    )
      .select('-body -traceparent -lockedBy -lockedUntil')
      .lean()
    if (!doc) throw notFound('Delivery not found.')
    await audit(actor, 'webhook_redeliver', endpoint, `Redelivered an event to webhook endpoint {host}`, session)
    return doc
  })
}

/**
 * Deletes the endpoint's dead deliveries.
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<{ purged: number }>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function purgeDead(actor, id) {
  return WebhookDelivery.db.transaction(async (session) => {
    await assertActorStillMay(actor, rolesThatMay('integrations', 'manage'), session)
    const endpoint = await load(actor, id, session)
    const { deletedCount } = await WebhookDelivery.deleteMany(
      { orgId: actor.orgId, endpointId: endpoint._id, state: 'dead' },
      { session },
    )
    await audit(
      actor,
      'webhook_purge_dead',
      endpoint,
      `Purged ${deletedCount} dead deliveries of webhook endpoint {host}`,
      session,
    )
    return { purged: deletedCount }
  })
}
