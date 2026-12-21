// What the lead service does besides the happy path: search, the company name on a lead, the audit words, the scoring and
// search-index jobs it queues, and everything a delete takes with it (audit R1-16: mutation survivors).
import mongoose from 'mongoose'
import request from 'supertest'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import AiBrief from '../src/models/AiBrief.js'
import AiJob from '../src/models/AiJob.js'
import { Company, Lead } from '../src/models/CRM.js'
import LeadScoreJob from '../src/models/LeadScoreJob.js'
import { ActivityLog } from '../src/models/Logs.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import * as dealsService from '../src/services/dealsService.js'
import * as leads from '../src/services/leadsService.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const api = '/api/v1/leads'
const saved = { aiEnabled: env.aiEnabled }
let a, b

beforeAll(async () => {
  a = await seedOrg('Lead details A')
  b = await seedOrg('Lead details B')
  await Lead.syncIndexes()
  await RagIndexJob.syncIndexes()
  await LeadScoreJob.syncIndexes()
})
beforeEach(async () => {
  env.aiEnabled = true
  await RagIndexJob.deleteMany({})
  await LeadScoreJob.deleteMany({})
})
afterEach(() => {
  env.aiEnabled = saved.aiEnabled
  vi.restoreAllMocks()
})

const as = (ctx, role = 'owner') => bearer(ctx.tokens[role])
const actorOf = (ctx, role) => ({ id: String(ctx.users[role]._id), orgId: String(ctx.org._id), role })

describe('listing', () => {
  it('?q= finds a lead by name and by email, and nothing else', async () => {
    const tag = `zebra${Date.now()}`
    await Lead.create({ orgId: a.org._id, name: `Quokka ${tag}`, ownerId: a.users.owner._id })
    await Lead.create({ orgId: a.org._id, name: 'Plain', email: `${tag}@mail.test`, ownerId: a.users.owner._id })
    await Lead.create({ orgId: a.org._id, name: 'Unrelated', email: 'x@mail.test', ownerId: a.users.owner._id })
    const res = await request(app).get(`${api}?q=${tag}`).set(as(a))
    expect(res.status).toBe(200)
    expect(res.body.data.map((l) => l.name).sort()).toEqual(['Plain', `Quokka ${tag}`])
  })

  it('a lead carries its company as { _id, name } and nothing more', async () => {
    const company = await Company.create({
      orgId: a.org._id,
      name: 'Acme Ltd',
      industry: 'Tools',
      ownerId: a.users.owner._id,
    })
    const lead = await Lead.create({
      orgId: a.org._id,
      name: 'Carrier company',
      companyId: company._id,
      ownerId: a.users.owner._id,
    })
    const res = await request(app).get(`${api}/${lead._id}`).set(as(a))
    expect(res.body.data.companyId).toEqual({ _id: String(company._id), name: 'Acme Ltd' })
    const list = await request(app).get(`${api}?q=carrier`).set(as(a))
    expect(list.body.data[0].companyId).toEqual({ _id: String(company._id), name: 'Acme Ltd' })
  })

  it("a company of another org is refused as the lead's company", async () => {
    const theirs = await Company.create({ orgId: b.org._id, name: 'Theirs', ownerId: b.users.owner._id })
    const res = await request(app)
      .post(api)
      .set(as(a))
      .send({ name: 'Sneaky', companyId: String(theirs._id) })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.status).toBeLessThan(500)
  })
})

