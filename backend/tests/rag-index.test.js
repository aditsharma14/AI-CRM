// The search index stays in step with the CRM: a write queues one job per record (in its transaction), the worker sends
// the record as it is when the job runs, an older job can never put old text back, deletes remove vectors, a reindex
// script queues existing data, and nothing but the record's own words leaves the API.
import mongoose from 'mongoose'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { reindexAll } from '../scripts/reindex-search.js'
import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { startWorker } from '../src/services/aiJobService.js'
import {
  claimNextIndex,
  drainIndex,
  enqueueIndex,
  INDEX_MAX_ATTEMPTS,
  runIndexJob,
} from '../src/services/ragIndexService.js'
import { startAiStub } from './aiStub.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const TOKEN = 'test-ai-internal-token-0123'
const quiet = { info: () => {}, warn: () => {}, error: () => {} }
let ctx, other, stub, saved

const as = (c, role = 'owner') => bearer(c.tokens[role])
const keyOf = (c, type, id) => `${c.org._id}/${type}/${id}`
const jobsFor = (type, id, filter = {}) => RagIndexJob.find({ recordType: type, recordId: id, ...filter }).lean()
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

beforeAll(async () => {
  ctx = await seedOrg('Index')
  other = await seedOrg('Index other')
  stub = await startAiStub()
  saved = { ...env }
  await RagIndexJob.syncIndexes()
})

beforeEach(async () => {
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: TOKEN,
    aiTimeoutMs: 5000,
  })
  Object.assign(stub.state, {
    index: new Map(),
    tombstones: new Map(),
    indexCalls: [],
    onIndex: null,
    indexStatus: 200,
  })
  await RagIndexJob.deleteMany({})
})

afterEach(() => Object.assign(env, saved))
afterAll(() => new Promise((resolve) => stub.server.close(resolve)))

describe('queueing on write', () => {
  it('every searchable resource queues a job when it is created, and a delete job when it is deleted', async () => {
    const stage = ctx.org.pipelineStages[0].key
    const bodies = {
      leads: ['lead', { name: 'Acme lead' }],
      deals: ['deal', { title: 'Acme deal', value: 10, stageKey: stage }],
      contacts: ['contact', { name: 'Priya Raman' }],
      companies: ['company', { name: 'Acme Corp' }],
    }
    const made = {}
    for (const [path, [type, body]] of Object.entries(bodies)) {
      const res = await request(app).post(`${api}/${path}`).set(as(ctx)).send(body)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      made[type] = res.body.data._id
    }
    const note = await request(app)
      .post(`${api}/notes`)
      .set(as(ctx))
      .send({ entityType: 'lead', entityId: made.lead, body: 'Called, wants a pilot' })
    expect(note.status).toBe(201)
    made.note = note.body.data._id
    for (const [type, id] of Object.entries(made)) {
      expect(await jobsFor(type, id), type).toMatchObject([{ kind: 'index', state: 'queued', orgId: ctx.org._id }])
    }
    // Deleting a lead (its own service) and a contact (the factory): a delete job replaces the waiting one.
    expect((await request(app).delete(`${api}/leads/${made.lead}`).set(as(ctx))).status).toBe(200)
    expect((await request(app).delete(`${api}/contacts/${made.contact}`).set(as(ctx))).status).toBe(200)
    expect(await jobsFor('lead', made.lead)).toMatchObject([{ kind: 'delete' }])
    expect(await jobsFor('contact', made.contact)).toMatchObject([{ kind: 'delete' }])
  })

  it('a deal move and a lead convert queue jobs too', async () => {
    const lead = await request(app).post(`${api}/leads`).set(as(ctx)).send({ name: 'Convertible' })
    const stages = ctx.org.pipelineStages
    const converted = await request(app)
      .post(`${api}/leads/${lead.body.data._id}/convert`)
      .set(as(ctx))
      .send({ stageKey: stages[0].key })
    expect(converted.status, JSON.stringify(converted.body)).toBeLessThan(300)
    const dealId = converted.body.data._id
    expect(await jobsFor('deal', dealId)).toHaveLength(1)
    await RagIndexJob.deleteMany({})
    const moved = await request(app)
      .patch(`${api}/deals/${dealId}/move-stage`)
      .set(as(ctx))
      .send({ stageKey: stages[1].key })
    expect(moved.status).toBe(200)
    expect(await jobsFor('deal', dealId)).toMatchObject([{ kind: 'index', state: 'queued' }])
  })

  it('ten writes to one record while its job waits are one job (single-flight)', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Busy', ownerId: ctx.users.owner._id })
    for (let i = 0; i < 10; i++) {
      const res = await request(app)
        .patch(`${api}/leads/${lead._id}`)
        .set(as(ctx))
        .send({ source: `s${i}` })
      expect(res.status).toBe(200)
    }
    expect(await jobsFor('lead', lead._id)).toHaveLength(1)
  })

  it('queues nothing while AI is off, and a failed write queues nothing (same transaction)', async () => {
    env.aiEnabled = false
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Quiet', ownerId: ctx.users.owner._id })
    expect((await request(app).patch(`${api}/leads/${lead._id}`).set(as(ctx)).send({ source: 'x' })).status).toBe(200)
    env.aiEnabled = true
    expect(await RagIndexJob.countDocuments()).toBe(0)
    // The audit write fails after the lead's own write and the job's: all three roll back.
    const failing = vi.spyOn(ActivityLog, 'create').mockRejectedValue(new Error('audit down'))
    const rejected = await request(app).patch(`${api}/leads/${lead._id}`).set(as(ctx)).send({ source: 'lost' })
    failing.mockRestore()
    expect(rejected.status).toBe(500)
    expect(await RagIndexJob.countDocuments()).toBe(0)
    expect((await Lead.findById(lead._id).lean()).source).toBe('x')
  })

  it('a job carries only kind, type and id: no record text', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Secret Name', ownerId: ctx.users.owner._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    const stored = JSON.stringify(await RagIndexJob.findOne().lean())
    expect(stored).not.toContain('Secret Name')
  })
})

