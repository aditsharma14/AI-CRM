// The demo seed: two synthetic organisations from a fixed random seed, idempotent, and a --reset that touches only the
// organisations flagged as demo. It refuses to run unless DEMO_MODE=true (and, in production, DEMO_SEED_ALLOWED=true).
import mongoose from 'mongoose'
import { beforeAll, describe, expect, it } from 'vitest'

import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import { ActivityLog, Notification } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import WebhookEndpoint from '../src/models/WebhookEndpoint.js'
import { assertSeedAllowed, seedDemo } from '../src/services/demoSeedService.js'
import { seedOrg } from './helpers.js'

const NOW = new Date('2026-12-19T10:00:00.000Z')
const PASSWORDS = {
  DEMO_PASSWORD_OWNER: 'owner-demo-pass-1',
  DEMO_PASSWORD_ADMIN: 'admin-demo-pass-1',
  DEMO_PASSWORD_MANAGER: 'manager-demo-pass-1',
  DEMO_PASSWORD_MEMBER: 'member-demo-pass-1',
  DEMO_PASSWORD_NORTHWIND_OWNER: 'nw-owner-demo-pass-1',
  DEMO_PASSWORD_NORTHWIND_MANAGER: 'nw-manager-demo-pass-1',
  DEMO_PASSWORD_NORTHWIND_MEMBER: 'nw-member-demo-pass-1',
}
const OK_ENV = { DEMO_MODE: 'true', NODE_ENV: 'test', ...PASSWORDS }
const run = (options = {}) => seedDemo({ env: OK_ENV, now: NOW, ...options })

/** Every collection that holds tenant data, as a count per org id. */
const MODELS = { Lead, Contact, Company, Deal, Activity, Note, DealStageTotal, WebhookEndpoint, User, Log: ActivityLog }
async function snapshot(orgId) {
  const out = {}
  for (const [name, model] of Object.entries(MODELS)) out[name] = await model.find({ orgId }).sort({ _id: 1 }).lean()
  return JSON.stringify(out)
}

describe('who may seed', () => {
  it('refuses without DEMO_MODE=true', () => {
    expect(() => assertSeedAllowed({ ...OK_ENV, DEMO_MODE: 'false' })).toThrow(/DEMO_MODE=true/)
    expect(() => assertSeedAllowed({ ...PASSWORDS })).toThrow(/DEMO_MODE=true/)
  })

  it('refuses in production unless DEMO_SEED_ALLOWED=true too', () => {
    expect(() => assertSeedAllowed({ ...OK_ENV, NODE_ENV: 'production' })).toThrow(/DEMO_SEED_ALLOWED=true/)
    expect(() => assertSeedAllowed({ ...OK_ENV, NODE_ENV: 'production', DEMO_SEED_ALLOWED: 'true' })).not.toThrow()
  })

  it('names the password variable that is missing, and never a value', () => {
    const rest = { ...OK_ENV }
    delete rest.DEMO_PASSWORD_MANAGER
    expect(() => assertSeedAllowed(rest)).toThrow(/DEMO_PASSWORD_MANAGER/)
    expect(() => assertSeedAllowed({ ...OK_ENV, DEMO_PASSWORD_OWNER: 'short' })).toThrow(/DEMO_PASSWORD_OWNER/)
    try {
      assertSeedAllowed({ ...OK_ENV, DEMO_PASSWORD_OWNER: 'short' })
    } catch (err) {
      expect(String(err.message)).not.toContain('short')
    }
  })

  it('does not write anything when it refuses', async () => {
    const before = await Organization.countDocuments({})
    await expect(seedDemo({ env: { ...OK_ENV, DEMO_MODE: 'false' }, now: NOW })).rejects.toThrow(/DEMO_MODE=true/)
    expect(await Organization.countDocuments({})).toBe(before)
  })
})