describe('the audit entry and the jobs a write queues', () => {
  it('create, update and delete are logged as "lead" with the lead named', async () => {
    const created = await request(app).post(api).set(as(a)).send({ name: 'Logged lead' })
    const id = created.body.data._id
    await request(app).patch(`${api}/${id}`).set(as(a)).send({ name: 'Logged lead 2' })
    await request(app).delete(`${api}/${id}`).set(as(a))
    const entries = await ActivityLog.find({ orgId: a.org._id, entityId: id }).sort({ createdAt: 1 })
    expect(entries.map((e) => e.action)).toEqual(['create', 'update', 'delete'])
    expect(entries.every((e) => e.entityType === 'lead')).toBe(true)
    expect(entries[0].message).toBe('Created lead "Logged lead"')
  })

  it('a new lead is queued for a search-index update and for a score; a delete queues no score', async () => {
    const created = await request(app).post(api).set(as(a)).send({ name: 'Queued' })
    const id = new mongoose.Types.ObjectId(created.body.data._id)
    expect(
      await RagIndexJob.findOne({ recordType: 'lead', recordId: id, kind: 'index', state: 'queued' }),
    ).not.toBeNull()
    expect(await LeadScoreJob.countDocuments({ leadId: id, state: 'queued' })).toBe(1)
    await LeadScoreJob.deleteMany({})
    await request(app).delete(`${api}/${id}`).set(as(a))
    expect(await LeadScoreJob.countDocuments({ leadId: id })).toBe(0)
  })

  it('with AI off no job is queued at all', async () => {
    env.aiEnabled = false
    const created = await request(app).post(api).set(as(a)).send({ name: 'Quiet' })
    const id = created.body.data._id
    expect(await LeadScoreJob.countDocuments({ leadId: id })).toBe(0)
    expect(await RagIndexJob.countDocuments({ recordId: id })).toBe(0)
  })
})

describe('convert', () => {
  it('marks the lead with its deal and the time, bumps its version and queues a search-index update', async () => {
    const lead = await makeRecord('leads', a.org, a.users.owner)
    const before = Date.now()
    const res = await request(app).post(`${api}/${lead._id}/convert`).set(as(a)).send({})
    expect(res.status).toBe(201)
    const stored = await Lead.findById(lead._id)
    expect(stored.status).toBe('converted')
    expect(String(stored.convertedToDealId)).toBe(res.body.data._id)
    expect(stored.convertedAt.getTime()).toBeGreaterThanOrEqual(before - 1000)
    expect(stored.version).toBe(lead.version + 1)
    expect(await RagIndexJob.findOne({ recordType: 'lead', recordId: lead._id, kind: 'index' })).not.toBeNull()
    const entry = await ActivityLog.findOne({ orgId: a.org._id, entityId: lead._id, action: 'convert' })
    expect(entry.message).toBe('Converted lead "Lead" into a deal')
  })

  it('a second convert is refused with its code and words', async () => {
    const lead = await makeRecord('leads', a.org, a.users.owner)
    await request(app).post(`${api}/${lead._id}/convert`).set(as(a)).send({})
    const again = await request(app).post(`${api}/${lead._id}/convert`).set(as(a)).send({})
    expect(again.status).toBe(400)
    expect(again.body.error).toEqual({ code: 'ALREADY_CONVERTED', message: 'This lead has already been converted.' })
  })

  it("a member may not convert another member's lead (403), a manager may; another org's lead is a 404", async () => {
    const lead = await makeRecord('leads', a.org, a.users.manager)
    expect((await request(app).post(`${api}/${lead._id}/convert`).set(as(a, 'member')).send({})).status).toBe(403)
    expect((await Lead.findById(lead._id)).status).not.toBe('converted')
    expect((await request(app).post(`${api}/${lead._id}/convert`).set(as(b)).send({})).status).toBe(404)
    expect((await request(app).post(`${api}/${lead._id}/convert`).set(as(a, 'manager')).send({})).status).toBe(201)
  })
})

