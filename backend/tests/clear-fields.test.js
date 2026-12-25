// What the user sees after saving is what they typed, blanks included (plan 80 D16, D19). In an UPDATE, '' and null both
// mean "clear" for an optional field and the value is gone from the database; in a CREATE '' still means "not given" (imports
// and forms rely on it). A required field, or an owner, can never be cleared: 400. An event cannot end before it starts.
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import LeadScoreJob from '../src/models/LeadScoreJob.js'
import { ActivityLog } from '../src/models/Logs.js'
import OutboxEvent from '../src/models/OutboxEvent.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
let ctx
let company
let contact
beforeAll(async () => {
  ctx = await seedOrg('Clear fields')
  company = await Company.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id })
  contact = await Contact.create({ orgId: ctx.org._id, name: 'Cy', ownerId: ctx.users.owner._id })
})
const as = (role = 'owner') => bearer(ctx.tokens[role])
const patch = (path, id, body, role) => request(app).patch(`${api}/${path}/${id}`).set(as(role)).send(body)

// path, model, required create body, the optional fields with a value that sets each, the required fields.
const RESOURCES = () => [
  {
    path: 'leads',
    Model: Lead,
    base: { name: 'L' },
    optional: { email: 'a@b.co', phone: '+441234567', source: 'web', companyId: String(company._id) },
    required: ['name'],
  },
  {
    path: 'contacts',
    Model: Contact,
    base: { name: 'C' },
    optional: { email: 'c@d.co', phone: '+441234567', title: 'CTO', companyId: String(company._id), tags: ['vip'] },
    required: ['name'],
  },
  {
    path: 'companies',
    Model: Company,
    base: { name: 'Co' },
    optional: { domain: 'acme.com', industry: 'SaaS', size: '1-10' },
    required: ['name'],
  },
  {
    path: 'deals',
    Model: Deal,
    base: { title: 'D', value: 10 },
    optional: { probability: 40, companyId: String(company._id), contactIds: [String(contact._id)] },
    required: ['title', 'value'],
  },
  {
    path: 'activities',
    Model: Activity,
    base: { type: 'event', title: 'T' },
    optional: {
      description: 'about it',
      dueDate: '2027-01-02T00:00:00.000Z',
      priority: 'high',
      startAt: '2027-01-02T09:00:00.000Z',
      endAt: '2027-01-02T10:00:00.000Z',
    },
    required: ['title', 'type'],
  },
]

// Names only, so the table can be built before the org exists; the values come from RESOURCES() when each test runs.
const OPTIONAL = {
  leads: ['email', 'phone', 'source', 'companyId'],
  contacts: ['email', 'phone', 'title', 'companyId', 'tags'],
  companies: ['domain', 'industry', 'size'],
  deals: ['probability', 'companyId', 'contactIds'],
  activities: ['description', 'dueDate', 'priority', 'startAt', 'endAt'],
}
const REQUIRED = {
  leads: ['name'],
  contacts: ['name'],
  companies: ['name'],
  deals: ['title', 'value'],
  activities: ['title', 'type'],
}
// What a field that has a default holds when cleared or not given (ADR 0043): its default, never nothing.
const DEFAULTS = { probability: 50 }
const cases = Object.entries(OPTIONAL).flatMap(([path, fields]) => fields.map((field) => [path, field]))
const spec = (path) => RESOURCES().find((r) => r.path === path)
const gone = (doc, field) => doc[field] === undefined || (Array.isArray(doc[field]) && doc[field].length === 0)

describe('every read agrees on a cleared field (ADR 0043)', () => {
  it.each(cases)('%s.%s: PATCH, GET, the list and the database say the same', async (path, field) => {
    const r = spec(path)
    const made = await request(app)
      .post(`${api}/${path}`)
      .set(as())
      .send({ ...r.base, [field]: r.optional[field] })
    const id = made.body.data._id
    const patched = await patch(path, id, { [field]: '' })
    const got = await request(app).get(`${api}/${path}/${id}`).set(as())
    const listed = await request(app).get(`${api}/${path}?limit=100`).set(as())
    const row = listed.body.data.find((x) => x._id === id)
    const stored = await r.Model.findById(id).lean()
    const norm = (v) => (v === undefined || (Array.isArray(v) && v.length === 0) ? 'none' : JSON.stringify(v))
    const seen = [patched.body.data[field], got.body.data[field], row[field], stored[field]].map(norm)
    expect(new Set(seen).size, `${path}.${field}: ${seen.join(' | ')}`).toBe(1)
  })
})

