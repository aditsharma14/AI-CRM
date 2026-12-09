// @ts-check
// One counter row per (org, stage, currency): how many deals sit there and their summed value. The board and the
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
  value: { type: Number, required: true, default: 0 },
})

// The upsert key of every $inc, and the one range a board read scans (an org's rows).
dealStageTotalSchema.index({ orgId: 1, stageKey: 1, currency: 1 }, { unique: true })

/** @typedef {import('mongoose').InferSchemaType<typeof dealStageTotalSchema>} DealStageTotalRecord */

export default mongoose.model('DealStageTotal', dealStageTotalSchema)