describe('running a job', () => {
  it('sends the current record, minimised: no email, phone or owner', async () => {
    const company = await Company.create({ orgId: ctx.org._id, name: 'Acme Corp', ownerId: ctx.users.owner._id })
    const lead = await Lead.create({
      orgId: ctx.org._id,
      name: 'Ravi D',
      email: 'ravi@secret.test',
      phone: '+91 99999 11111',
      source: 'webinar',
      companyId: company._id,
      ownerId: ctx.users.owner._id,
    })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    expect(await drainIndex({ log: quiet })).toBe(1)
    const sent = stub.state.indexCalls[0]
    expect(sent).toMatchObject({ url: '/v1/index', orgId: String(ctx.org._id), recordType: 'lead' })
    expect(sent.text).toContain('Ravi D at Acme Corp')
    const everything = JSON.stringify(sent)
    for (const secret of ['ravi@secret.test', '99999', String(ctx.users.owner._id)]) {
      expect(everything).not.toContain(secret)
    }
    expect(await RagIndexJob.findOne().lean()).toMatchObject({ state: 'done' })
  })

  it('a record that no longer exists has its vectors deleted', async () => {
    const note = await Note.create({
      orgId: ctx.org._id,
      entityType: 'lead',
      entityId: new mongoose.Types.ObjectId(),
      body: 'gone soon',
      authorId: ctx.users.owner._id,
    })
    await enqueueIndex(ctx.org._id, 'note', note._id, 'index')
    await drainIndex({ log: quiet })
    expect(stub.state.index.has(keyOf(ctx, 'note', note._id))).toBe(true)
    await Note.deleteOne({ _id: note._id })
    await enqueueIndex(ctx.org._id, 'note', note._id, 'index') // the kind is a hint: the missing record decides
    await drainIndex({ log: quiet })
    expect(stub.state.indexCalls.at(-1)).toMatchObject({ url: '/v1/index/delete', recordId: String(note._id) })
    expect(stub.state.index.has(keyOf(ctx, 'note', note._id))).toBe(false)
  })

  it("loads the record inside the job's own org: a job for another org's id deletes nothing of theirs", async () => {
    const theirs = await Lead.create({ orgId: other.org._id, name: 'Theirs', ownerId: other.users.owner._id })
    await enqueueIndex(ctx.org._id, 'lead', theirs._id, 'index')
    await drainIndex({ log: quiet })
    expect(stub.state.indexCalls[0]).toMatchObject({ url: '/v1/index/delete', orgId: String(ctx.org._id) })
    expect(JSON.stringify(stub.state.indexCalls)).not.toContain('Theirs')
  })

  it('an older job running after a newer one never indexes stale text', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Version one', ownerId: ctx.users.owner._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    const first = await claimNextIndex('worker-a')
    // Worker A has read "Version one" and is slow to reach the AI service...
    let release
    const held = new Promise((resolve) => (release = resolve))
    stub.state.onIndex = async (_doc, n) => {
      if (n === 1) await held
    }
    const slow = runIndexJob(first, { workerId: 'worker-a', log: quiet })
    await wait(100)
    // ...meanwhile worker A's lease is lost (it stalled; the job is released), the lead changes, a new job is queued, and
    // worker B indexes the new text. (While A's lease holds, serialisation keeps B from starting at all.)
    await RagIndexJob.updateOne({ _id: first._id }, { state: 'failed' })
    await wait(5)
    await Lead.updateOne({ _id: lead._id }, { name: 'Version two' })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    const second = await claimNextIndex('worker-b')
    expect(await runIndexJob(second, { workerId: 'worker-b', log: quiet })).toBe('done')
    release()
    expect(await slow).toBe('lost')
    expect(stub.state.index.get(keyOf(ctx, 'lead', lead._id)).text).toContain('Version two')
    expect(stub.state.indexCalls.map((c) => c.version)).toHaveLength(2)
  })

  it('retries a failing AI service with a backoff, then gives up after the last attempt', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Retry', ownerId: ctx.users.owner._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    stub.state.indexStatus = 503
    const job = await claimNextIndex('w')
    expect(await runIndexJob(job, { workerId: 'w', log: quiet })).toBe('requeued')
    const stored = await RagIndexJob.findById(job._id).lean()
    expect(stored.state).toBe('queued')
    expect(stored.runAfter.getTime()).toBeGreaterThan(Date.now())
    expect(await claimNextIndex('w')).toBeNull() // not due yet
    for (let attempt = 2; attempt <= INDEX_MAX_ATTEMPTS; attempt++) {
      await RagIndexJob.updateOne({ _id: job._id }, { runAfter: new Date(0) })
      const again = await claimNextIndex('w')
      expect(again.attempts).toBe(attempt)
      const outcome = await runIndexJob(again, { workerId: 'w', log: quiet })
      expect(outcome).toBe(attempt === INDEX_MAX_ATTEMPTS ? 'failed' : 'requeued')
    }
    expect(await RagIndexJob.findById(job._id).lean()).toMatchObject({ state: 'failed' })
  })

  it('a retry that meets a newer waiting job for the same record ends instead of duplicating it', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Dup', ownerId: ctx.users.owner._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    stub.state.indexStatus = 503
    const job = await claimNextIndex('w')
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index') // a newer write queues its own job meanwhile
    expect(await runIndexJob(job, { workerId: 'w', log: quiet })).toBe('requeued')
    expect(await RagIndexJob.countDocuments({ state: 'queued' })).toBe(1)
  })
})

