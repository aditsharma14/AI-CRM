// The per-stage counters (DealStageTotal) must equal what grouping the deals gives, after any sequence of writes. The
// board and the dashboard read the counters; this is the proof they cannot drift through the API.
import mongoose from 'mongoose'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

import { reconcileStageTotals } from '../scripts/reconcile-stage-totals.js'
import app from '../src/app.js'
import { logger } from '../src/config/logger.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import Organization from '../src/models/Organization.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'demo', label: 'Demo', order: 1 },
  { key: 'won', label: 'Won', order: 2, closes: 'won' },
  { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
]
const CURRENCIES = ['USD', 'INR', 'EUR']

/** A small seeded generator, so a failing sequence can be replayed. */
function prng(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const truth = async (orgId) =>
  (
    await Deal.aggregate([
      { $match: { orgId } },
      {
        $group: {
          _id: { stageKey: '$stageKey', currency: '$currency' },
          count: { $sum: 1 },
          valueMinor: { $sum: '$valueMinor' },
        },
      },
    ])
  )
    .map((g) => `${g._id.stageKey}|${g._id.currency}|${g.count}|${g.valueMinor}`)
    .sort()

/** The counters, minus rows that went back to zero (a counter row is kept once made). */
const counters = async (orgId) =>
  (await DealStageTotal.find({ orgId }).lean())
    .filter((r) => r.count !== 0 || r.valueMinor !== 0)
    .map((r) => `${r.stageKey}|${r.currency}|${r.count}|${r.valueMinor}`)
    .sort()

async function orgWithStages() {
  const ctx = await seedOrg('Totals')
  await Organization.updateOne({ _id: ctx.org._id }, { pipelineStages: STAGES })
  return ctx
}

describe('stage counters', () => {
  it.each([1, 2, 3])('equal the grouped deals after a random run of writes (seed %i)', async (seed) => {
    const ctx = await orgWithStages()
    const owner = bearer(ctx.tokens.owner)
    const rnd = prng(seed)
    const pick = (list) => list[Math.floor(rnd() * list.length)]
    const ids = []
    const api = (method, path, body) => request(app)[method](`/api/v1${path}`).set(owner).send(body)

    for (let step = 0; step < 60; step++) {
      const op = ids.length ? pick(['create', 'create', 'update', 'move', 'move', 'delete', 'convert']) : 'create'
      if (op === 'create') {
        const res = await api('post', '/deals', {
          title: `Deal ${step}`,
          value: Math.floor(rnd() * 1000),
          currency: pick(CURRENCIES),
          stageKey: pick(STAGES).key,
        })
        expect(res.status).toBe(201)
        ids.push(res.body.data._id)
      } else if (op === 'update') {
        const patch = pick([{ value: Math.floor(rnd() * 1000) }, { currency: pick(CURRENCIES) }, { title: 'Renamed' }])
        expect((await api('patch', `/deals/${pick(ids)}`, patch)).status).toBe(200)
      } else if (op === 'move') {
        expect((await api('patch', `/deals/${pick(ids)}/move-stage`, { stageKey: pick(STAGES).key })).status).toBe(200)
      } else if (op === 'delete') {
        const id = pick(ids)
        expect((await api('delete', `/deals/${id}`)).status).toBe(200)
        ids.splice(ids.indexOf(id), 1)
      } else {
        const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
        const res = await api('post', `/leads/${lead._id}/convert`, {})
        expect(res.status).toBe(201)
        ids.push(res.body.data._id)
      }
    }

    expect(await counters(ctx.org._id)).toEqual(await truth(ctx.org._id))
  })

  it('stay put when a write is refused (a move to an unknown stage, an update that fails validation)', async () => {
    const ctx = await orgWithStages()
    const owner = bearer(ctx.tokens.owner)
    const created = await request(app)
      .post('/api/v1/deals')
      .set(owner)
      .send({ title: 'A', value: 10, currency: 'USD', stageKey: 'new' })
    const id = created.body.data._id
    const before = await counters(ctx.org._id)
    expect(
      (await request(app).patch(`/api/v1/deals/${id}/move-stage`).set(owner).send({ stageKey: 'nope' })).status,
    ).toBe(400)
    expect((await request(app).patch(`/api/v1/deals/${id}`).set(owner).send({ value: -5 })).status).toBe(400)
    expect(await counters(ctx.org._id)).toEqual(before)
    expect(before).toEqual(['new|USD|1|1000'])
  })

  it("are per org: another org's deals never touch them", async () => {
    const a = await orgWithStages()
    const b = await orgWithStages()
    await request(app)
      .post('/api/v1/deals')
      .set(bearer(b.tokens.owner))
      .send({ title: 'B', value: 7, currency: 'USD', stageKey: 'demo' })
    expect(await counters(a.org._id)).toEqual([])
    expect(await counters(b.org._id)).toEqual(['demo|USD|1|700'])
  })
})

describe('an existing database after deploy, before reconcile', () => {
  const asOwner = (ctx) => bearer(ctx.tokens.owner)
  const aggregated = async (ctx) => {
    const board = await request(app).get('/api/v1/deals/board').set(asOwner(ctx))
    const dash = await request(app).get('/api/v1/dashboard/overview').set(asOwner(ctx))
    const fold = (rows) =>
      rows.map((r) => `${r.stageKey}|${r.totals.map((t) => `${t.currency}:${t.value}`).join(',')}|${r.count}`).sort()
    return {
      board: fold(
        board.body.data.stages
          .filter((s) => s.count)
          .map((s) => ({ stageKey: s.key, count: s.count, totals: s.totals })),
      ),
      dash: fold(dash.body.data.dealsByStage),
    }
  }

  async function legacyOrg() {
    const ctx = await orgWithStages()
    // Deals as an older version stored them: no counter rows, and the org is not marked ready.
    await Deal.collection.insertMany(
      ['new', 'new', 'demo'].map((stageKey, i) => ({
        orgId: ctx.org._id,
        ownerId: ctx.users.owner._id,
        title: `Old ${i}`,
        value: 10 * (i + 1),
        valueMinor: 1000 * (i + 1), // a raw insert skips the model's hooks
        currency: 'USD',
        stageKey,
        status: 'open',
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    )
    return ctx
  }

  it('a write before reconcile does not make the board show the few rows it made', async () => {
    const ctx = await legacyOrg()
    const [first] = await Deal.find({ orgId: ctx.org._id, stageKey: 'new' })
    await request(app).patch(`/api/v1/deals/${first._id}/move-stage`).set(asOwner(ctx)).send({ stageKey: 'demo' })
    const { board, dash } = await aggregated(ctx)
    expect(board).toEqual(
      ['demo|USD:40|2'.replace('40', String(first.value + 30)), 'new|USD:' + (30 - first.value) + '|1'].sort(),
    )
    expect(dash).toEqual(board)
  })

  it('after reconcile the counters are what is read, not the deals', async () => {
    const ctx = await legacyOrg()
    await reconcileStageTotals({ apply: true })
    await Organization.updateOne({ _id: ctx.org._id }, { $set: { dealMoneyReady: true } }) // as migrate-deal-money does
    expect((await Organization.findById(ctx.org._id).select('+stageTotalsReady')).stageTotalsReady).toBe(true)
    const sent = []
    const client = mongoose.connection.getClient()
    const onStarted = (e) => sent.push(e.command)
    client.on('commandStarted', onStarted)
    try {
      await request(app).get('/api/v1/deals/board').set(asOwner(ctx))
    } finally {
      client.off('commandStarted', onStarted)
    }
    expect(sent.some((c) => c.find === 'dealstagetotals')).toBe(true)
    expect(sent.some((c) => c.aggregate === 'deals')).toBe(false)
  })

  it('a negative counter is drift: it is logged with its org, stage and currency', async () => {
    const ctx = await legacyOrg()
    await reconcileStageTotals({ apply: true })
    await Organization.updateOne({ _id: ctx.org._id }, { $set: { dealMoneyReady: true } })
    await DealStageTotal.updateOne(
      { orgId: ctx.org._id, stageKey: 'new', currency: 'USD' },
      { $set: { count: -1, valueMinor: -500 } },
    )
    const warn = vi.spyOn(logger, 'warn')
    await request(app).get('/api/v1/deals/board').set(asOwner(ctx))
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: String(ctx.org._id), stageKey: 'new', currency: 'USD' }),
      expect.any(String),
    )
    warn.mockRestore()
  })

  it('a new org (register) starts ready', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register-org')
      .send({ orgName: 'Fresh', name: 'Fay', email: 'fay.ready@test.dev', password: 'password123' })
    expect(res.status).toBe(200)
    const org = await Organization.findOne({ name: 'Fresh' }).select('+stageTotalsReady')
    expect(org.stageTotalsReady).toBe(true)
  })
})
