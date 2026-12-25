// Property test (fast-check): after ANY sequence of deal writes through the API (create, update, move, delete, convert),
// the per-stage counters equal what grouping the deals gives, and a shrunk failing sequence is printed. The seeded runs in
// stage-totals.test.js cover three fixed sequences; this one searches and shrinks.
import fc from 'fast-check'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../../src/app.js'
import Deal from '../../src/models/Deal.js'
import DealStageTotal from '../../src/models/DealStageTotal.js'
import Organization from '../../src/models/Organization.js'
import { bearer, makeRecord, seedOrg } from '../helpers.js'

const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'demo', label: 'Demo', order: 1 },
  { key: 'won', label: 'Won', order: 2, closes: 'won' },
  { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
]
const CURRENCIES = ['USD', 'INR', 'EUR']
const key = fc.constantFrom(...STAGES.map((s) => s.key))
const op = fc.oneof(
  fc.record({
    t: fc.constant('create'),
    value: fc.integer({ min: 0, max: 1000 }),
    currency: fc.constantFrom(...CURRENCIES),
    stageKey: key,
  }),
  fc.record({ t: fc.constant('update'), at: fc.nat(), value: fc.integer({ min: 0, max: 1000 }) }),
  fc.record({ t: fc.constant('currency'), at: fc.nat(), currency: fc.constantFrom(...CURRENCIES) }),
  fc.record({ t: fc.constant('move'), at: fc.nat(), stageKey: key }),
  fc.record({ t: fc.constant('delete'), at: fc.nat() }),
  fc.record({ t: fc.constant('convert') }),
)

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
const counters = async (orgId) =>
  (await DealStageTotal.find({ orgId }).lean())
    .filter((r) => r.count !== 0 || r.valueMinor !== 0)
    .map((r) => `${r.stageKey}|${r.currency}|${r.count}|${r.valueMinor}`)
    .sort()

describe('stage counters (property)', () => {
  it('equal the grouped deals after any sequence of writes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { maxLength: 25 }), async (ops) => {
        const ctx = await seedOrg('TotalsProp')
        await Organization.updateOne({ _id: ctx.org._id }, { pipelineStages: STAGES })
        const owner = bearer(ctx.tokens.owner)
        const api = (method, path, body) => request(app)[method](`/api/v1${path}`).set(owner).send(body)
        const ids = []
        for (const o of ops) {
          if (o.t === 'create') {
            const res = await api('post', '/deals', {
              title: 'D',
              value: o.value,
              currency: o.currency,
              stageKey: o.stageKey,
            })
            expect(res.status).toBe(201)
            ids.push(res.body.data._id)
          } else if (o.t === 'convert') {
            const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
            const res = await api('post', `/leads/${lead._id}/convert`, {})
            expect(res.status).toBe(201)
            ids.push(res.body.data._id)
          } else if (ids.length) {
            const id = ids[o.at % ids.length]
            if (o.t === 'update') expect((await api('patch', `/deals/${id}`, { value: o.value })).status).toBe(200)
            else if (o.t === 'currency')
              expect((await api('patch', `/deals/${id}`, { currency: o.currency })).status).toBe(200)
            else if (o.t === 'move')
              expect((await api('patch', `/deals/${id}/move-stage`, { stageKey: o.stageKey })).status).toBe(200)
            else {
              expect((await api('delete', `/deals/${id}`)).status).toBe(200)
              ids.splice(ids.indexOf(id), 1)
            }
          }
        }
        expect(await counters(ctx.org._id)).toEqual(await truth(ctx.org._id))
      }),
      { numRuns: 20 },
    )
  }, 240_000)
})
