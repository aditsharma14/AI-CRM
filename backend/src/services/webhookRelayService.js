// @ts-check
// The relay: outbox events -> one delivery per subscribed endpoint -> a signed POST, with the AI job queue's habits
// (atomic claim, a lease a heartbeat renews, a reaper for dead workers). The order rule: for one endpoint, a later
// version of an aggregate is never sent while an earlier one is queued or running; a dead one stops blocking.
import { hostname } from 'node:os'

import { env } from '../config/index.js'
import OutboxEvent, { OUTBOX_TTL_DAYS } from '../models/OutboxEvent.js'
import WebhookDelivery from '../models/WebhookDelivery.js'
import WebhookEndpoint from '../models/WebhookEndpoint.js'
import { outboxRelayed } from '../telemetry/metrics.js'
import { contextFromTraceparent, orgLabel, withSpan } from '../telemetry/tracing.js'
import { DAY_MS, deliver, RELEASED } from './webhookDeliverService.js'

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

/** @returns {string} */
export const newRelayId = () => `${hostname()}:${process.pid}:relay`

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

export { backoffMs, deliver } from './webhookDeliverService.js'