describe('what it creates', () => {
  let result
  beforeAll(async () => {
    result = await run()
  })

  it('two demo organisations with their currency, flagged as demo', async () => {
    const orgs = await Organization.find({ isDemo: true }).select('+isDemo').sort({ name: 1 }).lean()
    expect(orgs.map((o) => [o.name, o.currency])).toEqual([
      ['Nimbus Demo Co', 'INR'],
      ['Northwind Demo', 'USD'],
    ])
    expect(result.orgs).toHaveLength(2)
  })

  it('the volumes the plan names, per organisation', async () => {
    for (const { orgId } of result.orgs) {
      expect(await Lead.countDocuments({ orgId })).toBe(250)
      expect(await Company.countDocuments({ orgId })).toBe(60)
      expect(await Contact.countDocuments({ orgId })).toBe(150)
      expect(await Deal.countDocuments({ orgId })).toBe(80)
      expect(await Activity.countDocuments({ orgId })).toBe(300)
      expect(await Note.countDocuments({ orgId })).toBe(200)
      expect(await WebhookEndpoint.countDocuments({ orgId })).toBe(2)
      expect(await Notification.countDocuments({ orgId })).toBeGreaterThan(10)
      expect(await ActivityLog.countDocuments({ orgId })).toBeGreaterThan(50)
    }
  })

  it('leads cover every status; deals cover every stage, won and lost included', async () => {
    for (const { orgId } of result.orgs) {
      const statuses = new Set(await Lead.distinct('status', { orgId }))
      expect([...statuses].sort()).toEqual(['contacted', 'converted', 'new', 'qualified', 'unqualified'])
      const stages = new Set(await Deal.distinct('stageKey', { orgId }))
      expect([...stages].sort()).toEqual(['lost', 'negotiation', 'new', 'proposal', 'qualified', 'won'])
      expect(await Deal.countDocuments({ orgId, status: 'won' })).toBeGreaterThan(0)
      expect(await Deal.countDocuments({ orgId, status: 'lost' })).toBeGreaterThan(0)
    }
  })

  it('every record belongs to its own org: nothing points at the other demo org', async () => {
    const [a, b] = result.orgs
    const aCompanies = new Set((await Company.find({ orgId: a.orgId }).select('_id').lean()).map((c) => String(c._id)))
    for (const lead of await Lead.find({ orgId: b.orgId, companyId: { $exists: true } }).lean()) {
      expect(aCompanies.has(String(lead.companyId))).toBe(false)
    }
    const aUsers = new Set((await User.find({ orgId: a.orgId }).select('_id').lean()).map((u) => String(u._id)))
    for (const deal of await Deal.find({ orgId: b.orgId }).select('ownerId').lean()) {
      expect(aUsers.has(String(deal.ownerId))).toBe(false)
    }
  })

  it('dates spread over the last 12 months, and none in the future', async () => {
    const [{ orgId }] = result.orgs
    const oldest = await Lead.findOne({ orgId }).sort({ createdAt: 1 }).lean()
    const newest = await Lead.findOne({ orgId }).sort({ createdAt: -1 }).lean()
    expect(NOW.getTime() - oldest.createdAt.getTime()).toBeGreaterThan(300 * 86_400_000)
    expect(NOW.getTime() - oldest.createdAt.getTime()).toBeLessThanOrEqual(366 * 86_400_000)
    expect(newest.createdAt.getTime()).toBeLessThanOrEqual(NOW.getTime())
  })

  it('per-stage deal totals equal the deals themselves, and the org is marked ready', async () => {
    for (const { orgId } of result.orgs) {
      const rows = await DealStageTotal.find({ orgId }).lean()
      const deals = await Deal.find({ orgId }).lean()
      for (const stageKey of new Set(deals.map((d) => d.stageKey))) {
        const mine = deals.filter((d) => d.stageKey === stageKey)
        const row = rows.find((r) => r.stageKey === stageKey)
        expect(row.count).toBe(mine.length)
        expect(row.value).toBeCloseTo(
          mine.reduce((sum, d) => sum + d.value, 0),
          4,
        )
      }
      const org = await Organization.findById(orgId).select('+stageTotalsReady').lean()
      expect(org.stageTotalsReady).toBe(true)
    }
  })

  it('every deal is in its org’s currency; the two orgs differ', async () => {
    const [a, b] = result.orgs
    expect(await Deal.distinct('currency', { orgId: a.orgId })).toEqual(['INR'])
    expect(await Deal.distinct('currency', { orgId: b.orgId })).toEqual(['USD'])
  })

  it('accounts for each role, on example.com, with hashed passwords from the environment, pre-verified', async () => {
    const users = await User.find({ email: /@(nimbus|northwind)-demo\.example\.com$/ })
      .select('+password')
      .lean()
    expect(users.map((u) => u.email).sort()).toEqual(
      [
        'admin@nimbus-demo.example.com',
        'manager@northwind-demo.example.com',
        'manager@nimbus-demo.example.com',
        'member@northwind-demo.example.com',
        'member@nimbus-demo.example.com',
        'owner@northwind-demo.example.com',
        'owner@nimbus-demo.example.com',
      ].sort(),
    )
    for (const u of users) {
      expect(u.isEmailVerified).toBe(true)
      expect(u.password).toMatch(/^\$2[aby]\$/)
      expect(Object.values(PASSWORDS)).not.toContain(u.password)
    }
    const owner = users.find((u) => u.email === 'owner@nimbus-demo.example.com')
    const bcrypt = (await import('bcrypt')).default
    expect(await bcrypt.compare(PASSWORDS.DEMO_PASSWORD_OWNER, owner.password)).toBe(true)
  })

  it('every email in the data is on example.com, and webhooks point at a local sink only', async () => {
    const emails = [
      ...(await Lead.distinct('email', {})),
      ...(await Contact.distinct('email', {})),
      ...(await User.distinct('email', {})),
    ].filter(Boolean)
    for (const email of emails) {
      if (/test\.dev$/.test(email)) continue // other tests' orgs in this file
      expect(email).toMatch(/@([a-z0-9-]+\.)?example\.com$/)
    }
    for (const hook of await WebhookEndpoint.find({ orgId: result.orgs[0].orgId }).lean()) {
      expect(new URL(hook.url).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/)
    }
  })

  it('is deterministic: the same inputs give the same names and values', async () => {
    const first = await Lead.find({ orgId: result.orgs[0].orgId }).sort({ name: 1 }).limit(20).lean()
    await run({ reset: true })
    const org = await Organization.findOne({ name: 'Nimbus Demo Co' }).lean()
    const again = await Lead.find({ orgId: org._id }).sort({ name: 1 }).limit(20).lean()
    expect(again.map((l) => [l.name, l.email, l.status, l.createdAt.toISOString()])).toEqual(
      first.map((l) => [l.name, l.email, l.status, l.createdAt.toISOString()]),
    )
  })
})