describe('remove', () => {
  const brief = (ctx, leadId) => ({
    orgId: ctx.org._id,
    leadId,
    key: String(Math.random()),
    brief: {
      summary: 's',
      nextAction: { action: 'a', dueDate: '2030-01-01' },
      followUpEmail: { subject: 's', body: 'b' },
      citations: [],
    },
    provider: 'fake',
    model: 'fake',
    promptVersion: '1',
    createdAt: new Date(),
  })
  const job = (ctx, leadId, extra = {}) => ({ orgId: ctx.org._id, leadId, key: String(Math.random()), ...extra })

  it('takes its briefs, ends its open jobs (and their bundle) and queues the index delete; others stay', async () => {
    const lead = await makeRecord('leads', a.org, a.users.owner)
    const other = await makeRecord('leads', a.org, a.users.owner)
    await AiBrief.create([brief(a, lead._id), brief(a, other._id)])
    const [queued, running, done, othersJob] = await AiJob.create([
      job(a, lead._id, { state: 'queued', bundle: { text: 'secret' } }),
      job(a, lead._id, {
        state: 'running',
        lockedBy: 'w1',
        lockedUntil: new Date(Date.now() + 60_000),
        bundle: { text: 'secret' },
      }),
      job(a, lead._id, { state: 'done' }),
      job(a, other._id, { state: 'queued', bundle: { text: 'keep' } }),
    ])

    const res = await request(app).delete(`${api}/${lead._id}`).set(as(a))
    expect(res.status).toBe(200)

    expect(await AiBrief.countDocuments({ leadId: lead._id })).toBe(0)
    expect(await AiBrief.countDocuments({ leadId: other._id })).toBe(1)
    for (const id of [queued._id, running._id]) {
      const j = await AiJob.collection.findOne({ _id: id })
      expect(j.state).toBe('failed')
      expect(j.error).toEqual({ code: 'NOT_FOUND', message: 'This lead was deleted.' })
      expect(j.finishedAt).toBeInstanceOf(Date)
      expect(j.lockedBy).toBeNull()
      expect(j.lockedUntil).toBeNull()
      expect(j).not.toHaveProperty('bundle')
    }
    expect((await AiJob.findById(done._id)).state).toBe('done')
    const kept = await AiJob.collection.findOne({ _id: othersJob._id })
    expect(kept.state).toBe('queued')
    expect(kept.bundle).toEqual({ text: 'keep' })
    expect(await RagIndexJob.findOne({ recordType: 'lead', recordId: lead._id, kind: 'delete' })).not.toBeNull()
  })

  it("does not touch another org's briefs or jobs for a lead with the same id", async () => {
    const lead = await makeRecord('leads', a.org, a.users.owner)
    await AiBrief.create(brief(b, lead._id))
    await AiJob.create(job(b, lead._id, { state: 'queued' }))
    await request(app).delete(`${api}/${lead._id}`).set(as(a))
    expect(await AiBrief.countDocuments({ orgId: b.org._id, leadId: lead._id })).toBe(1)
    expect((await AiJob.findOne({ orgId: b.org._id, leadId: lead._id })).state).toBe('queued')
  })

  it("the service: a member gets 403 on another's lead and nothing is deleted; another org's lead is a 404", async () => {
    const lead = await makeRecord('leads', a.org, a.users.manager)
    await expect(leads.remove(actorOf(a, 'member'), String(lead._id))).rejects.toMatchObject({ status: 403 })
    expect(await Lead.countDocuments({ _id: lead._id })).toBe(1)
    await expect(leads.remove(actorOf(b, 'owner'), String(lead._id))).rejects.toMatchObject({ status: 404 })
    expect(await Lead.countDocuments({ _id: lead._id })).toBe(1)
  })

  it('the audit entry names the lead', async () => {
    const lead = await Lead.create({ orgId: a.org._id, name: 'Gone soon', ownerId: a.users.owner._id })
    await request(app).delete(`${api}/${lead._id}`).set(as(a))
    const entry = await ActivityLog.findOne({ orgId: a.org._id, entityId: lead._id, action: 'delete' })
    expect(entry.message).toBe('Deleted lead "Gone soon"')
  })
})

// Fails only the entry of the lead's own write: a convert also logs the deal it makes, earlier, and that must still pass.
const failAuditOf = (action) => {
  const real = ActivityLog.create.bind(ActivityLog)
  return vi.spyOn(ActivityLog, 'create').mockImplementation((docs, ...rest) => {
    if (Array.isArray(docs) && docs[0]?.action === action && docs[0]?.entityType === 'lead')
      return Promise.reject(new Error('simulated audit failure'))
    return real(docs, ...rest)
  })
}