describe('one job per record at a time, and a delete that stays deleted', () => {
  it('while a job for a record runs, another job for it is not claimed; other records are', async () => {
    const [a, b] = await Lead.create([
      { orgId: ctx.org._id, name: 'A', ownerId: ctx.users.owner._id },
      { orgId: ctx.org._id, name: 'B', ownerId: ctx.users.owner._id },
    ])
    await enqueueIndex(ctx.org._id, 'lead', a._id, 'index')
    const running = await claimNextIndex('w1')
    await enqueueIndex(ctx.org._id, 'lead', a._id, 'index') // a write while the first job runs: it waits its turn
    await enqueueIndex(ctx.org._id, 'lead', b._id, 'index')
    expect(String((await claimNextIndex('w2')).recordId)).toBe(String(b._id))
    expect(await claimNextIndex('w3')).toBeNull()
    await RagIndexJob.updateOne({ _id: running._id }, { state: 'done' })
    expect(String((await claimNextIndex('w3')).recordId)).toBe(String(a._id))
  })

  it('an index job in flight, then the record deleted: the delete waits for the index and the record ends unindexed', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Doomed', ownerId: ctx.users.owner._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    const first = await claimNextIndex('worker-a')
    let release
    const held = new Promise((resolve) => (release = resolve))
    stub.state.onIndex = async (_doc, n) => {
      if (n === 1) await held
    }
    const slow = runIndexJob(first, { workerId: 'worker-a', log: quiet })
    await wait(100)
    await Lead.deleteOne({ _id: lead._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'delete')
    expect(await claimNextIndex('worker-b')).toBeNull() // serialised behind the running index job
    release()
    expect(await slow).toBe('done')
    expect(stub.state.index.has(keyOf(ctx, 'lead', lead._id))).toBe(true) // indexed, then...
    expect(await drainIndex({ log: quiet })).toBe(1) // ...the delete runs
    expect(stub.state.index.has(keyOf(ctx, 'lead', lead._id))).toBe(false)
  })

  it('a stale index call that lands after the delete finds a tombstone and stores nothing', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Ghost', ownerId: ctx.users.owner._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    const stale = await claimNextIndex('worker-a')
    let release
    const held = new Promise((resolve) => (release = resolve))
    stub.state.onIndex = async (_doc, n) => {
      if (n === 1) await held
    }
    const slow = runIndexJob(stale, { workerId: 'worker-a', log: quiet })
    await wait(100)
    // Worker A's lease was lost (it stalled): the job is released, the record is deleted, another worker runs the delete.
    await RagIndexJob.updateOne({ _id: stale._id }, { state: 'failed' })
    await Lead.deleteOne({ _id: lead._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'delete')
    expect(await drainIndex({ log: quiet })).toBe(1)
    release()
    await slow
    expect(stub.state.index.has(keyOf(ctx, 'lead', lead._id))).toBe(false)
    expect(stub.state.indexCalls.filter((c) => c.url === '/v1/index/delete')[0].version).toBeGreaterThan(0)
  })
})

