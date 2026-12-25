// @ts-check
// One counter row per (org, stage, currency): how many deals sit there and their summed value, in whole minor units. The board and the
// dashboard read these instead of grouping every deal; stageTotalsService keeps them in step with every deal write.
import mongoose from 'mongoose'

const { Schema } = mongoose

const dealStageTotalSchema = new Schema({
  orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  stageKey: { type: String, required: true },
  // Not `required`: a deal from before currencies existed is grouped under null until its backfill ran, as the old
  // aggregation grouped it.
  currency: { type: String, default: null },
  count: { type: Number, required: true, default: 0 },
  // The summed amounts in whole minor units (12.34 is 1234): an integer sum, exact. The decimal `value` this row had
  // before is ignored; scripts/reconcile-stage-totals.js rebuilds the rows.
  valueMinor: { type: Number, required: true, default: 0 },
})

// The upsert key of every $inc, and the one range a board read scans (an org's rows).
dealStageTotalSchema.index({ orgId: 1, stageKey: 1, currency: 1 }, { unique: true })

/** @typedef {import('mongoose').InferSchemaType<typeof dealStageTotalSchema>} DealStageTotalRecord */

export default mongoose.model('DealStageTotal', dealStageTotalSchema)
