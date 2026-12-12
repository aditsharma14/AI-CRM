// @ts-check
// One document per rate-limit key and window ('u:<userId>:<window>' or 'ip:<address>:<window>'), in MongoDB so every API
// instance spends the same budget. The window number is part of the key, so a new window is simply a new document, and the
// TTL index removes the old ones.
import mongoose from 'mongoose'

const { Schema } = mongoose

const rateLimitCounterSchema = new Schema(
  {
    // The key IS the _id ('u:<userId>:<window>'): the _id index is the only one the upsert needs besides the TTL.
    _id: { type: String, required: true },
    count: { type: Number, required: true, default: 0 },
    // The end of the window plus a minute of slack for the TTL monitor (it runs about once a minute).
    expiresAt: { type: Date, required: true },
  },
  // w:1, no journal wait: a replica set's default (w:majority, journalled) made every count wait for a disk flush, tens of
  // milliseconds on the request path (bench/k6.md). The count is a throttle, not data: losing one in a failover is fine.
  { versionKey: false, writeConcern: { w: 1, j: false } },
)

rateLimitCounterSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export default mongoose.model('RateLimitCounter', rateLimitCounterSchema)
