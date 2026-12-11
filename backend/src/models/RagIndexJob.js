// @ts-check
// A request to bring one record's search vectors up to date: only {kind, recordType, recordId} (no text; the worker
// loads the record as it is when the job runs). One queued job per record is the single-flight.
import mongoose from 'mongoose'

const { Schema } = mongoose

export const RAG_TYPES = /** @type {const} */ (['lead', 'deal', 'contact', 'company', 'note'])
export const INDEX_TTL_DAYS = 3

const ragIndexJobSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    // A hint for logs: the worker decides by whether the record still exists.
    kind: { type: String, enum: ['index', 'delete'], required: true },
    recordType: { type: String, enum: RAG_TYPES, required: true },
    recordId: { type: Schema.Types.ObjectId, required: true },
    state: { type: String, enum: ['queued', 'running', 'done', 'failed'], required: true, default: 'queued' },
    attempts: { type: Number, default: 0 },
    // A retry waits here instead of hammering a service that is down.
    runAfter: { type: Date, default: () => new Date(0) },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    error: { type: String, default: null },
    // The W3C traceparent of the write that queued it (see AiJob.traceparent); the first one wins while queued.
    traceparent: { type: String, default: undefined },
    createdAt: { type: Date, required: true, default: () => new Date() },
    finishedAt: { type: Date, default: null },
  },
  { versionKey: false },
)

ragIndexJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: INDEX_TTL_DAYS * 24 * 60 * 60 })
// Single-flight: a second write to a record while its job is still waiting joins that job.
ragIndexJobSchema.index(
  { orgId: 1, recordType: 1, recordId: 1 },
  { unique: true, partialFilterExpression: { state: 'queued' }, name: 'one_queued_index_job_per_record' },
)
// Serialised per record: of two jobs for one record only one runs, so a delete never overtakes (or races) an index
// call that is still in flight. The claim skips a record whose job is running (ragIndexService.claimNextIndex).
ragIndexJobSchema.index(
  { orgId: 1, recordType: 1, recordId: 1 },
  { unique: true, partialFilterExpression: { state: 'running' }, name: 'one_running_index_job_per_record' },
)
ragIndexJobSchema.index({ state: 1, runAfter: 1, createdAt: 1 })

/** @typedef {import('mongoose').InferSchemaType<typeof ragIndexJobSchema>} RagIndexJobRecord */
/** @typedef {typeof RAG_TYPES[number]} RagType */

export default mongoose.model('RagIndexJob', ragIndexJobSchema)