describe('a failed audit write rolls the whole write back', () => {
  it('convert: no deal, the lead is not converted and no search-index job is left behind', async () => {
    const lead = await makeRecord('leads', a.org, a.users.owner)
    await RagIndexJob.deleteMany({})
    failAuditOf('convert')
    const res = await request(app).post(`${api}/${lead._id}/convert`).set(as(a)).send({})
    expect(res.status).toBe(500)
    vi.restoreAllMocks()
    expect((await Lead.findById(lead._id)).status).not.toBe('converted')
    expect(await RagIndexJob.countDocuments({ recordId: lead._id })).toBe(0)
  })

  it('update: a failed audit write leaves no score job and no change', async () => {
    const lead = await makeRecord('leads', a.org, a.users.owner)
    await LeadScoreJob.deleteMany({})
    failAuditOf('update')
    const res = await request(app).patch(`${api}/${lead._id}`).set(as(a)).send({ name: 'Renamed' })
    expect(res.status).toBe(500)
    vi.restoreAllMocks()
    expect((await Lead.findById(lead._id)).name).toBe('Lead')
    expect(await LeadScoreJob.countDocuments({ leadId: lead._id })).toBe(0)
  })

  it('delete: the lead, its brief, its open job and the index-delete job are all as they were', async () => {
    const lead = await makeRecord('leads', a.org, a.users.owner)
    await RagIndexJob.deleteMany({})
    await AiBrief.create({
      orgId: a.org._id,
      leadId: lead._id,
      key: 'k',
      brief: {
        summary: 's',
        nextAction: { action: 'a', dueDate: '2030-01-01' },
        followUpEmail: { subject: 's', body: 'b' },
        citations: [],
      },
      provider: 'fake',
      model: 'fake',
      promptVersion: '1',
      createdAt: new Date(),
    })
    const queued = await AiJob.create({
      orgId: a.org._id,
      leadId: lead._id,
      key: 'kk',
      state: 'queued',
      bundle: { t: 1 },
    })
    failAuditOf('delete')
    const res = await request(app).delete(`${api}/${lead._id}`).set(as(a))
    expect(res.status).toBe(500)
    vi.restoreAllMocks()
    expect(await Lead.countDocuments({ _id: lead._id })).toBe(1)
    expect(await AiBrief.countDocuments({ leadId: lead._id })).toBe(1)
    const job = await AiJob.collection.findOne({ _id: queued._id })
    expect(job.state).toBe('queued')
    expect(job.bundle).toEqual({ t: 1 })
    expect(await RagIndexJob.countDocuments({ recordId: lead._id })).toBe(0)
  })
})

describe('converting a lead that is already converted', () => {
  it('is refused before any deal is built: no deal is even attempted', async () => {
    const lead = await Lead.create({
      orgId: a.org._id,
      name: 'Done lead',
      ownerId: a.users.owner._id,
      status: 'converted',
    })
    const create = vi.spyOn(dealsService, 'create')
    await expect(leads.convertToDeal(actorOf(a, 'owner'), String(lead._id), {})).rejects.toMatchObject({
      status: 400,
      code: 'ALREADY_CONVERTED',
    })
    expect(create).not.toHaveBeenCalled()
  })
})

describe('a convert that finds no lead left to mark', () => {
  const lose = (lead, { remove }) =>
    vi.spyOn(Lead, 'findOneAndUpdate').mockImplementationOnce(async (_filter, _update, options) => {
      // Deleted inside the same transaction, so that the follow-up read sees the deletion as a retried convert would.
      if (remove) await Lead.deleteOne({ _id: lead._id }).session(options.session)
      return null
    })

  it('says "not found" when the lead was deleted meanwhile, even though other leads exist in the org', async () => {
    await Lead.create({ orgId: a.org._id, name: 'Bystander', ownerId: a.users.owner._id })
    const lead = await Lead.create({ orgId: a.org._id, name: 'Deleted midway', ownerId: a.users.owner._id })
    lose(lead, { remove: true })
    await expect(leads.convertToDeal(actorOf(a, 'owner'), String(lead._id), {})).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Lead not found.',
    })
  })

  it('says "already converted" when the lead is still there', async () => {
    const lead = await Lead.create({ orgId: a.org._id, name: 'Beaten to it', ownerId: a.users.owner._id })
    lose(lead, { remove: false })
    await expect(leads.convertToDeal(actorOf(a, 'owner'), String(lead._id), {})).rejects.toMatchObject({
      status: 400,
      code: 'ALREADY_CONVERTED',
    })
  })
})
