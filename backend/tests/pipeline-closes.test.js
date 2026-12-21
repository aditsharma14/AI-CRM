// A stage that holds deals cannot change what it closes: the deals would stay won or lost in a stage that no longer
// closes (or stay open in one that now does), and the reports would disagree with the pipeline (audit R2-04).
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
let ctx
beforeEach(async () => {
  ctx = await seedOrg('Closes')
})
const owner = () => bearer(ctx.tokens.owner)
const stages = async () => (await request(app).get(`${api}/org/pipeline-stages`).set(owner())).body.data
const save = (list) => request(app).patch(`${api}/org/pipeline-stages`).set(owner()).send(list)
const deal = (stageKey) =>
  request(app)
    .post(`${api}/deals`)
    .set(owner())
    .send({ title: `Deal in ${stageKey}`, value: 1000, stageKey })
const reports = async () => (await request(app).get(`${api}/dashboard/reports`).set(owner())).body.data
const moveClosesTo = (list, from, to) =>
  list.map((s) => {
    if (s.key === from) return { ...s, closes: null }
    if (s.key === to) return { ...s, closes: 'won' }
    return s
  })

describe('changing what a stage closes', () => {
  it('is refused with the counts while the stage holds deals that were closed by it (409, nothing saved)', async () => {
    const original = await stages()
    expect((await deal('won')).body.data.status).toBe('won')
    const before = await reports()

    const res = await save(moveClosesTo(original, 'won', 'new'))
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('STAGE_IN_USE')
    expect(res.body.error.message).toContain('"won" has 1 deal')
    expect(await stages()).toEqual(original)
    expect(await reports()).toEqual(before)
  })

  it('is refused the other way too: a stage that holds open deals cannot start closing them', async () => {
    const original = await stages()
    expect((await deal('qualified')).body.data.status).toBe('open')
    const res = await save(original.map((s) => (s.key === 'qualified' ? { ...s, closes: 'lost' } : s)))
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('STAGE_IN_USE')
    expect(res.body.error.message).toContain('"qualified" has 1 deal')
    expect(await stages()).toEqual(original)
  })

  it('works once the deals are moved out, and the numbers follow the pipeline', async () => {
    const original = await stages()
    const created = await deal('won')
    const moved = await request(app)
      .patch(`${api}/deals/${created.body.data._id}/move-stage`)
      .set(owner())
      .send({ stageKey: 'negotiation' })
    expect(moved.status).toBe(200)
    expect(moved.body.data.status).toBe('open')

    const res = await save(moveClosesTo(original, 'won', 'new'))
    expect(res.status).toBe(200)
    expect((await stages()).find((s) => s.key === 'new').closes).toBe('won')
    const r = await reports()
    expect(r.won).toBe(0)
    expect(r.winRate).toBeNull()
    const again = await deal('new')
    expect(again.body.data.status).toBe('won')
  })

  it('an unchanged stage list, a relabel and a reorder are still fine while stages hold deals', async () => {
    const original = await stages()
    await deal('won')
    await deal('qualified')
    const relabelled = original
      .map((s) => ({ ...s, label: `${s.label}!` }))
      .reverse()
      .map((s, i) => ({ ...s, order: i }))
    expect((await save(relabelled)).status).toBe(200)
  })

  it('the refusal lists every stage in the way', async () => {
    const original = await stages()
    await deal('won')
    await deal('lost')
    const res = await save(original.map((s) => (s.closes ? { ...s, closes: s.closes === 'won' ? 'lost' : 'won' } : s)))
    expect(res.status).toBe(409)
    expect(res.body.error.message).toContain('"lost" has 1 deal')
    expect(res.body.error.message).toContain('"won" has 1 deal')
  })
})
