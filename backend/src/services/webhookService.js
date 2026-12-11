// @ts-check
// Webhook endpoints of one organization: create, change, rotate the secret, delete, the delivery log, redeliver. Every
// query carries actor.orgId; another org's id is a 404 like an unknown one. A secret leaves this file once, in the
// answer to create or rotate, and is stored sealed.
import { env } from '../config/index.js'
import WebhookDelivery from '../models/WebhookDelivery.js'
import WebhookEndpoint, { MAX_ENDPOINTS_PER_ORG } from '../models/WebhookEndpoint.js'
import { conflict, notFound } from '../utils/http.js'
import { assertPublicUrl } from '../utils/ssrf.js'
import { newSecret, seal } from '../utils/webhookCrypto.js'
import { ALL_EVENTS, EVENT_TYPES } from '../utils/webhookEvents.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('mongoose').HydratedDocument<import('../models/WebhookEndpoint.js').WebhookEndpointRecord>} EndpointDoc */

/**
 * What the API shows of an endpoint: never the sealed secrets.
 * @param {EndpointDoc} doc
 * @returns {Record<string, unknown>}
 */
export function publicView(doc) {
  const previous = doc.secrets.find((s, i) => i > 0 && s.expiresAt)
  return {
    _id: doc._id,
    url: doc.url,
    description: doc.description,
    events: doc.events,
    active: doc.active,
    secretHint: doc.secretHint,
    previousSecretExpiresAt: previous?.expiresAt ?? null,
    consecutiveFailures: doc.consecutiveFailures,
    disabledAt: doc.disabledAt,
    disabledReason: doc.disabledReason,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

/**
 * @param {string} url
 * @returns {Promise<void>}
 */
function checkUrl(url) {
  return assertPublicUrl(url, { production: env.nodeEnv === 'production', allowPrivate: env.webhookAllowPrivate })
}

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<EndpointDoc>}
 * @throws {import('../utils/http.js').AppError} 404
 */
async function load(actor, id) {
  const doc = await WebhookEndpoint.findOne({ _id: id, orgId: actor.orgId })
  if (!doc) throw notFound('Webhook endpoint not found.')
  return doc
}

/** @returns {string[]} */
export const eventTypes = () => [...EVENT_TYPES, ALL_EVENTS]

/**
 * @param {AuthUser} actor
 * @returns {Promise<Record<string, unknown>[]>}
 */
export async function list(actor) {
  const docs = await WebhookEndpoint.find({ orgId: actor.orgId }).sort({ createdAt: 1 })
  return docs.map(publicView)
}

/**
 * @param {AuthUser} actor
 * @param {import('../schemas/integrations.js').WebhookCreateInput} input
 * @returns {Promise<Record<string, unknown>>} The endpoint and, this once, its secret.
 * @throws {import('../utils/http.js').AppError} 400 UNSAFE_URL, 409 LIMIT_REACHED
 */
export async function create(actor, { url, events, description }) {
  await checkUrl(url)
  if ((await WebhookEndpoint.countDocuments({ orgId: actor.orgId })) >= MAX_ENDPOINTS_PER_ORG) {
    throw conflict(`An organization can have at most ${MAX_ENDPOINTS_PER_ORG} webhook endpoints.`, 'LIMIT_REACHED')
  }
  const secret = newSecret()
  const doc = await WebhookEndpoint.create({
    orgId: actor.orgId,
    url,
    events,
    description: description ?? '',
    secrets: [seal(secret, env.webhookKey)],
    secretHint: secret.slice(-4),
  })
  return { ...publicView(doc), secret }
}

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @param {import('../schemas/integrations.js').WebhookUpdateInput} changes
 * @returns {Promise<Record<string, unknown>>}
 * @throws {import('../utils/http.js').AppError} 400 UNSAFE_URL, 404
 */
export async function update(actor, id, changes) {
  const doc = await load(actor, id)
  if (changes.url !== undefined) {
    await checkUrl(changes.url)
    doc.url = changes.url
  }
  if (changes.events) doc.events = changes.events
  if (changes.description !== undefined) doc.description = changes.description
  if (changes.active !== undefined) {
    doc.active = changes.active
    if (changes.active) Object.assign(doc, { consecutiveFailures: 0, disabledAt: null, disabledReason: null })
  }
  await doc.save()
  return publicView(doc)
}

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function remove(actor, id) {
  const doc = await load(actor, id)
  await WebhookDelivery.deleteMany({ orgId: actor.orgId, endpointId: doc._id })
  await doc.deleteOne()
}

/**
 * A new secret; the current one keeps signing next to it for `overlapHours` (0: not at all), so a receiver can switch
 * without a gap. Secrets whose overlap is over are dropped.
 * @param {AuthUser} actor
 * @param {string} id
 * @param {import('../schemas/integrations.js').SecretRotateInput} input
 * @returns {Promise<Record<string, unknown>>} The endpoint and, this once, the new secret.
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function rotateSecret(actor, id, { overlapHours }) {
  const doc = await load(actor, id)
  const now = Date.now()
  const secret = newSecret()
  const older = doc.secrets
    .map((s) => ({
      keyId: s.keyId,
      sealed: s.sealed,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt ?? new Date(now + overlapHours * 3_600_000),
    }))
    .filter((s) => s.expiresAt.getTime() > now)
  doc.set('secrets', [{ ...seal(secret, env.webhookKey), createdAt: new Date(now), expiresAt: null }, ...older])
  doc.secretHint = secret.slice(-4)
  await doc.save()
  return { ...publicView(doc), secret }
}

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
  const endpoint = await load(actor, id)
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
    { returnDocument: 'after' },
  )
    .select('-body -traceparent -lockedBy -lockedUntil')
    .lean()
  if (!doc) throw notFound('Delivery not found.')
  return doc
}

/**
 * Deletes the endpoint's dead deliveries.
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<{ purged: number }>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function purgeDead(actor, id) {
  const endpoint = await load(actor, id)
  const { deletedCount } = await WebhookDelivery.deleteMany({
    orgId: actor.orgId,
    endpointId: endpoint._id,
    state: 'dead',
  })
  return { purged: deletedCount }
}
