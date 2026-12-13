// The outbox: every CRM write commits an OutboxEvent in the same transaction as the write and its audit entry. The
// table below lists every write route; a test reads the route files and fails for a write route that is not in it, so a
// new route cannot skip the outbox unnoticed.
import { readFileSync } from 'node:fs'

import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import OutboxEvent from '../src/models/OutboxEvent.js'
import { eventType } from '../src/services/outboxService.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
let ctx
const as = (role = 'owner') => bearer(ctx.tokens[role])
const send = (method, path, body, role) => request(app)[method](`${api}${path}`).set(as(role)).send(body)
const events = (filter = {}) =>
  OutboxEvent.find({ orgId: ctx.org._id, ...filter })
    .sort({ createdAt: 1, version: 1 })
    .lean()

beforeAll(async () => {
  ctx = await seedOrg('Outbox')
  await OutboxEvent.syncIndexes()
})
beforeEach(() => OutboxEvent.deleteMany({}))

const mk = {
  lead: () => Lead.create({ orgId: ctx.org._id, name: 'Ann', ownerId: ctx.users.owner._id }),
  contact: () => Contact.create({ orgId: ctx.org._id, name: 'Ben', ownerId: ctx.users.owner._id }),
  company: () => Company.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id }),
  deal: async () => {
    const org = await Organization.findById(ctx.org._id).lean()
    return Deal.create({
      orgId: ctx.org._id,
      title: 'Big',
      value: 10,
      currency: 'USD',
      stageKey: org.pipelineStages[0].key,
      ownerId: ctx.users.owner._id,
    })
  },
}

/** Every CRM write route, what it does, and the event types it must leave behind. */
const WRITES = {
  'POST /leads': { run: () => send('post', '/leads', { name: 'New lead' }), types: ['lead.created'] },
  'PATCH /leads/:id': {
    run: async () => send('patch', `/leads/${(await mk.lead())._id}`, { name: 'Renamed' }),
    types: ['lead.updated'],
  },
  'DELETE /leads/:id': { run: async () => send('delete', `/leads/${(await mk.lead())._id}`), types: ['lead.deleted'] },
  'POST /leads/:id/convert': {
    run: async () => send('post', `/leads/${(await mk.lead())._id}/convert`, {}),
    types: ['lead.converted', 'deal.created'],
  },
  'POST /deals': { run: () => send('post', '/deals', { title: 'D', value: 5 }), types: ['deal.created'] },
  'PATCH /deals/:id': {
    run: async () => send('patch', `/deals/${(await mk.deal())._id}`, { title: 'D2' }),
    types: ['deal.updated'],
  },
  'DELETE /deals/:id': { run: async () => send('delete', `/deals/${(await mk.deal())._id}`), types: ['deal.deleted'] },
  'PATCH /deals/:id/move-stage': {
    run: async () => {
      const org = await Organization.findById(ctx.org._id).lean()
      return send('patch', `/deals/${(await mk.deal())._id}/move-stage`, { stageKey: org.pipelineStages[1].key })
    },
    types: ['deal.stage_changed'],
  },
  'POST /activities': {
    run: () => send('post', '/activities', { type: 'task', title: 'Call' }),
    types: ['activity.created'],
  },
  'PATCH /activities/:id': {
    run: async () => {
      const a = (await send('post', '/activities', { type: 'task', title: 'Call' })).body.data
      await OutboxEvent.deleteMany({})
      return send('patch', `/activities/${a._id}`, { title: 'Call 2' })
    },
    types: ['activity.updated'],
  },
  'PATCH /activities/:id/toggle-status': {
    run: async () => {
      const a = (await send('post', '/activities', { type: 'task', title: 'Call' })).body.data
      await OutboxEvent.deleteMany({})
      return send('patch', `/activities/${a._id}/toggle-status`)
    },
    types: ['activity.toggled'],
  },
  'DELETE /activities/:id': {
    run: async () => {
      const a = (await send('post', '/activities', { type: 'task', title: 'Call' })).body.data
      await OutboxEvent.deleteMany({})
      return send('delete', `/activities/${a._id}`)
    },
    types: ['activity.deleted'],
  },
  'POST /contacts': { run: () => send('post', '/contacts', { name: 'C' }), types: ['contact.created'] },
  'PATCH /contacts/:id': {
    run: async () => send('patch', `/contacts/${(await mk.contact())._id}`, { name: 'C2' }),
    types: ['contact.updated'],
  },
  'DELETE /contacts/:id': {
    run: async () => send('delete', `/contacts/${(await mk.contact())._id}`),
    types: ['contact.deleted'],
  },
  'POST /companies': { run: () => send('post', '/companies', { name: 'Co' }), types: ['company.created'] },
  'PATCH /companies/:id': {
    run: async () => send('patch', `/companies/${(await mk.company())._id}`, { name: 'Co2' }),
    types: ['company.updated'],
  },
  'DELETE /companies/:id': {
    run: async () => send('delete', `/companies/${(await mk.company())._id}`),
    types: ['company.deleted'],
  },
  'POST /notes': {
    run: async () =>
      send('post', '/notes', { entityType: 'lead', entityId: String((await mk.lead())._id), body: 'hi' }),
    types: ['note.created'],
  },
  'PATCH /notes/:id': {
    run: async () => {
      const n = (
        await send('post', '/notes', { entityType: 'lead', entityId: String((await mk.lead())._id), body: 'hi' })
      ).body.data
      await OutboxEvent.deleteMany({})
      return send('patch', `/notes/${n._id}`, { body: 'ho' })
    },
    types: ['note.updated'],
  },
  'DELETE /notes/:id': {
    run: async () => {
      const n = (
        await send('post', '/notes', { entityType: 'lead', entityId: String((await mk.lead())._id), body: 'hi' })
      ).body.data
      await OutboxEvent.deleteMany({})
      return send('delete', `/notes/${n._id}`)
    },
    types: ['note.deleted'],
  },
  'PATCH /org/pipeline-stages': {
    run: async () => {
      const org = await Organization.findById(ctx.org._id).lean()
      const stages = org.pipelineStages.map((s, i) => ({ ...s, label: i === 0 ? 'Renamed first' : s.label }))
      return send(
        'patch',
        '/org/pipeline-stages',
        stages.map(({ _id, ...s }) => s),
      )
    },
    types: ['pipeline.updated'],
  },
}

