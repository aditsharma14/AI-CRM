// @ts-check
// Seeds the two demo organisations (ADR 0032): synthetic, from a fixed random seed, idempotent, with a reset that deletes
// ONLY organisations flagged `isDemo`. It refuses to run unless DEMO_MODE=true (and, in production, DEMO_SEED_ALLOWED=true),
// and passwords come from the environment and are bcrypt-hashed by the User model like any other.
import mongoose from 'mongoose'

import { env } from '../config/index.js'
import { buildOrgData } from '../demo/build.js'
import { DEFAULT_COUNTS, DEMO_ORGS } from '../demo/orgSpecs.js'
import Activity from '../models/Activity.js'
import { Company, Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import DealStageTotal from '../models/DealStageTotal.js'
import { Log } from '../models/Logs.js'
import Note from '../models/Note.js'
import Organization from '../models/Organization.js'
import User from '../models/User.js'
import WebhookEndpoint from '../models/WebhookEndpoint.js'
import { seal } from '../utils/webhookCrypto.js'
import { scoreStaleLeads } from './leadScoreService.js'
import { reindexAll } from './ragIndexService.js'
import { groupDeals } from './stageTotalsService.js'

/** @typedef {{ leads: number, companies: number, contacts: number, deals: number, activities: number, notes: number }} Counts */
/** @typedef {Record<string, string | undefined>} Environment */

/**
 * Throws unless seeding is allowed here: DEMO_MODE=true, DEMO_SEED_ALLOWED=true as well in production, and every account
 * password present (8+ characters). The error names variables, never values.
 * @param {Environment} environment
 * @returns {void}
 */
export function assertSeedAllowed(environment) {
  if (environment.DEMO_MODE !== 'true') throw new Error('Refusing to seed: set DEMO_MODE=true to run the demo seed.')
  if (environment.NODE_ENV === 'production' && environment.DEMO_SEED_ALLOWED !== 'true') {
    throw new Error('Refusing to seed in production: DEMO_SEED_ALLOWED=true is also required.')
  }
  for (const { passwordVar } of DEMO_ORGS.flatMap((o) => o.accounts)) {
    const value = environment[passwordVar]
    if (!value || value.length < 8)
      throw new Error(`${passwordVar} must be set to a password of at least 8 characters.`)
  }
}

/**
 * Models with a tenant key: everything an organisation owns, found by its `orgId` path, so a collection added later is
 * wiped too and no list here can fall behind.
 * @returns {import('mongoose').Model<any>[]}
 */
function tenantModels() {
  return mongoose.modelNames().flatMap((name) => {
    const model = mongoose.model(name)
    return model.schema.path('orgId') && !model.baseModelName ? [model] : []
  })
}

/**
 * Deletes every organisation flagged `isDemo`, with everything it owns. Never matches on a name.
 * @returns {Promise<number>} Organisations deleted.
 */
export async function wipeDemoOrgs() {
  const ids = await Organization.find({ isDemo: true }).select('_id').lean()
  const orgIds = ids.map((o) => o._id)
  if (orgIds.length === 0) return 0
  for (const model of tenantModels()) await model.deleteMany({ orgId: { $in: orgIds } })
  await Organization.deleteMany({ _id: { $in: orgIds }, isDemo: true })
  return orgIds.length
}

/**
 * @param {import('../demo/orgSpecs.js').DemoOrgSpec} spec
 * @param {Environment} environment
 * @param {Date} now
 * @param {Counts} counts
 * @returns {Promise<{ orgId: mongoose.Types.ObjectId, name: string, currency: string, created: boolean }>} the created organisation
 */
async function createOrg(spec, environment, now, counts) {
  return mongoose.connection.transaction(async (session) => {
    const org = /** @type {any} */ (
      (
        await Organization.create([{ name: spec.name, currency: spec.currency, isDemo: true, plan: 'pro' }], {
          session,
        })
      )[0]
    )
    /** @type {{ _id: mongoose.Types.ObjectId, role: string, name: string }[]} */
    const users = []
    for (const account of spec.accounts) {
      // Created one by one: the model's pre-save hook hashes the password (bcrypt, like every account).
      const [user] = await User.create(
        [
          {
            orgId: org._id,
            name: account.name,
            email: `${account.role}@${spec.slug}-demo.example.com`,
            password: environment[account.passwordVar],
            role: account.role,
            isEmailVerified: true,
          },
        ],
        { session },
      )
      users.push({ _id: /** @type {any} */ (user)._id, role: account.role, name: account.name })
    }
    const owner = users.find((u) => u.role === 'owner')
    org.ownerId = owner?._id
    await org.save({ session })

    const data = buildOrgData({ spec, orgId: org._id, users, now, counts })
    // Dates are set on purpose (12 months of history), so the model's automatic timestamps are switched off.
    const opts = { session, timestamps: false }
    await Company.insertMany(data.companies, opts)
    await Contact.insertMany(data.contacts, opts)
    await Lead.insertMany(data.leads, opts)
    await Deal.insertMany(data.deals, opts)
    await Activity.insertMany(data.activities, opts)
    await Note.insertMany(data.notes, opts)
    await Log.insertMany(
      [
        ...data.logs.map((l) => ({ ...l, kind: 'activity_log' })),
        ...data.notifications.map((n) => ({ ...n, kind: 'notification' })),
      ],
      opts,
    )
    // Two endpoints that point at a local sink only. They are inactive: the SSRF guard (rightly) refuses local targets in
    // production, so a live one would fail every delivery and be disabled after ten.
    const sink = (/** @type {number} */ n) => ({
      orgId: org._id,
      url: `http://localhost:9099/demo-sink-${n}`,
      description: `Demo sink ${n} (inactive: local only)`,
      events: n === 1 ? ['*'] : ['lead.created', 'deal.stage_changed'],
      active: false,
      secrets: [seal('whsec_demo_not_a_real_secret', env.webhookKey)],
      secretHint: 'demo',
    })
    await WebhookEndpoint.insertMany([sink(1), sink(2)], opts)

    // The per-stage counters equal the deals (stageTotalsService.groupDeals), and the org reads them from now on.
    const groups = await groupDeals(org._id, session)
    await DealStageTotal.insertMany(
      groups.map((g) => ({
        orgId: org._id,
        stageKey: g._id.stageKey,
        currency: g._id.currency ?? null,
        count: g.count,
        valueMinor: g.valueMinor,
      })),
      { session },
    )
    await Organization.updateOne(
      { _id: org._id },
      { $set: { stageTotalsReady: true, dealMoneyReady: true } },
      { session },
    )
    return { orgId: org._id, name: spec.name, currency: spec.currency, created: true }
  })
}

/**
 * Seeds the demo organisations. Without `reset` an organisation that exists is left as it is (so a second run changes
 * nothing); with it every demo organisation is deleted first and rebuilt.
 * @param {{ env?: Environment, reset?: boolean, now?: Date, counts?: Partial<Counts>, log?: (line: string) => void }} [options]
 * @returns {Promise<{ orgs: { orgId: mongoose.Types.ObjectId, name: string, currency: string, created: boolean }[] }>}
 */
export async function seedDemo({
  env: environment = process.env,
  reset = false,
  now = new Date(),
  counts = {},
  log = () => {},
} = {}) {
  assertSeedAllowed(environment)
  const volumes = { ...DEFAULT_COUNTS, ...counts }
  if (reset) log(`reset: deleted ${await wipeDemoOrgs()} demo organisation(s)`)
  /** @type {{ orgId: mongoose.Types.ObjectId, name: string, currency: string, created: boolean }[]} */
  const orgs = []
  for (const spec of DEMO_ORGS) {
    const existing = await Organization.findOne({ name: spec.name, isDemo: true }).select('_id').lean()
    if (existing) {
      orgs.push({ orgId: existing._id, name: spec.name, currency: spec.currency, created: false })
      log(`${spec.name}: already there, left as it is`)
      continue
    }
    const made = await createOrg(spec, environment, now, volumes)
    orgs.push(made)
    // The normal jobs do the rest, in the worker: every lead is scored and every record indexed for the chat. Both do
    // nothing while AI is off (env.aiEnabled), and neither writes to the AI service from here.
    const orgId = String(made.orgId)
    await scoreStaleLeads({ apply: true, orgId, olderThanMs: 0 })
    await reindexAll({ apply: true, orgId })
    log(`${spec.name}: created`)
  }
  return { orgs }
}
