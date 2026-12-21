// @ts-check
// A removed member's access tokens stop working at once: one row per removed user, kept for as long as a token signed
// before the removal can still be valid (the access-token TTL), then dropped by the TTL index (audit R2-02, ADR 0036).
import mongoose from 'mongoose'

const { Schema } = mongoose

const revokedUserSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, index: true },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
)

revokedUserSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

/** @typedef {import('mongoose').InferSchemaType<typeof revokedUserSchema>} RevokedUserRecord */

export default mongoose.model('RevokedUser', revokedUserSchema)
