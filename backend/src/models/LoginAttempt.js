// @ts-check
// Login-failure counters, one document per throttle key and 15-minute window. In MongoDB so every API replica shares
// them; the TTL index removes a window's document once it ends (loginThrottleService decides whether it is still live).
import mongoose from 'mongoose'

const { Schema } = mongoose

const loginAttemptSchema = new Schema(
  {
    // 'account-ip:<hash>:<ip>', 'account:<hash>' or 'ip:<ip>'. The account part is a hash, never the email itself.
    key: { type: String, required: true, unique: true },
    count: { type: Number, required: true, default: 0 },
    // When this window ends. The TTL index below deletes the document at that time (the TTL monitor runs about once
    // a minute, so the service also compares it with now).
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
)

loginAttemptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

/** @typedef {import('mongoose').InferSchemaType<typeof loginAttemptSchema>} LoginAttemptRecord */

export default mongoose.model('LoginAttempt', loginAttemptSchema)
