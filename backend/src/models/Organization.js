// @ts-check
// Tenant root: profile, embedded teams[], pipelineStages[], emailTemplates[].
import mongoose from 'mongoose'

import { CURRENCIES } from '../utils/currencies.js'

const { Schema } = mongoose

// Small, low-cardinality, always read with the org — embedded rather than
// referenced collections.
const teamSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    memberIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  },
  { timestamps: true },
)

const pipelineStageSchema = new Schema(
  {
    key: { type: String, required: true },
    label: { type: String, required: true },
    order: { type: Number, required: true },
    // What entering this stage does to a deal: close it as won or lost. null = closes nothing, on purpose; absent = an
    // org from before the flag (scripts/backfill-closing-stages.js sets it; utils/pipeline.js reads it).
    closes: { type: String, enum: ['won', 'lost', null] },
  },
  { _id: false },
)

const emailTemplateSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    subject: { type: String, required: true },
    body: { type: String, required: true },
  },
  { timestamps: true },
)

const inviteTokenSchema = new Schema(
  {
    tokenHash: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    role: { type: String, enum: ['admin', 'manager', 'member'], required: true },
    // Who issued it. A removal or a demotion pulls the invites its person issued, and acceptInvite refuses one whose issuer
    // is no longer a member with the power to invite (audit R3-01). Invites from before this field have none.
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
)

const DEFAULT_PIPELINE_STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'qualified', label: 'Qualified', order: 1 },
  { key: 'proposal', label: 'Proposal', order: 2 },
  { key: 'negotiation', label: 'Negotiation', order: 3 },
  { key: 'won', label: 'Closed Won', order: 4, closes: 'won' },
  { key: 'lost', label: 'Closed Lost', order: 5, closes: 'lost' },
]

const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    plan: { type: String, enum: ['trial', 'pro', 'enterprise'], default: 'trial' },
    // What the dashboard totals are shown in, and a new deal's currency when it names none. USD for orgs from before.
    currency: { type: String, enum: CURRENCIES, default: 'USD' },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User' },

    teams: { type: [teamSchema], default: [] },
    pipelineStages: { type: [pipelineStageSchema], default: () => DEFAULT_PIPELINE_STAGES },
    // Bumped by every write that decides which deals sit in which stage: removing a stage, and a deal entering one
    // (dealsService). Two such writes on one org conflict, so a stage can't be removed while a deal moves into it.
    // Internal: never in an API response (select: false), so the contracts/ shapes don't change.
    pipelineRev: { type: Number, default: 0, select: false },
    // True once the org's DealStageTotal rows are known to match its deals: set at registration (no deals yet) and by
    // scripts/reconcile-stage-totals.js --apply. Until then the board and dashboard group the deals themselves, whatever
    // rows the first writes after a deploy made. Internal (select: false), so no API shape changes.
    stageTotalsReady: { type: Boolean, default: false, select: false },
    // True once every deal of the org holds `valueMinor` (whole minor units, ADR 0039): set at registration (no deals yet), by the
    // demo seed and by scripts/migrate-deal-money.js --apply, cleared by --rollback. Until then the board and dashboard add
    // the deals' decimal value themselves (utils/money.js::MINOR_OF_DEAL) and ignore the counters. Internal (select: false).
    dealMoneyReady: { type: Boolean, default: false, select: false },
    // True for the two seeded demo organisations (scripts/seed-demo.js). Their users' tokens carry `demo`, which DEMO_MODE
    // turns into read-only guards and stricter limits (ADR 0032). Internal (select: false): no API shape changes.
    isDemo: { type: Boolean, default: false, select: false },
    emailTemplates: { type: [emailTemplateSchema], default: [] },
    inviteTokens: { type: [inviteTokenSchema], default: [], select: false },
  },
  { timestamps: true },
)

organizationSchema.index({ 'inviteTokens.tokenHash': 1 })

/** Plain field shape inferred from the schema — what services read and write. */
/** @typedef {import('mongoose').InferSchemaType<typeof organizationSchema>} OrganizationRecord */

export default mongoose.model('Organization', organizationSchema)
