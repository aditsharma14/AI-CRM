// @ts-check
// One event on its way to one endpoint, and the log of how it went. Unique on (event, endpoint): the fan-out can run
// twice over one event and still make one delivery (an idempotent consumer, keyed by the event id). `body` is the exact
// text that is signed and sent, so a retry or a redelivery is byte for byte the same and outlives its outbox event.
import mongoose from 'mongoose'

const { Schema } = mongoose

export const DELIVERY_TTL_DAYS = 30
export const DELIVERY_STATES = /** @type {const} */ (['queued', 'running', 'done', 'dead'])
export const ATTEMPT_LOG_MAX = 10

const attemptSchema = new Schema(
  {
    at: { type: Date, required: true },
    // HTTP status, or null when no response came (refused, timed out, blocked by the SSRF guard).
    status: { type: Number, default: null },
    latencyMs: { type: Number, required: true },
    error: { type: String, default: null },
  },
  { _id: false },
)

const webhookDeliverySchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    endpointId: { type: Schema.Types.ObjectId, ref: 'WebhookEndpoint', required: true },
    eventId: { type: Schema.Types.ObjectId, ref: 'OutboxEvent', required: true },
    eventType: { type: String, required: true },
    aggregateId: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, required: true },
    body: { type: String, required: true },
    state: { type: String, enum: DELIVERY_STATES, required: true, default: 'queued' },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, required: true, default: () => new Date() },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    // The trace of the write that made the event: the delivery's span is a child of it.
    traceparent: { type: String, default: undefined },
    lastStatus: { type: Number, default: null },
    lastError: { type: String, default: null },
    attemptLog: { type: [attemptSchema], default: [] },
    redeliveries: { type: Number, default: 0 },
    createdAt: { type: Date, required: true, default: () => new Date() },
    finishedAt: { type: Date, default: null },
    // Set when it is delivered: gone 30 days later. A dead one has none and stays until redelivered or purged.
    expireAt: { type: Date },
  },
  { versionKey: false },
)

webhookDeliverySchema.index({ eventId: 1, endpointId: 1 }, { unique: true })
webhookDeliverySchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 })
// The claim: queued ones that are due, running ones whose lease ran out.
webhookDeliverySchema.index({ state: 1, nextAttemptAt: 1 })
webhookDeliverySchema.index({ state: 1, lockedUntil: 1 })
// Ordering: is an earlier version of this aggregate still unfinished for this endpoint?
webhookDeliverySchema.index({ endpointId: 1, aggregateId: 1, version: 1, state: 1 })
// The delivery log of an endpoint, newest first.
webhookDeliverySchema.index({ orgId: 1, endpointId: 1, createdAt: -1 })

/** @typedef {import('mongoose').InferSchemaType<typeof webhookDeliverySchema>} WebhookDeliveryRecord */

export default mongoose.model('WebhookDelivery', webhookDeliverySchema)
