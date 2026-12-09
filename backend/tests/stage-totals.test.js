// The per-stage counters (DealStageTotal) must equal what grouping the deals gives, after any sequence of writes. The
// board and the dashboard read the counters; this is the proof they cannot drift through the API.
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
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
          value: { $sum: '$value' },
        },
      },
    ])
  )
    .map((g) => `${g._id.stageKey}|${g._id.currency}|${g.count}|${g.value}`)
    .sort()

/** The counters, minus rows that went back to zero (a counter row is kept once made). */
const counters = async (orgId) =>
  (await DealStageTotal.find({ orgId }).lean())
    .filter((r) => r.count !== 0 || r.value !== 0)
    .map((r) => `${r.stageKey}|${r.currency}|${r.count}|${r.value}`)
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
    expect(before).toEqual(['new|USD|1|10'])
  })

  it("are per org: another org's deals never touch them", async () => {
    const a = await orgWithStages()
    const b = await orgWithStages()
    await request(app)
      .post('/api/v1/deals')
      .set(bearer(b.tokens.owner))
      .send({ title: 'B', value: 7, currency: 'USD', stageKey: 'demo' })
    expect(await counters(a.org._id)).toEqual([])
    expect(await counters(b.org._id)).toEqual(['demo|USD|1|7'])
  })
})
