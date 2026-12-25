// A deal value must be a number that can be summed safely: 0 to 1e10, at most 2 decimals. One absurd value used to make
// every stage total 0 (the small deals were lost to floating point), so all four routes that take a value refuse it.
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const MAX = 10_000_000_000
const BAD = [
  ['one above the maximum', MAX + 1],
  ['1e300', 1e300],
  ['three decimals', 1.234],
  ['negative', -1],
]

async function setup() {
  const ctx = await seedOrg('Deal bounds')
  const auth = bearer(ctx.tokens.owner)
  const made = await request(app).post('/api/v1/deals').set(auth).send({ title: 'Small', value: 50000 })
  return { ctx, auth, id: made.body.data._id }
}

describe('deal value bounds', () => {
  for (const [label, value] of BAD) {
    it(`create, update, move-stage fields and convert refuse ${label} with a 400`, async () => {
      const { ctx, auth, id } = await setup()
      const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
      const results = [
        await request(app).post('/api/v1/deals').set(auth).send({ title: 'Big', value }),
        await request(app).patch(`/api/v1/deals/${id}`).set(auth).send({ value }),
        await request(app)
          .patch(`/api/v1/deals/${id}/move-stage`)
          .set(auth)
          .send({ stageKey: 'new', fields: { value } }),
        await request(app).post(`/api/v1/leads/${lead._id}/convert`).set(auth).send({ value }),
      ]
      expect(results.map((r) => r.status)).toEqual([400, 400, 400, 400])
      expect(results[0].body.error.code).toBe('VALIDATION_ERROR')
    })
  }

  it('accepts the maximum and two decimals', async () => {
    const { auth } = await setup()
    const a = await request(app).post('/api/v1/deals').set(auth).send({ title: 'Max', value: MAX })
    const b = await request(app).post('/api/v1/deals').set(auth).send({ title: 'Cents', value: 0.1 })
    expect([a.status, b.status]).toEqual([201, 201])
  })

  it('keeps a small deal in the board total next to a refused huge one', async () => {
    const { auth } = await setup()
    await request(app).post('/api/v1/deals').set(auth).send({ title: 'Huge', value: 1e300 })
    const board = await request(app).get('/api/v1/deals/board').set(auth)
    const total = board.body.data.stages.flatMap((s) => s.totals ?? []).reduce((n, t) => n + t.value, 0)
    expect(total).toBe(50000)
  })
})
