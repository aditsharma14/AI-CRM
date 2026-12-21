// @ts-check
// A URL an organization wants its CRM events sent to. The signing secret is stored sealed (utils/webhookCrypto), newest
// first; an older one stays with an expiry while a receiver switches over (rotation overlap).
import mongoose from 'mongoose'

const { Schema } = mongoose

export const MAX_ENDPOINTS_PER_ORG = 20

const webhookEndpointSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    url: { type: String, required: true, maxlength: 2048 },
    description: { type: String, maxlength: 200, default: '' },
    // Event types (utils/webhookEvents.js) or "*".
    events: { type: [String], required: true },
    active: { type: Boolean, default: true },
    // Who created it: removing or demoting that person disables it (audit N4-01). Endpoints from before have none.
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    secrets: {
      type: [
        new Schema(
          {
            keyId: { type: String, required: true },
            sealed: { type: String, required: true },
            createdAt: { type: Date, default: () => new Date() },
            // null: the current secret. A date: still signed with until then.
            expiresAt: { type: Date, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    // The last four characters of the current secret: enough to tell two apart in a list, useless to an attacker.
    secretHint: { type: String, default: '' },
    consecutiveFailures: { type: Number, default: 0 },
    disabledAt: { type: Date, default: null },
    disabledReason: { type: String, default: null },
  },
  { timestamps: true },
)

/** @typedef {import('mongoose').InferSchemaType<typeof webhookEndpointSchema>} WebhookEndpointRecord */

export default mongoose.model('WebhookEndpoint', webhookEndpointSchema)
