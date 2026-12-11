// @ts-check
// A CSV import: uploaded, then (after the user maps columns and applies) queued for a worker, which applies it in
// batches. The CSV text sits in the job until it ends and is then removed; the job itself expires after 7 days.
import mongoose from 'mongoose'

const { Schema } = mongoose

export const IMPORT_TTL_DAYS = 7
export const ACTIVE_IMPORT_STATES = /** @type {const} */ (['queued', 'running'])

const importJobSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // The uploader's role when they uploaded: the worker acts as them, under the same ownership rules.
    role: { type: String, required: true },
    resource: { type: String, enum: ['lead', 'contact', 'company'], required: true },
    filename: { type: String, default: '' },
    state: {
      type: String,
      enum: ['uploaded', 'queued', 'running', 'done', 'failed'],
      required: true,
      default: 'uploaded',
    },
    headers: { type: [String], default: [] },
    rowCount: { type: Number, required: true },
    csv: { type: String },
    mapping: { type: Schema.Types.Mixed, default: null },
    progress: {
      cursor: { type: Number, default: 0 },
      processed: { type: Number, default: 0 },
      created: { type: Number, default: 0 },
      skippedDuplicates: { type: Number, default: 0 },
      invalid: { type: Number, default: 0 },
    },
    // The first rows that were refused, for the person to fix: { line, message }.
    // (Not `errors`: Mongoose reserves that name.)
    rowErrors: { type: [new Schema({ line: Number, message: String }, { _id: false })], default: [] },
    error: { type: new Schema({ code: String, message: String }, { _id: false }), default: null },
    attempts: { type: Number, default: 0 },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    startedAt: { type: Date },
    finishedAt: { type: Date, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { versionKey: false },
)

importJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: IMPORT_TTL_DAYS * 24 * 60 * 60 })
// One import at a time per organization: the second one to be queued hits this index.
importJobSchema.index(
  { orgId: 1 },
  {
    unique: true,
    partialFilterExpression: { state: { $in: [...ACTIVE_IMPORT_STATES] } },
    name: 'one_active_import_per_org',
  },
)
importJobSchema.index({ state: 1, createdAt: 1, lockedUntil: 1 })

/** @typedef {import('mongoose').InferSchemaType<typeof importJobSchema>} ImportJobRecord */

export default mongoose.model('ImportJob', importJobSchema)
