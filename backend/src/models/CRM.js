// @ts-check
// Lead, Contact, and Company schemas/models.
import mongoose from 'mongoose'

const { Schema } = mongoose

const companySchema = new Schema(
  {
    // The outbox event's version: every logged write raises it in its own update (outboxService).
    version: { type: Number, default: 1 },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    name: { type: String, required: true, trim: true },
    domain: { type: String, trim: true, lowercase: true },
    industry: { type: String, trim: true },
    size: { type: String, enum: ['1-10', '11-50', '51-200', '201-1000', '1000+'] },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  },
  { timestamps: true },
)
companySchema.index({ orgId: 1, domain: 1 })
// Text search is per org: the orgId equality prefix means a search reads only this org's entries (bench/sde1-baseline.md).
companySchema.index({ orgId: 1, name: 'text' })

const contactSchema = new Schema(
  {
    // The outbox event's version: every logged write raises it in its own update (outboxService).
    version: { type: Number, default: 1 },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    title: { type: String, trim: true },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company' },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tags: { type: [String], default: [] },
  },
  { timestamps: true },
)
contactSchema.index({ orgId: 1, companyId: 1 })
contactSchema.index({ orgId: 1, name: 'text', email: 'text' })

const leadSchema = new Schema(
  {
    // The outbox event's version: every logged write raises it in its own update (outboxService).
    version: { type: Number, default: 1 },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    source: { type: String, trim: true },
    status: {
      type: String,
      enum: ['new', 'contacted', 'qualified', 'unqualified', 'converted'],
      default: 'new',
    },
    score: { type: Number, default: 0, min: 0, max: 100 },
    companyId: { type: Schema.Types.ObjectId, ref: 'Company' },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    convertedToDealId: { type: Schema.Types.ObjectId, ref: 'Deal' },
    convertedAt: { type: Date },
  },
  { timestamps: true },
)
// ESR (equality, sort, range): the org, then any equality filter, then the list's sort key and its _id tie-breaker, so a
// page is read in order from the index and nothing is sorted in memory. Default sort (-createdAt) and the status filter
// are what the Leads page sends; the second also answers the Dashboard's per-status counts from the index alone.
leadSchema.index({ orgId: 1, createdAt: -1, _id: -1 })
leadSchema.index({ orgId: 1, status: 1, createdAt: -1, _id: -1 })
leadSchema.index({ orgId: 1, ownerId: 1 })
leadSchema.index({ orgId: 1, name: 'text', email: 'text' })

/** Plain field shapes inferred from the schemas — what services read and write. */
/** @typedef {import('mongoose').InferSchemaType<typeof companySchema>} CompanyRecord */
/** @typedef {import('mongoose').InferSchemaType<typeof contactSchema>} ContactRecord */
/** @typedef {import('mongoose').InferSchemaType<typeof leadSchema>} LeadRecord */

export const Company = mongoose.model('Company', companySchema)
export const Contact = mongoose.model('Contact', contactSchema)
export const Lead = mongoose.model('Lead', leadSchema)
