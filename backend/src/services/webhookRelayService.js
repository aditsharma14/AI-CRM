// @ts-check
// The relay: outbox events -> one delivery per subscribed endpoint -> a signed POST, with the AI job queue's habits
// (atomic claim, a lease a heartbeat renews, a reaper for dead workers). The order rule: for one endpoint, a later
// version of an aggregate is never sent while an earlier one is queued or running; a dead one stops blocking.
import { hostname } from 'node:os'

import { env } from '../config/index.js'
import OutboxEvent, { OUTBOX_TTL_DAYS } from '../models/OutboxEvent.js'
import User from '../models/User.js'
import WebhookDelivery, { ATTEMPT_LOG_MAX, DELIVERY_TTL_DAYS } from '../models/WebhookDelivery.js'
import WebhookEndpoint from '../models/WebhookEndpoint.js'
import { outboxRelayed, webhookDeliveries, webhookDuration, webhookEndpointsDisabled } from '../telemetry/metrics.js'
import { contextFromTraceparent, orgLabel, withSpan } from '../telemetry/tracing.js'
import { assertNotPrivateLiteral, guardedLookup } from '../utils/ssrf.js'
import { open, signatureHeader } from '../utils/webhookCrypto.js'
import { postBody } from '../utils/webhookHttp.js'
import { notify } from './activityLogService.js'

/** @typedef {import('../models/WebhookDelivery.js').WebhookDeliveryRecord} WebhookDeliveryRecord */
/** @typedef {import('mongoose').HydratedDocument<WebhookDeliveryRecord>} DeliveryDoc */
/** @typedef {{ error: (o: object, m: string) => void, warn: (o: object, m: string) => void }} Log */
/**
 * @typedef {object} RelayOptions
 * @property {number} [maxAttempts]
 * @property {number} [disableAfter]
 * @property {number} [backoffBaseMs]
 * @property {number} [timeoutMs]
 * @property {number} [leaseMs]
 * @property {boolean} [allowPrivate] Skip the SSRF guard (development and tests only).
 * @property {import('../utils/ssrf.js').Resolver} [resolve] Injected in tests.
 * @property {() => number} [random]
 * @property {() => Date} [clock]
 */

const DAY_MS = 86_400_000
const MAX_BACKOFF_MS = 6 * 3_600_000
const MAX_RESPONSE_BYTES = 65_536
const RELEASED = { lockedBy: null, lockedUntil: null }

/** @returns {string} */
export const newRelayId = () => `${hostname()}:${process.pid}:relay`

/**
 * Exponential backoff with jitter: base, 2x, 4x... capped at 6 hours, then a random 50% to 100% of that, so retries of
 * many deliveries to one struggling endpoint do not arrive together.
 * @param {number} attempt Attempts made so far (1 after the first failure).
 * @param {number} baseMs
 * @param {() => number} [random] In [0, 1).
 * @returns {number} Milliseconds to wait.
 */
export function backoffMs(attempt, baseMs, random = Math.random) {
  const ceiling = Math.min(baseMs * 2 ** (attempt - 1), MAX_BACKOFF_MS)
  return Math.round(ceiling * (0.5 + random() / 2))
}

const keyRing = () => [env.webhookKey, ...(env.webhookPreviousKey ? [env.webhookPreviousKey] : [])]

/**
 * Turns unrelayed outbox events into deliveries, oldest first. Safe to run in several workers at once and to run twice
 * over one event: a delivery is unique on (event, endpoint), so the second insert is the same delivery.
 * @param {{ limit?: number, clock?: () => Date }} [options]
 * @returns {Promise<number>} Events relayed.
 */
