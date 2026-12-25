// The deal edit dialog saves a stage change and the other fields in ONE call (move-stage with `fields`): one
// transaction, so a failure of either half leaves the deal, its counters and its audit log exactly as they were (#19).
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'demo', label: 'Demo', order: 1 },
  { key: 'won', label: 'Won', order: 2, closes: 'won' },
]

async function setup() {
  const ctx = await seedOrg('Deal save')
  await Organization.updateOne({ _id: ctx.org._id }, { pipelineStages: STAGES })
  // Through the API, so the stage counters know the deal (a raw insert would leave them at zero).
  const created = await request(app)
    .post('/api/v1/deals')
    .set(bearer(ctx.tokens.owner))
    .send({ title: 'Deal', value: 100, currency: 'USD', stageKey: 'new' })
  return { ctx, deal: { _id: created.body.data._id } }
}
const save = (ctx, id, body, role = 'owner') =>
  request(app).patch(`/api/v1/deals/${id}/move-stage`).set(bearer(ctx.tokens[role])).send(body)
const counters = async (orgId) =>
  (await DealStageTotal.find({ orgId }).lean())
    .filter((r) => r.count !== 0 || r.valueMinor !== 0)
    .map((r) => `${r.stageKey}|${r.currency}|${r.count}|${r.valueMinor}`)
    .sort()

describe('move-stage with fields', () => {
  it('moves the deal and updates its fields in one call, with the counters following both', async () => {
    const { ctx, deal } = await setup()
    await request(app).post('/api/v1/deals').set(bearer(ctx.tokens.owner)).send({ title: 'x', value: 1 }) // another deal
    const res = await save(ctx, deal._id, { stageKey: 'demo', fields: { title: 'Renamed', value: 250 } })

    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ title: 'Renamed', value: 250, stageKey: 'demo' })
    const stored = await Deal.findById(deal._id)
    expect(stored).toMatchObject({ title: 'Renamed', value: 250, stageKey: 'demo' })
    expect(await counters(ctx.org._id)).toEqual(['demo|USD|1|25000', 'new|USD|1|100'])
    expect(await ActivityLog.countDocuments({ entityId: deal._id, action: 'move-stage' })).toBe(1)
    expect(await ActivityLog.countDocuments({ entityId: deal._id, action: 'update' })).toBe(1)
  })

  it('updates the fields alone when the deal is already in that stage', async () => {
    const { ctx, deal } = await setup()
    const res = await save(ctx, deal._id, { stageKey: 'new', fields: { title: 'Only a rename' } })

    expect(res.status).toBe(200)
    expect((await Deal.findById(deal._id)).title).toBe('Only a rename')
    expect(await ActivityLog.countDocuments({ entityId: deal._id, action: 'move-stage' })).toBe(0)
  })

  it('rolls the move back when the fields are refused (a company outside the org)', async () => {
    const { ctx, deal } = await setup()
    const before = await counters(ctx.org._id)
    const other = await seedOrg('Other org')
    const foreign = await makeRecord('companies', other.org, other.users.owner)
    const res = await save(ctx, deal._id, { stageKey: 'demo', fields: { companyId: String(foreign._id) } })

    expect(res.status).toBe(400)
    expect((await Deal.findById(deal._id)).stageKey).toBe('new')
    expect(await counters(ctx.org._id)).toEqual(before)
    expect(await ActivityLog.countDocuments({ entityId: deal._id, action: { $in: ['move-stage', 'update'] } })).toBe(0)
  })

  it('refuses a stageKey inside fields (the stage has one place to be set)', async () => {
    const { ctx, deal } = await setup()
    const res = await save(ctx, deal._id, { stageKey: 'demo', fields: { stageKey: 'won' } })

    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('VALIDATION_ERROR')
    expect((await Deal.findById(deal._id)).stageKey).toBe('new')
  })

  it('keeps the ownership policy: a member cannot save fields on another member`s deal', async () => {
    const { ctx, deal } = await setup() // owned by the owner
    const res = await save(ctx, deal._id, { stageKey: 'demo', fields: { title: 'Hijack' } }, 'member')

    expect(res.status).toBe(403)
    expect(await Deal.findById(deal._id)).toMatchObject({ title: 'Deal', stageKey: 'new' })
  })
})
