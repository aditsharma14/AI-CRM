// @ts-check
// A request to (re)score one lead: only the lead's id (the worker reads the lead as it is when the job runs). One queued
// job per lead is the single-flight, and its `runAfter` is the debounce: writes inside the window share the job.
import mongoose from 'mongoose'

const { Schema } = mongoose

export const SCORE_TTL_DAYS = 3

const leadScoreJobSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    leadId: { type: Schema.Types.ObjectId, required: true },
    state: { type: String, enum: ['queued', 'running', 'done', 'failed'], required: true, default: 'queued' },
    attempts: { type: Number, default: 0 },
    runAfter: { type: Date, default: () => new Date(0) },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    error: { type: String, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() },
    finishedAt: { type: Date, default: null },
  },
  { versionKey: false },
)

leadScoreJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: SCORE_TTL_DAYS * 24 * 60 * 60 })
leadScoreJobSchema.index(
  { orgId: 1, leadId: 1 },
  { unique: true, partialFilterExpression: { state: 'queued' }, name: 'one_queued_score_job_per_lead' },
)
leadScoreJobSchema.index(
  { orgId: 1, leadId: 1 },
  { unique: true, partialFilterExpression: { state: 'running' }, name: 'one_running_score_job_per_lead' },
)
leadScoreJobSchema.index({ state: 1, runAfter: 1, createdAt: 1 })

/** @typedef {import('mongoose').InferSchemaType<typeof leadScoreJobSchema>} LeadScoreJobRecord */

export default mongoose.model('LeadScoreJob', leadScoreJobSchema)