describe('idempotent, and --reset touches only demo orgs', () => {
  it('running twice leaves the same counts and does not duplicate anything', async () => {
    await run({ reset: true })
    const counts = async () => ({
      orgs: await Organization.countDocuments({}),
      leads: await Lead.countDocuments({}),
      users: await User.countDocuments({}),
      deals: await Deal.countDocuments({}),
    })
    const once = await counts()
    await run()
    expect(await counts()).toEqual(once)
  })

  it('--reset rebuilds the demo orgs and leaves a real org byte-for-byte identical', async () => {
    const real = await seedOrg('Real')
    await Lead.create({ orgId: real.org._id, name: 'Real lead', ownerId: real.users.owner._id })
    await Deal.create({
      orgId: real.org._id,
      title: 'Real deal',
      value: 5,
      currency: 'USD',
      stageKey: 'new',
      ownerId: real.users.owner._id,
    })
    await Notification.create({ orgId: real.org._id, userId: real.users.owner._id, message: 'hello' })
    const before = await snapshot(real.org._id)
    const orgBefore = JSON.stringify(await Organization.findById(real.org._id).lean())
    const demoIdsBefore = (await Organization.find({ isDemo: true }).select('+isDemo').lean()).map((o) => String(o._id))

    await run({ reset: true })

    expect(await snapshot(real.org._id)).toBe(before)
    expect(JSON.stringify(await Organization.findById(real.org._id).lean())).toBe(orgBefore)
    const demoIdsAfter = (await Organization.find({ isDemo: true }).select('+isDemo').lean()).map((o) => String(o._id))
    expect(demoIdsAfter).toHaveLength(2)
    expect(demoIdsAfter.some((id) => demoIdsBefore.includes(id))).toBe(false)
    // and nothing of the old demo orgs is left behind
    for (const id of demoIdsBefore) {
      for (const model of [Lead, Deal, Company, Contact, Activity, Note, User]) {
        expect(await model.countDocuments({ orgId: id })).toBe(0)
      }
    }
  })

  it('--reset never matches an org that merely has a demo-like name', async () => {
    const impostor = await Organization.create({ name: 'Nimbus Demo Co' })
    const lead = await Lead.create({ orgId: impostor._id, name: 'Keep me', ownerId: new mongoose.Types.ObjectId() })
    await run({ reset: true })
    expect(await Organization.findById(impostor._id)).not.toBeNull()
    expect(await Lead.findById(lead._id)).not.toBeNull()
  })
})
