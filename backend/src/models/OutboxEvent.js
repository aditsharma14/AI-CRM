// @ts-check
// A fact about a CRM write, committed in the same transaction as the write and its audit entry (outboxService). The relay
// (webhookRelayService) turns each event into one delivery per matching endpoint, then stamps it relayed; relayed events
// expire after 30 days.
import mongoose from 'mongoose'

const { Schema } = mongoose

export const OUTBOX_TTL_DAYS = 30

const outboxEventSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    // "lead.created", "deal.stage_changed", "pipeline.updated" (outboxService.TYPES).
    type: { type: String, required: true },
    aggregateType: { type: String, required: true },
    aggregateId: { type: Schema.Types.ObjectId, required: true },
    // 1, 2, 3... per aggregate while any of its events still exists: consumers order by it.
    version: { type: Number, required: true },
    // The record as plain JSON after the write ({ _id } for a delete). Never a user or a credential.
    payload: { type: Schema.Types.Mixed, required: true },
    // The trace of the write: a delivery's span is a child of it.
    traceparent: { type: String, default: undefined },
    createdAt: { type: Date, required: true, default: () => new Date() },
    relayed: { type: Boolean, required: true, default: false },
    // Set when the relay has made its deliveries: the TTL index below removes the event 30 days later.
    expireAt: { type: Date },
  },
  { versionKey: false },
)

// The version lookup of the next event, and the guard against two events with one version.
outboxEventSchema.index({ orgId: 1, aggregateId: 1, version: -1 }, { unique: true })
// What the relay scans: only events not yet relayed, oldest first.
outboxEventSchema.index({ createdAt: 1 }, { partialFilterExpression: { relayed: false }, name: 'unrelayed_by_age' })
outboxEventSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 })

/** @typedef {import('mongoose').InferSchemaType<typeof outboxEventSchema>} OutboxEventRecord */

export default mongoose.model('OutboxEvent', outboxEventSchema)
