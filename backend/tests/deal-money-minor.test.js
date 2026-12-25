// Money is stored as whole minor units (`valueMinor`, an integer: 12.34 is 1234), so a stage total is an integer sum and
// can never read 0.30000000000000004. The API still speaks decimals (`value`), unchanged.
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import { fromMinor, toMinor } from '../src/utils/money.js'
import { bearer, seedOrg } from './helpers.js'

const post = (ctx, body) => request(app).post('/api/v1/deals').set(bearer(ctx.tokens.owner)).send(body)

describe('toMinor and fromMinor', () => {
  it('are exact for every 2-decimal amount that is awkward in binary', () => {
    for (const v of [0.1, 0.2, 0.3, 679518137.93, 10_000_000_000, 0.07, 4.35, 1.15]) {
      expect(Number.isInteger(toMinor(v))).toBe(true)
      expect(fromMinor(toMinor(v))).toBe(v)
    }
    expect(toMinor(0.1) + toMinor(0.2)).toBe(toMinor(0.3))
  })
})

describe('a deal stores whole minor units', () => {
  it('create, update and convert write an integer valueMinor next to the decimal value', async () => {
    const ctx = await seedOrg('Minor')
    const made = await post(ctx, { title: 'A', value: 12.34 })
    expect(made.body.data.value).toBe(12.34)
    const id = made.body.data._id
    expect((await Deal.findById(id).select('+valueMinor').lean()).valueMinor).toBe(1234)
    await request(app).patch(`/api/v1/deals/${id}`).set(bearer(ctx.tokens.owner)).send({ value: 0.07 })
    expect((await Deal.findById(id).select('+valueMinor').lean()).valueMinor).toBe(7)
    await request(app)
      .patch(`/api/v1/deals/${id}/move-stage`)
      .set(bearer(ctx.tokens.owner))
      .send({ stageKey: 'qualified', fields: { value: 99.99 } })
    expect((await Deal.findById(id).select('+valueMinor').lean()).valueMinor).toBe(9999)
  })

  it('0.1 and 0.2 in one stage total 0.3 on the board and in the counter, as an integer', async () => {
    const ctx = await seedOrg('Sums')
    await post(ctx, { title: 'A', value: 0.1, currency: 'USD' })
    await post(ctx, { title: 'B', value: 0.2, currency: 'USD' })
    const board = await request(app).get('/api/v1/deals/board').set(bearer(ctx.tokens.owner))
    const stage = board.body.data.stages.find((s) => s.count === 2)
    expect(stage.totals).toEqual([{ currency: 'USD', value: 0.3 }])
    const rows = await DealStageTotal.find({ orgId: ctx.org._id }).lean()
    expect(rows.map((r) => r.valueMinor)).toEqual([30])
    const dash = await request(app).get('/api/v1/dashboard/overview').set(bearer(ctx.tokens.owner))
    expect(dash.body.data.openPipelineTotals).toEqual([{ currency: 'USD', value: 0.3 }])
  })
})
