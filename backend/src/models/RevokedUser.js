// @ts-check
// A removed (or re-roled) member's old access tokens stop working at once: one row per removal or role change, kept for as long as a token signed
// before the removal can still be valid (the access-token TTL), then dropped by the TTL index (audit R2-02, ADR 0036).
import mongoose from 'mongoose'

const { Schema } = mongoose

const revokedUserSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, index: true },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    // Absent: the user was removed, every token of theirs is refused. Set: the role they have now, and a token that names
    // another role is refused until they refresh (a demotion takes effect at once, audit N4-01).
    role: { type: String },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
)

revokedUserSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

/** @typedef {import('mongoose').InferSchemaType<typeof revokedUserSchema>} RevokedUserRecord */

export default mongoose.model('RevokedUser', revokedUserSchema)