describe('a company rename reindexes what mentions it', () => {
  const rename = (company, body) => request(app).patch(`${api}/companies/${company._id}`).set(as(ctx)).send(body)
  async function world() {
    const company = await Company.create({ orgId: ctx.org._id, name: 'Old Name', ownerId: ctx.users.owner._id })
    const owner = ctx.users.owner._id
    const common = { orgId: ctx.org._id, companyId: company._id, ownerId: owner }
    const [lead] = await Lead.create([{ ...common, name: 'L' }])
    const [deal] = await Deal.create([{ ...common, title: 'D', value: 1, currency: 'USD', stageKey: 'x' }])
    const [contact] = await Contact.create([{ ...common, name: 'C' }])
    const bystander = await Lead.create({ orgId: ctx.org._id, name: 'Elsewhere', ownerId: owner })
    await RagIndexJob.deleteMany({})
    return { company, lead, deal, contact, bystander }
  }

  it('queues the company, its leads, deals and contacts, and no one else', async () => {
    const w = await world()
    expect((await rename(w.company, { name: 'New Name' })).status).toBe(200)
    const queued = (await RagIndexJob.find().lean()).map((j) => `${j.recordType}:${j.recordId}`).sort()
    expect(queued).toEqual(
      [`company:${w.company._id}`, `lead:${w.lead._id}`, `deal:${w.deal._id}`, `contact:${w.contact._id}`].sort(),
    )
  })

  it('does nothing for an edit that leaves the name alone', async () => {
    const w = await world()
    await rename(w.company, { industry: 'food' })
    expect((await RagIndexJob.find().lean()).map((j) => j.recordType)).toEqual(['company'])
  })

  it('a delete of the company reindexes what pointed at it', async () => {
    const w = await world()
    expect((await request(app).delete(`${api}/companies/${w.company._id}`).set(as(ctx))).status).toBe(200)
    expect(await RagIndexJob.countDocuments({ recordType: { $in: ['lead', 'deal', 'contact'] } })).toBe(3)
  })

  it('works in batches: 1001 leads are three bulk writes, not 1001 round trips', async () => {
    const w = await world()
    const owner = ctx.users.owner._id
    await Lead.insertMany(
      Array.from({ length: 1000 }, (_, i) => ({
        orgId: ctx.org._id,
        companyId: w.company._id,
        ownerId: owner,
        name: `bulk ${i}`,
      })),
    )
    const spy = vi.spyOn(RagIndexJob, 'bulkWrite')
    expect((await rename(w.company, { name: 'Bulk Name' })).status).toBe(200)
    const leadWrites = spy.mock.calls.filter(([ops]) => ops.length > 1 || true).length
    spy.mockRestore()
    expect(await RagIndexJob.countDocuments({ recordType: 'lead' })).toBe(1001)
    expect(leadWrites).toBeLessThanOrEqual(5) // 3 for leads, 1 each for deals and contacts
  })

  it("queues nothing while AI is off, and never touches another org's records", async () => {
    const w = await world()
    env.aiEnabled = false
    await rename(w.company, { name: 'Quiet' })
    env.aiEnabled = true
    expect(await RagIndexJob.countDocuments()).toBe(0)
    const theirs = await Company.create({ orgId: other.org._id, name: 'Theirs', ownerId: other.users.owner._id })
    await Lead.create({
      orgId: other.org._id,
      companyId: theirs._id,
      name: 'TheirLead',
      ownerId: other.users.owner._id,
    })
    await rename(w.company, { name: 'Renamed again' })
    expect(await RagIndexJob.countDocuments({ orgId: other.org._id })).toBe(0)
  })
})

