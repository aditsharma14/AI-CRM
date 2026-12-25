// @ts-check
// Pipeline opportunity: value, stage, probability, status and close date.
import mongoose from 'mongoose'

import { storableMinor } from '../utils/money.js'

const { Schema } = mongoose

const dealSchema = new Schema(
  {
    // The outbox event's version: every logged write raises it in its own update (outboxService).
    version: { type: Number, default: 1 },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    title: { type: String, required: true, trim: true },
    // The decimal amount, as the API shows it and sorts by it. `valueMinor` is what is stored as the amount and what every
    // sum adds (whole minor units: 12.34 is 1234); the hooks below keep the two in step on every write path.
    value: { type: Number, required: true, min: 0 },
    // Not `required`: deals from before it existed get it from scripts/migrate-deal-money.js. Not selected by default: it
    // is storage, not API (the API's amount is `value`), and `select: false` keeps it out of every response and event.
    valueMinor: {
      type: Number,
      min: 0,
      select: false,
      validate: { validator: Number.isInteger, message: 'must be a whole number' },
    },
    // Required, no default: every dashboard total groups on it, and a deal without one would be a total of nothing.
    // scripts/backfill-deal-currency.js gives older deals their org's currency.
    currency: { type: String, required: true },

    // Resolved against the parent org's embedded pipelineStages — validated
    // in dealsService, not here (that requires reading a second document).
    stageKey: { type: String, required: true },
    probability: { type: Number, min: 0, max: 100, default: 50 },

    companyId: { type: Schema.Types.ObjectId, ref: 'Company' },
    contactIds: [{ type: Schema.Types.ObjectId, ref: 'Contact' }],
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    convertedFromLeadId: { type: Schema.Types.ObjectId, ref: 'Lead' },

    status: { type: String, enum: ['open', 'won', 'lost'], default: 'open' },
    wonLostReason: { type: String, trim: true },
    closedAt: { type: Date },
  },
  { timestamps: true },
)

// A freshly created document carries `valueMinor` although it is not selected on reads: keep it out of every response.
dealSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.valueMinor
    return ret
  },
})

// A new deal, or one whose decimal value changed: the whole-unit amount follows it (create, insertMany, save).
dealSchema.pre('validate', function setMinorOnSave() {
  if (this.isNew || this.isModified('value')) this.valueMinor = storableMinor(this.value) ?? undefined
})
// The conditional updates (the CRUD factory's findOneAndUpdate): a `value` in the update brings its `valueMinor` along.
dealSchema.pre(['findOneAndUpdate', 'updateOne', 'updateMany'], function setMinorOnUpdate() {
  const update = /** @type {{ value?: unknown, $set?: { value?: unknown } }} */ (this.getUpdate() ?? {})
  const value = update.value ?? update.$set?.value
  if (typeof value === 'number') this.set('valueMinor', storableMinor(value) ?? undefined)
})

// The Pipeline page's order (-createdAt, _id breaking ties; see CRM.js on ESR), and the Dashboard's sums per stage and
// of open deals, per currency, answered from the index alone (currency and value are in the key, so no document is
// read). Currency is required for exactly that: a missing field would be an index key a $group can't cover.
dealSchema.index({ orgId: 1, createdAt: -1, _id: -1 })
dealSchema.index({ orgId: 1, stageKey: 1, currency: 1, valueMinor: 1 })
dealSchema.index({ orgId: 1, status: 1, currency: 1, valueMinor: 1 })
dealSchema.index({ orgId: 1, ownerId: 1 })
// The Kanban board's cards: the 20 newest deals of one stage (A), and of one owner's in one stage (B). Both are the
// Pipeline order with the stage (and owner) equalities in front, so the first 20 index entries are the 20 cards and no
// sort runs. B also starts with { orgId, ownerId }, so it serves everything the index above does; that one stays for
// databases not yet synced, and `node scripts/sync-indexes.js --apply` builds both (CLAUDE.md §6).
dealSchema.index({ orgId: 1, stageKey: 1, createdAt: -1, _id: -1 })
dealSchema.index({ orgId: 1, ownerId: 1, stageKey: 1, createdAt: -1, _id: -1 })
dealSchema.index({ orgId: 1, closedAt: 1 })

/** Plain field shape inferred from the schema — what services read and write. */
/** @typedef {import('mongoose').InferSchemaType<typeof dealSchema>} DealRecord */

export default mongoose.model('Deal', dealSchema)