describe('clearing an optional field in an update', () => {
  it.each(cases)('%s.%s: "" and null both remove it from the database', async (path, field) => {
    const r = spec(path)
    for (const blank of ['', null]) {
      const made = await request(app)
        .post(`${api}/${path}`)
        .set(as())
        .send({ ...r.base, [field]: r.optional[field] })
      expect(made.status, JSON.stringify(made.body)).toBe(201)
      const id = made.body.data._id
      expect(gone(await r.Model.findById(id).lean(), field), 'set at create').toBe(false)
      const res = await patch(path, id, { [field]: blank })
      expect(res.status, `${JSON.stringify(blank)}: ${JSON.stringify(res.body)}`).toBe(200)
      const stored = await r.Model.findById(id).lean()
      if (field in DEFAULTS) expect(stored[field], `${path}.${field} goes back to its default`).toBe(DEFAULTS[field])
      else expect(gone(stored, field), `${path}.${field} after ${JSON.stringify(blank)}`).toBe(true)
    }
  })

  it.each(cases)('%s.%s: "" in a create still means "not given"', async (path, field) => {
    const r = spec(path)
    const res = await request(app)
      .post(`${api}/${path}`)
      .set(as())
      .send({ ...r.base, [field]: '' })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const stored = await r.Model.findById(res.body.data._id).lean()
    // Not given means the model's own default where it has one (a deal's probability is 50), otherwise nothing.
    if (field in DEFAULTS) expect(stored[field]).toBe(DEFAULTS[field])
    else expect(gone(stored, field)).toBe(true)
  })

  it.each(Object.entries(REQUIRED).flatMap(([path, fields]) => fields.map((f) => [path, f])))(
    '%s.%s is required: "" and null are refused and nothing changes',
    async (path, field) => {
      const r = spec(path)
      const made = await request(app).post(`${api}/${path}`).set(as()).send(r.base)
      const id = made.body.data._id
      for (const blank of ['', null])
        expect((await patch(path, id, { [field]: blank })).status, JSON.stringify(blank)).toBe(400)
      expect(await r.Model.findById(id).lean()).toMatchObject(JSON.parse(JSON.stringify(r.base)))
    },
  )

  it.each([['leads'], ['deals'], ['contacts'], ['companies']])(
    '%s: the owner can never be cleared (null is 400)',
    async (path) => {
      const r = spec(path)
      const made = await request(app).post(`${api}/${path}`).set(as()).send(r.base)
      expect((await patch(path, made.body.data._id, { ownerId: null })).status).toBe(400)
    },
  )

  it('a member who sends ownerId is still not reassigned; a manager can, but only to someone in the org', async () => {
    const lead = await request(app).post(`${api}/leads`).set(as('member')).send({ name: 'Mine' })
    const id = lead.body.data._id
    await patch('leads', id, { ownerId: String(ctx.users.manager._id), name: 'Mine 2' }, 'member')
    expect(String((await Lead.findById(id).lean()).ownerId)).toBe(String(ctx.users.member._id))
    expect((await patch('leads', id, { ownerId: String(ctx.users.admin._id) }, 'manager')).status).toBe(200)
    expect(String((await Lead.findById(id).lean()).ownerId)).toBe(String(ctx.users.admin._id))
    const stranger = (await seedOrg('Other')).users.owner._id
    expect((await patch('leads', id, { ownerId: String(stranger) }, 'manager')).status).toBe(400)
  })
})

describe('an event cannot end before it starts (D19)', () => {
  const event = (extra) =>
    request(app)
      .post(`${api}/activities`)
      .set(as())
      .send({ type: 'event', title: 'E', ...extra })
  it('a create with endAt before startAt is 400 and saves nothing', async () => {
    const before = await Activity.countDocuments({})
    const res = await event({ startAt: '2027-01-02T10:00:00.000Z', endAt: '2027-01-02T09:00:00.000Z' })
    expect(res.status).toBe(400)
    expect(await Activity.countDocuments({})).toBe(before)
  })
  it('endAt equal to startAt is allowed', async () => {
    expect((await event({ startAt: '2027-01-02T10:00:00.000Z', endAt: '2027-01-02T10:00:00.000Z' })).status).toBe(201)
  })
  it('a PATCH that sends only endAt is checked against the stored startAt, and only startAt against the stored endAt', async () => {
    const made = await event({ startAt: '2027-01-02T09:00:00.000Z', endAt: '2027-01-02T10:00:00.000Z' })
    const id = made.body.data._id
    expect((await patch('activities', id, { endAt: '2027-01-02T08:00:00.000Z' })).status).toBe(400)
    expect((await patch('activities', id, { startAt: '2027-01-02T11:00:00.000Z' })).status).toBe(400)
    expect((await patch('activities', id, { endAt: '2027-01-02T12:00:00.000Z' })).status).toBe(200)
    expect((await patch('activities', id, { startAt: '2027-01-02T11:00:00.000Z' })).status).toBe(200)
  })
  it('clearing the start of an event that has an end is allowed', async () => {
    const made = await event({ startAt: '2027-01-02T09:00:00.000Z', endAt: '2027-01-02T10:00:00.000Z' })
    expect((await patch('activities', made.body.data._id, { startAt: null })).status).toBe(200)
  })
})

describe('a cleared field is a write like any other (D16)', () => {
  it('leaves its audit entry and its outbox event, and queues the search-index and score jobs', async () => {
    const saved = env.aiEnabled
    env.aiEnabled = true
    try {
      const made = await request(app).post(`${api}/leads`).set(as()).send({ name: 'Effects', phone: '+441234567' })
      const id = made.body.data._id
      await Promise.all([LeadScoreJob.deleteMany({}), RagIndexJob.deleteMany({})])
      const logs = await ActivityLog.countDocuments({ entityId: id })
      const events = await OutboxEvent.countDocuments({ aggregateId: id })

      expect((await patch('leads', id, { phone: '' })).status).toBe(200)

      expect(await Lead.findById(id).lean()).not.toHaveProperty('phone')
      expect(await ActivityLog.countDocuments({ entityId: id })).toBe(logs + 1)
      expect(await OutboxEvent.countDocuments({ aggregateId: id })).toBe(events + 1)
      expect(await RagIndexJob.countDocuments({ recordId: id, state: 'queued' })).toBe(1)
      expect(await LeadScoreJob.countDocuments({ leadId: id, state: 'queued' })).toBe(1)
    } finally {
      env.aiEnabled = saved
    }
  })
})