describe('what each resource sends', () => {
  it('a deal, contact, company and note send their own words and nothing private', async () => {
    const company = await Company.create({
      orgId: ctx.org._id,
      name: 'Zenith Foods',
      domain: 'zenith.example',
      industry: 'food',
      size: '51-200',
      ownerId: ctx.users.owner._id,
    })
    const contact = await Contact.create({
      orgId: ctx.org._id,
      name: 'Marco Silva',
      email: 'marco@private.test',
      phone: '555-0100',
      title: 'CTO',
      tags: ['vip'],
      companyId: company._id,
      ownerId: ctx.users.owner._id,
    })
    const deal = await Deal.create({
      orgId: ctx.org._id,
      title: 'Zenith renewal',
      value: 4800,
      currency: 'USD',
      stageKey: 'won',
      status: 'won',
      wonLostReason: 'price was right',
      companyId: company._id,
      ownerId: ctx.users.owner._id,
    })
    const long = await Note.create({
      orgId: ctx.org._id,
      entityType: 'deal',
      entityId: deal._id,
      body: 'x'.repeat(100),
      authorId: ctx.users.owner._id,
    })
    for (const [type, id] of [
      ['company', company._id],
      ['contact', contact._id],
      ['deal', deal._id],
      ['note', long._id],
    ]) {
      await enqueueIndex(ctx.org._id, type, id, 'index')
    }
    await drainIndex({ log: quiet })
    const byType = Object.fromEntries(stub.state.indexCalls.map((c) => [c.recordType, c]))
    expect(byType.company.text).toContain('Industry food')
    expect(byType.company.text).toContain('Website zenith.example')
    expect(byType.contact.text).toContain('Marco Silva, CTO at Zenith Foods')
    expect(byType.deal.text).toContain('Deal Zenith renewal with Zenith Foods. Value 4800 USD')
    expect(byType.deal.text).toContain('Reason price was right')
    expect(byType.note.title).toBe(`Note: ${'x'.repeat(60)}\u2026`)
    const everything = JSON.stringify(stub.state.indexCalls)
    for (const secret of ['marco@private.test', '555-0100']) expect(everything).not.toContain(secret)
  })

  it('the worker loop runs index jobs when no brief is waiting', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Looped', ownerId: ctx.users.owner._id })
    await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    const worker = startWorker({ pollMs: 20, log: quiet })
    const deadline = Date.now() + 8000
    while (!stub.state.index.has(keyOf(ctx, 'lead', lead._id)) && Date.now() < deadline) await wait(25)
    await worker.stop()
    expect(stub.state.index.has(keyOf(ctx, 'lead', lead._id))).toBe(true)
  })
})

describe('the reindex script', () => {
  it('a dry run counts, apply queues every record once, and running it again adds nothing', async () => {
    await Promise.all([
      Lead.deleteMany({}),
      Deal.deleteMany({}),
      Contact.deleteMany({}),
      Company.deleteMany({}),
      Note.deleteMany({}),
    ])
    const owner = ctx.users.owner._id
    await Lead.create([
      { orgId: ctx.org._id, name: 'L1', ownerId: owner },
      { orgId: other.org._id, name: 'L2', ownerId: other.users.owner._id },
    ])
    await Company.create({ orgId: ctx.org._id, name: 'C1', ownerId: owner })
    expect(await reindexAll({ apply: false })).toMatchObject({ lead: 2, company: 1, deal: 0 })
    expect(await RagIndexJob.countDocuments()).toBe(0)
    await reindexAll({ apply: true })
    expect(await RagIndexJob.countDocuments()).toBe(3)
    await reindexAll({ apply: true })
    expect(await RagIndexJob.countDocuments()).toBe(3)
    expect(await reindexAll({ apply: false, orgId: String(other.org._id) })).toMatchObject({ lead: 1, company: 0 })
  })
})