export async function fanOut({ limit = 100, clock = () => new Date() } = {}) {
  const events = await OutboxEvent.find({ relayed: false }).sort({ createdAt: 1 }).limit(limit).lean()
  /** @type {Map<string, import('mongoose').HydratedDocument<import('../models/WebhookEndpoint.js').WebhookEndpointRecord>[]>} */
  const byOrg = new Map()
  /** @type {Record<string, unknown>[]} */
  const deliveries = []
  for (const event of events) {
    await withSpan(
      'outbox.relay',
      { 'nimbus.org': orgLabel(event.orgId), 'nimbus.event_type': event.type },
      async () => {
        const key = String(event.orgId)
        if (!byOrg.has(key)) byOrg.set(key, await WebhookEndpoint.find({ orgId: event.orgId, active: true }))
        const targets = (byOrg.get(key) ?? []).filter((e) => e.events.includes('*') || e.events.includes(event.type))
        const body = JSON.stringify({
          id: String(event._id),
          type: event.type,
          createdAt: event.createdAt,
          orgId: String(event.orgId),
          aggregate: { type: event.aggregateType, id: String(event.aggregateId) },
          version: event.version,
          data: event.payload,
        })
        for (const t of targets) {
          deliveries.push({
            orgId: event.orgId,
            endpointId: t._id,
            eventId: event._id,
            eventType: event.type,
            aggregateId: event.aggregateId,
            version: event.version,
            body,
            traceparent: event.traceparent ?? undefined,
          })
        }
      },
      contextFromTraceparent(event.traceparent),
    )
  }
  // One insert and one update for the whole batch, not two journalled writes (about 4 ms each) per event. Nothing is
  // marked relayed until its deliveries exist, so a crash in between only repeats the (idempotent) insert.
  if (deliveries.length) {
    try {
      await WebhookDelivery.insertMany(deliveries, { ordered: false })
    } catch (err) {
      // A duplicate is a delivery that already exists: the idempotent consumer. Anything else is real.
      const errors = /** @type {{ writeErrors?: { code?: number }[], code?: number }} */ (err)
      const dupOnly = errors.writeErrors ? errors.writeErrors.every((w) => w.code === 11000) : errors.code === 11000
      if (!dupOnly) throw err
    }
  }
  if (events.length) {
    await OutboxEvent.updateMany(
      { _id: { $in: events.map((e) => e._id) }, relayed: false },
      { $set: { relayed: true, expireAt: new Date(clock().getTime() + OUTBOX_TTL_DAYS * DAY_MS) } },
    )
    outboxRelayed.inc(events.length)
  }
  return events.length
}

/**
 * Atomically takes the oldest due delivery that nothing earlier is holding up.
 * @param {string} workerId
 * @param {{ leaseMs?: number, clock?: () => Date }} [options]
 * @returns {Promise<DeliveryDoc | null>}
 */
