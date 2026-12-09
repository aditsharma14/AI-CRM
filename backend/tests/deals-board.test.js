// GET /deals/board: one call for the Kanban board. Per stage in pipeline order: the count and per-currency totals over
// every deal in the stage (not just the cards sent), and the 20 newest deals. Org-scoped, owner-filterable, strict.
import mongoose from 'mongoose'
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { Company } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import { bearer, seedOrg } from './helpers.js'

const url = '/api/v1/deals/board'
const day = 86_400_000
let ctx, other, acme

const get = (query = '', token = ctx.tokens.owner) => request(app).get(`${url}${query}`).set(bearer(token))
const stage = (body, key) => body.data.stages.find((s) => s.key === key)

beforeAll(async () => {
  ctx = await seedOrg('Board')
  other = await seedOrg('Board other')
  acme = await Company.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id })
  await Organization.updateOne(
    { _id: ctx.org._id },
    {
      pipelineStages: [
        { key: 'demo', label: 'Demo', order: 1 },
        { key: 'new', label: 'New', order: 0 },
        { key: 'won', label: 'Won', order: 2, closes: 'won' },
        { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
      ],
    },
  )
  const mk = (i, extra) => ({
    orgId: ctx.org._id,
    title: `Deal ${i}`,
    value: 100,
    currency: 'USD',
    stageKey: 'new',
    status: 'open',
    ownerId: ctx.users.owner._id,
    createdAt: new Date(Date.UTC(2026, 0, 1) + i * day),
    ...extra,
  })
  await Deal.insertMany([
    // 25 in "new": more than the 20 cards sent, in two currencies
    ...Array.from({ length: 25 }, (_, i) => mk(i, i < 5 ? { currency: 'INR', value: 1000 } : {})),
    mk(100, { stageKey: 'demo', value: 50, companyId: acme._id, ownerId: ctx.users.member._id }),
    mk(101, { stageKey: 'won', status: 'won', closedAt: new Date(), value: 700 }),
    // a deal in a stage the pipeline no longer has (legacy data)
    mk(102, { stageKey: 'gone', value: 9 }),
  ])
  await Deal.insertMany([
    {
      orgId: other.org._id,
      title: 'Theirs',
      value: 99999,
      currency: 'USD',
      stageKey: 'new',
      status: 'open',
      ownerId: other.users.owner._id,
    },
  ])
})

describe('GET /deals/board', () => {
  it('lists the stages in pipeline order (not array order), closing stages included, each with its flag', async () => {
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.stages.map((s) => [s.key, s.label, s.closes ?? null])).toEqual([
      ['new', 'New', null],
      ['demo', 'Demo', null],
      ['won', 'Won', 'won'],
      ['lost', 'Lost', 'lost'],
    ])
  })

  it('counts and totals cover every deal in the stage, per currency, while only the 20 newest are sent', async () => {
    const col = stage((await get()).body, 'new')
    expect(col.count).toBe(25)
    expect(col.deals).toHaveLength(20)
    expect(col.deals.map((d) => d.title)).toEqual(Array.from({ length: 20 }, (_, i) => `Deal ${24 - i}`)) // newest first
    expect(col.totals).toEqual([
      { currency: 'INR', value: 5000 },
      { currency: 'USD', value: 2000 },
    ])
  })

  it('an empty stage has a zero count, no totals and no cards', async () => {
    expect(stage((await get()).body, 'lost')).toMatchObject({ count: 0, totals: [], deals: [] })
  })

  it('cards carry the company name, as the list does', async () => {
    const demo = stage((await get()).body, 'demo')
    expect(demo.deals[0].companyId).toEqual({ _id: String(acme._id), name: 'Acme' })
  })

  it("never includes another org's deals, in the counts, the totals or the cards", async () => {
    const col = stage((await get()).body, 'new')
    expect(col.totals.reduce((sum, t) => sum + t.value, 0)).toBe(7000)
    const theirs = await get('', other.tokens.owner)
    expect(stage(theirs.body, 'new')?.count).toBe(1)
    expect(JSON.stringify(theirs.body)).not.toContain('Deal 0')
  })

  it('?ownerId= narrows counts, totals and cards to that owner', async () => {
    const res = await get(`?ownerId=${ctx.users.member._id}`)
    expect(stage(res.body, 'demo')).toMatchObject({ count: 1, totals: [{ currency: 'USD', value: 50 }] })
    expect(stage(res.body, 'new')).toMatchObject({ count: 0, deals: [] })
    expect(res.body.data.orphans.count).toBe(0)
  })

  it('a deal in a stage the pipeline no longer has is reported under orphans, with its own totals', async () => {
    const { orphans } = (await get()).body.data
    expect(orphans).toMatchObject({ count: 1, totals: [{ currency: 'USD', value: 9 }] })
    expect(orphans.deals.map((d) => d.title)).toEqual(['Deal 102'])
  })

  it('is read-only access for any role, and 401 without a token', async () => {
    expect((await get('', ctx.tokens.member)).status).toBe(200)
    expect((await request(app).get(url)).status).toBe(401)
  })

  it('is strict: an unknown parameter or a malformed ownerId is 400, an empty ownerId is ignored', async () => {
    expect((await get('?stage=new')).status).toBe(400)
    expect((await get('?ownerId=nope')).status).toBe(400)
    expect((await get('?ownerId=')).status).toBe(200)
  })

  it('is not shadowed by /deals/:id', async () => {
    expect(
      (await request(app).get(`/api/v1/deals/${new mongoose.Types.ObjectId()}`).set(bearer(ctx.tokens.owner))).status,
    ).toBe(404)
  })
})