describe('every CRM write leaves an outbox event', () => {
  for (const [name, { run, types }] of Object.entries(WRITES)) {
    it(`${name} -> ${types.join(' + ')}`, async () => {
      const res = await run()
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
      const got = (await events()).map((e) => e.type)
      for (const t of types) expect(got, name).toContain(t)
    })
  }
})

describe('no write route is missing from the table', () => {
  const read = (f) => readFileSync(new URL(`../src/routes/${f}`, import.meta.url), 'utf8')
  const routes = (file, prefix) =>
    [...read(file).matchAll(/router\.(post|patch|put|delete)\(\s*['"]([^'"]+)['"]/g)].map(
      (m) => `${m[1].toUpperCase()} ${prefix}${m[2] === '/' ? '' : m[2]}`,
    )
  const found = [
    ...routes('leads.routes.js', '/leads'),
    ...routes('deals.routes.js', '/deals'),
    ...routes('activities.routes.js', '/activities'),
    ...['/contacts', '/companies', '/notes'].flatMap((p) => routes('crud.routes.js', p)),
  ]
  it('finds the write routes it is meant to check', () => {
    expect(found.length).toBeGreaterThanOrEqual(21)
  })
  it('every write route in the CRM route files has a case above', () => {
    expect(found.filter((r) => !(r in WRITES))).toEqual([])
  })
})

describe('the event', () => {
  it('has an id, org, type, aggregate, a version that grows per aggregate, a payload and no __v or secrets', async () => {
    const created = (await send('post', '/leads', { name: 'Versioned', email: 'v@example.com' })).body.data
    await send('patch', `/leads/${created._id}`, { name: 'Versioned 2' })
    await send('delete', `/leads/${created._id}`)
    const list = await events({ aggregateId: created._id })
    expect(list.map((e) => [e.type, e.version])).toEqual([
      ['lead.created', 1],
      ['lead.updated', 2],
      ['lead.deleted', 3],
    ])
    const [first, second, last] = list
    expect(first).toMatchObject({ aggregateType: 'lead', orgId: ctx.org._id })
    expect(first._id).toBeDefined()
    expect(first.createdAt).toBeInstanceOf(Date)
    expect(first.payload).toMatchObject({ name: 'Versioned', email: 'v@example.com' })
    expect(second.payload.name).toBe('Versioned 2')
    expect(last.payload).toEqual({ _id: created._id })
    expect(JSON.stringify(list)).not.toMatch(/__v|password|token/i)
  })
  it('is written in the transaction of the write: a failing event write rolls the lead back', async () => {
    const spy = vi.spyOn(OutboxEvent, 'create').mockRejectedValueOnce(new Error('outbox down'))
    const before = await Lead.countDocuments({ name: 'Rolled back' })
    const res = await send('post', '/leads', { name: 'Rolled back' })
    spy.mockRestore()
    expect(res.status).toBe(500)
    expect(await Lead.countDocuments({ name: 'Rolled back' })).toBe(before)
    expect(await OutboxEvent.countDocuments({})).toBe(0)
  })
  it('a rejected write (validation) leaves no event', async () => {
    await send('post', '/leads', {})
    expect(await OutboxEvent.countDocuments({})).toBe(0)
  })
  it("one org never sees another's events", async () => {
    const other = await seedOrg('Outbox other')
    await request(app).post(`${api}/leads`).set(bearer(other.tokens.owner)).send({ name: 'Theirs' })
    expect(await OutboxEvent.countDocuments({ orgId: ctx.org._id })).toBe(0)
    expect(await OutboxEvent.countDocuments({ orgId: other.org._id })).toBe(1)
  })
})

afterAll(() => OutboxEvent.deleteMany({}))

describe('eventType', () => {
  it.each([
    ['create', 'lead.created'],
    ['update', 'lead.updated'],
    ['delete', 'lead.deleted'],
    ['convert', 'lead.converted'],
    ['toggle', 'lead.toggled'],
    ['close', 'lead.closed'],
    ['move-stage', 'lead.stage_changed'],
    ['mark as done!', 'lead.mark_as_done_'],
    ['a-b', 'lead.a_b'],
  ])('%s -> %s', (action, expected) => {
    expect(eventType('lead', action)).toBe(expected)
  })
})
