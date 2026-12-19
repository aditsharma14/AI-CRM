// @ts-check
// One document per recurring, once-per-slot job (the demo's nightly reset): when it last finished, and who holds it now.
// Not tenant data: no orgId.
import mongoose from 'mongoose'

const { Schema } = mongoose

const systemJobSchema = new Schema({
  _id: { type: String, required: true },
  // The slot (a UTC instant) the job last completed for. Compared with the latest due slot.
  doneForSlot: { type: Date },
  // While a worker runs it, nobody else starts it: the lease runs out if that worker dies.
  leaseUntil: { type: Date },
})

/** @typedef {import('mongoose').InferSchemaType<typeof systemJobSchema>} SystemJobRecord */

export default mongoose.model('SystemJob', systemJobSchema)