export async function claimNext(workerId, { leaseMs = env.aiJobLeaseMs, clock = () => new Date() } = {}) {
  const now = clock()
  const due = /** @type {import('mongoose').QueryFilter<WebhookDeliveryRecord>} */ ({
    $or: [
      { state: 'queued', nextAttemptAt: { $lte: now } },
      { state: 'running', lockedUntil: { $lt: now } },
    ],
  })
  const candidates = await WebhookDelivery.find(due).sort({ nextAttemptAt: 1 }).limit(25).lean()
  for (const c of candidates) {
    const held = await WebhookDelivery.exists({
      endpointId: c.endpointId,
      aggregateId: c.aggregateId,
      version: { $lt: c.version },
      state: { $in: ['queued', 'running'] },
    })
    if (held) continue
    const claimed = await WebhookDelivery.findOneAndUpdate(
      { _id: c._id, ...due },
      {
        $set: { state: 'running', lockedBy: workerId, lockedUntil: new Date(now.getTime() + leaseMs) },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after' },
    )
    // Boundary cast: Mongoose's hydrated type from findOneAndUpdate and the model's differ only in a generic tsc cannot unify.
    if (claimed) return /** @type {DeliveryDoc} */ (/** @type {unknown} */ (claimed))
  }
  return null
}

/**
 * A worker that died mid-delivery and was claimed `maxAttempts` times already: the delivery is dead, not retried forever.
 * @param {{ maxAttempts?: number, clock?: () => Date }} [options]
 * @returns {Promise<number>}
 */
export async function reapExpired({ maxAttempts = env.webhookMaxAttempts, clock = () => new Date() } = {}) {
  const now = clock()
  const { modifiedCount } = await WebhookDelivery.updateMany(
    { state: 'running', lockedUntil: { $lt: now }, attempts: { $gte: maxAttempts } },
    { $set: { state: 'dead', finishedAt: now, lastError: 'the worker stopped before it finished', ...RELEASED } },
  )
  return modifiedCount
}

/**
 * @param {import('mongoose').HydratedDocument<import('../models/WebhookEndpoint.js').WebhookEndpointRecord>} endpoint
 * @param {Date} now
 * @returns {string[]} Secrets to sign with, newest first; those past their overlap are left out.
 */
function signingSecrets(endpoint, now) {
  return endpoint.secrets
    .filter((s) => !s.expiresAt || s.expiresAt.getTime() > now.getTime())
    .map((s) => open({ keyId: s.keyId, sealed: s.sealed }, keyRing()))
}

/**
 * @param {import('mongoose').HydratedDocument<import('../models/WebhookEndpoint.js').WebhookEndpointRecord>} endpoint
 * @param {number} disableAfter
 * @param {Date} now
 * @returns {Promise<void>}
 */
async function recordFailure(endpoint, disableAfter, now) {
  const after = await WebhookEndpoint.findOneAndUpdate(
    { _id: endpoint._id },
    { $inc: { consecutiveFailures: 1 } },
    { returnDocument: 'after' },
  )
  if (!after || !after.active || after.consecutiveFailures < disableAfter) return
  const off = await WebhookEndpoint.updateOne(
    { _id: endpoint._id, active: true },
    {
      $set: {
        active: false,
        disabledAt: now,
        disabledReason: `${after.consecutiveFailures} failed deliveries in a row`,
      },
    },
  )
  if (off.modifiedCount !== 1) return
  webhookEndpointsDisabled.inc()
  // The URL can carry a token in its path, so the message names the host and the description, never the URL.
  const label = after.description || new URL(after.url).host
  const admins = await User.find({ orgId: after.orgId, role: { $in: ['owner', 'admin'] } }).select('_id')
  for (const admin of admins) {
    await notify({
      orgId: after.orgId,
      userId: admin._id,
      entityType: 'webhook',
      entityId: after._id,
      message: `Webhook endpoint "${label}" was switched off after ${after.consecutiveFailures} failed deliveries in a row.`,
    })
  }
}

/**
 * Sends one claimed delivery and records how it went: done (2xx), queued again with a backoff, or dead. A heartbeat
 * renews the lease while the request is out; if the lease is gone (another worker took it) nothing is written.
 * @param {DeliveryDoc} delivery
 * @param {{ workerId: string, log?: Log } & RelayOptions} options
 * @returns {Promise<'delivered' | 'retry' | 'dead' | 'lost'>}
 */
export async function deliver(delivery, options) {
  const {
    workerId,
    maxAttempts = env.webhookMaxAttempts,
    disableAfter = env.webhookDisableAfter,
    backoffBaseMs = env.webhookBackoffBaseMs,
    timeoutMs = env.webhookTimeoutMs,
    leaseMs = env.aiJobLeaseMs,
    allowPrivate = env.webhookAllowPrivate,
    resolve,
    random = Math.random,
    clock = () => new Date(),
  } = options
  const mine = /** @type {import('mongoose').QueryFilter<WebhookDeliveryRecord>} */ ({
    _id: delivery._id,
    state: 'running',
    lockedBy: workerId,
  })
  const heartbeat = setInterval(
    () => {
      WebhookDelivery.updateOne(mine, { $set: { lockedUntil: new Date(Date.now() + leaseMs) } }).catch(() => {})
    },
    Math.max(50, Math.floor(leaseMs / 3)),
  )
  const started = Date.now()
  try {
    return await withSpan(
      'webhook.deliver',
      {
        'nimbus.org': orgLabel(delivery.orgId),
        'nimbus.event_type': delivery.eventType,
        'nimbus.attempt': delivery.attempts,
      },
      async () => {
        const now = clock()
        const endpoint = await WebhookEndpoint.findOne({ _id: delivery.endpointId, orgId: delivery.orgId })
        /** @type {{ status: number | null, error: string | null, fatal?: string }} */
        let result
        if (!endpoint || !endpoint.active) {
          result = {
            status: null,
            error: endpoint ? 'the endpoint is switched off' : 'the endpoint was deleted',
            fatal: 'x',
          }
        } else {
          try {
            const timestamp = Math.floor(now.getTime() / 1000)
            if (!allowPrivate) assertNotPrivateLiteral(endpoint.url)
            const secrets = signingSecrets(endpoint, now)
            const res = await postBody({
              url: endpoint.url,
              body: delivery.body,
              timeoutMs,
              maxBytes: MAX_RESPONSE_BYTES,
              lookup: allowPrivate
                ? undefined
                : /** @type {import('node:net').LookupFunction} */ (
                    /** @type {unknown} */ (guardedLookup({ resolve }))
                  ),
              headers: {
                'content-type': 'application/json',
                'user-agent': 'Nimbus-Webhooks/1',
                'x-nimbus-event-id': String(delivery.eventId),
                'x-nimbus-event-type': delivery.eventType,
                'x-nimbus-delivery-id': String(delivery._id),
                'x-nimbus-delivery-attempt': String(delivery.attempts),
                'x-nimbus-signature': signatureHeader(secrets, timestamp, delivery.body),
              },
            })
            // A 3xx is a failure: redirects are never followed, so a receiver cannot bounce us somewhere else.
            result =
              res.status >= 200 && res.status < 300
                ? { status: res.status, error: null }
                : { status: res.status, error: `HTTP ${res.status}` }
          } catch (err) {
            result = { status: null, error: err instanceof Error ? err.message.slice(0, 300) : 'request failed' }
          }
        }
        const latencyMs = Date.now() - started
        const entry = { at: now, status: result.status, latencyMs, error: result.error }
        const log = { $push: { attemptLog: { $each: [entry], $slice: -ATTEMPT_LOG_MAX } } }
        /** @type {'delivered' | 'retry' | 'dead'} */
        let outcome
        /** @type {import('mongoose').UpdateQuery<unknown>} */
        let update
        if (!result.error) {
          outcome = 'delivered'
          update = {
            $set: {
              state: 'done',
              finishedAt: now,
              expireAt: new Date(now.getTime() + DELIVERY_TTL_DAYS * DAY_MS),
              lastStatus: result.status,
              lastError: null,
              ...RELEASED,
            },
            ...log,
          }
        } else if (result.fatal || delivery.attempts >= maxAttempts) {
          outcome = 'dead'
          update = {
            $set: { state: 'dead', finishedAt: now, lastStatus: result.status, lastError: result.error, ...RELEASED },
            ...log,
          }
        } else {
          outcome = 'retry'
          update = {
            $set: {
              state: 'queued',
              nextAttemptAt: new Date(now.getTime() + backoffMs(delivery.attempts, backoffBaseMs, random)),
              lastStatus: result.status,
              lastError: result.error,
              ...RELEASED,
            },
            ...log,
          }
        }
        const written = await WebhookDelivery.updateOne(mine, update)
        if (written.modifiedCount !== 1) {
          webhookDeliveries.inc({ outcome: 'lost' })
          return 'lost'
        }
        webhookDeliveries.inc({ outcome })
        webhookDuration.observe({ outcome }, latencyMs / 1000)
        if (endpoint && !result.fatal) {
          if (outcome === 'delivered') {
            if (endpoint.consecutiveFailures)
              await WebhookEndpoint.updateOne({ _id: endpoint._id }, { $set: { consecutiveFailures: 0 } })
          } else {
            await recordFailure(endpoint, disableAfter, now)
          }
        }
        return outcome
      },
      contextFromTraceparent(delivery.traceparent),
    )
  } finally {
    clearInterval(heartbeat)
  }
}

/**
 * One pass for tests and the bench: fan out, then claim and deliver until nothing is due.
 * @param {{ workerId?: string, log?: Log } & RelayOptions} [options]
 * @returns {Promise<number>} Deliveries attempted.
 */
export async function drain({ workerId = newRelayId(), ...options } = {}) {
  let attempted = 0
  await reapExpired(options)
  await fanOut(options)
  for (;;) {
    const delivery = await claimNext(workerId, options)
    if (!delivery) return attempted
    await deliver(delivery, { workerId, ...options })
    attempted += 1
  }
}

/**
 * The relay loop of a worker process: reap, fan out, deliver; sleep `pollMs` when idle. stop() finishes the delivery in
 * hand and resolves when the loop has ended.
 * @param {{ workerId?: string, pollMs?: number, log: Log, onBeat?: () => void } & RelayOptions} options
 * @returns {{ workerId: string, stop: () => Promise<void> }}
 */
export function startRelay({ workerId = newRelayId(), pollMs = env.aiWorkerPollMs, log, onBeat, ...options }) {
  let stopping = false
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @type {(() => void) | undefined} */
  let wake
  const loop = (async () => {
    while (!stopping) {
      onBeat?.()
      try {
        await reapExpired(options)
        const relayed = await fanOut(options)
        const delivery = await claimNext(workerId, options)
        if (delivery) {
          await deliver(delivery, { workerId, log, ...options })
          continue
        }
        if (relayed) continue
      } catch (err) {
        log.error({ err, workerId }, 'webhook relay: tick failed')
      }
      if (stopping) break
      await new Promise((resolveWait) => {
        wake = () => resolveWait(undefined)
        timer = setTimeout(wake, pollMs)
      })
    }
  })()
  return {
    workerId,
    stop: async () => {
      stopping = true
      clearTimeout(timer)
      wake?.()
      await loop
    },
  }
}
