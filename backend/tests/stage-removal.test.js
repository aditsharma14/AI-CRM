// Removing a pipeline stage that still holds deals would orphan them: refused with 409 STAGE_IN_USE. The refusal is
// atomic with respect to moves and creates: a deal entering the stage while it is being removed makes one of the two
// lose (a write conflict on the org's pipeline revision), never both win.
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'demo', label: 'Demo', order: 1 },
  { key: 'review', label: 'Review', order: 1.5 },
  { key: 'won', label: 'Won', order: 2, closes: 'won' },
  { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
]
const WITHOUT_DEMO = STAGES.filter((s) => s.key !== 'demo')
const keysAfterRemoving = (...gone) => STAGES.filter((s) => !gone.includes(s.key))

const as = (ctx, role = 'owner') => bearer(ctx.tokens[role])
const putStages = (ctx, stages) => request(app).patch('/api/v1/org/pipeline-stages').set(as(ctx)).send(stages)
const move = (ctx, id, stageKey) => request(app).patch(`/api/v1/deals/${id}/move-stage`).set(as(ctx)).send({ stageKey })
const keysOf = async (ctx) => (await Organization.findById(ctx.org._id)).pipelineStages.map((s) => s.key)

async function orgWithDeal(stageKey) {
  const ctx = await seedOrg('Stage removal')
  await Organization.updateOne({ _id: ctx.org._id }, { pipelineStages: STAGES })
  const deal = await makeRecord('deals', ctx.org, ctx.users.owner)
  await Deal.updateOne({ _id: deal._id }, { stageKey })
  return { ctx, deal }
}

/** Pauses the first removal check (the deal count inside its transaction) until release() is called. */
function pauseRemovalCheck() {
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const real = Deal.aggregate.bind(Deal)
  let paused
  const reached = new Promise((resolve) => (paused = resolve))
  let first = true
  vi.spyOn(Deal, 'aggregate').mockImplementation((...args) => {
    const aggregate = real(...args)
    if (!first) return aggregate
    first = false
    const exec = aggregate.exec.bind(aggregate)
    aggregate.exec = async () => {
      const rows = await exec()
      paused()
      await gate
      return rows
    }
    return aggregate
  })
  return { release, reached }
}

afterEach(() => vi.restoreAllMocks())

describe('removing a stage that holds deals', () => {
  it('is refused with 409 STAGE_IN_USE naming the stage and the count; the pipeline is unchanged', async () => {
    const { ctx } = await orgWithDeal('demo')
    const res = await putStages(ctx, WITHOUT_DEMO)
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('STAGE_IN_USE')
    expect(res.body.error.message).toMatch(/demo/)
    expect(res.body.error.message).toMatch(/1 deal/)
    expect(await keysOf(ctx)).toEqual(['new', 'demo', 'review', 'won', 'lost'])
  })

  it('is allowed once the stage is empty, and relabelling or reordering a stage with deals is always allowed', async () => {
    const { ctx, deal } = await orgWithDeal('demo')
    const relabel = STAGES.map((s) => (s.key === 'demo' ? { ...s, label: 'Demo call', order: 0.5 } : s))
    expect((await putStages(ctx, relabel)).status).toBe(200)
    expect((await move(ctx, deal._id, 'new')).status).toBe(200)
    expect((await putStages(ctx, WITHOUT_DEMO)).status).toBe(200)
    expect(await keysOf(ctx)).toEqual(['new', 'review', 'won', 'lost'])
  })

  it("only this org's deals count: another org's deal in a stage with the same key does not block", async () => {
    const { ctx } = await orgWithDeal('new')
    const other = await seedOrg('Other')
    const theirs = await makeRecord('deals', other.org, other.users.owner)
    await Deal.updateOne({ _id: theirs._id }, { stageKey: 'demo' })
    expect((await putStages(ctx, WITHOUT_DEMO)).status).toBe(200)
  })

  it('two stages with deals are both listed in the message', async () => {
    const { ctx } = await orgWithDeal('demo')
    const second = await makeRecord('deals', ctx.org, ctx.users.owner)
    await Deal.updateOne({ _id: second._id }, { stageKey: 'review' })
    const res = await putStages(ctx, keysAfterRemoving('demo', 'review'))
    expect(res.status).toBe(409)
    expect(res.body.error.message).toMatch(/demo.*1 deal/)
    expect(res.body.error.message).toMatch(/review.*1 deal/)
  })
})

describe('the race between removing a stage and a deal entering it', () => {
  it('a move that commits while the removal is between its check and its write: the removal loses (409), nothing is orphaned', async () => {
    const { ctx, deal } = await orgWithDeal('new')
    const gate = pauseRemovalCheck()
    const removal = putStages(ctx, WITHOUT_DEMO).then((r) => r)
    await gate.reached // the removal has counted deals in `demo`: none
    const moved = await move(ctx, deal._id, 'demo') // commits while the removal waits
    expect(moved.status).toBe(200)
    gate.release()
    const res = await removal
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('STAGE_IN_USE')
    expect(await keysOf(ctx)).toContain('demo')
    expect((await Deal.findById(deal._id)).stageKey).toBe('demo')
  })

  it('a deal created into the stage in that window loses or wins the same way: never in a stage that is gone', async () => {
    const { ctx } = await orgWithDeal('new')
    const gate = pauseRemovalCheck()
    const removal = putStages(ctx, WITHOUT_DEMO).then((r) => r)
    await gate.reached
    const created = await request(app)
      .post('/api/v1/deals')
      .set(as(ctx))
      .send({ title: 'Late', value: 1, stageKey: 'demo' })
    expect(created.status).toBe(201)
    gate.release()
    expect((await removal).status).toBe(409)
    expect((await Deal.findById(created.body.data._id)).stageKey).toBe('demo')
    expect(await keysOf(ctx)).toContain('demo')
  })

  it('the other order: a move still in flight when the removal commits gets 409, and the deal stays where it was', async () => {
    const { ctx, deal } = await orgWithDeal('new')
    const real = Deal.findOneAndUpdate.bind(Deal)
    let release
    const gate = new Promise((resolve) => (release = resolve))
    let reached
    const entered = new Promise((resolve) => (reached = resolve))
    vi.spyOn(Deal, 'findOneAndUpdate').mockImplementationOnce(async (...args) => {
      reached()
      await gate // the move has read the pipeline (demo exists) but not written yet
      return real(...args)
    })
    const moving = move(ctx, deal._id, 'demo').then((r) => r) // supertest sends on then()
    await entered
    expect((await putStages(ctx, WITHOUT_DEMO)).status).toBe(200) // demo is empty: the removal commits
    release()
    const res = await moving
    expect(res.status).toBe(409)
    expect((await Deal.findById(deal._id)).stageKey).toBe('new')
  })
})
