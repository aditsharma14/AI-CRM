// @ts-check
// Polymorphic note: entityType, entityId, body, authorId.
import mongoose from 'mongoose'

const { Schema } = mongoose

const noteSchema = new Schema(
  {
    // The outbox event's version: every logged write raises it in its own update (outboxService).
    version: { type: Number, default: 1 },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    entityType: { type: String, enum: ['lead', 'contact', 'company', 'deal'], required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    body: { type: String, required: true, trim: true, maxlength: 5000 },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // Set when the author is removed (memberRemovalService): the note keeps saying who wrote it, as the audit log does.
    authorName: { type: String },
  },
  { timestamps: true },
)

noteSchema.index({ orgId: 1, entityType: 1, entityId: 1, createdAt: -1 })

/** Plain field shape inferred from the schema — what services read and write. */
/** @typedef {import('mongoose').InferSchemaType<typeof noteSchema>} NoteRecord */

export default mongoose.model('Note', noteSchema)
