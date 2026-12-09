// Which stages close a deal is the org's pipeline config (`closes` on a stage), not the keys won/lost: a custom closing
// stage closes, a stage keyed "won" that isn't flagged doesn't, the pipeline update keeps the config valid, and the
// backfill script flags the won/lost stages of orgs that predate it.
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { backfillClosing } from '../scripts/backfill-closing-stages.js'
import app from '../src/app.js'
import { logger } from '../src/config/logger.js'
import Deal from '../src/models/Deal.js'
import { ActivityLog, Notification } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

afterEach(() => vi.restoreAllMocks())

const CUSTOM = [
  { key: 'intro', label: 'Intro', order: 0 },
  { key: 'signed', label: 'Signed', order: 1, closes: 'won' },
  { key: 'dropped', label: 'Dropped', order: 2, closes: 'lost' },
  { key: 'churned', label: 'Churned', order: 3, closes: 'lost' },
]

/** An org whose stages are written straight to the database, as an org from before a change would have them. */
async function orgWith(stages) {
  const ctx = await seedOrg('Closing')
  await Organization.collection.updateOne({ _id: ctx.org._id }, { $set: { pipelineStages: stages } })
  return ctx
}
const as = (ctx, role = 'owner') => bearer(ctx.tokens[role])
const move = (ctx, id, stageKey) => request(app).patch(`/api/v1/deals/${id}/move-stage`).set(as(ctx)).send({ stageKey })
const createDeal = (ctx, stageKey) =>
  request(app).post('/api/v1/deals').set(as(ctx)).send({ title: 'Deal', value: 5, stageKey })
const putStages = (ctx, stages) => request(app).patch('/api/v1/org/pipeline-stages').set(as(ctx)).send(stages)
const stored = async (ctx) => (await Organization.collection.findOne({ _id: ctx.org._id })).pipelineStages
const notices = (id) => Notification.countDocuments({ entityId: id })
const logs = async (id) => (await ActivityLog.find({ entityId: id }).sort({ _id: 1 })).map((l) => l.action)

describe('closing stages come from the pipeline config', () => {
  it('moving to a custom closing stage closes the deal as won or lost, logs once and notifies the owner', async () => {
    const ctx = await orgWith(CUSTOM)
    const deal = await makeRecord('deals', ctx.org, ctx.users.owner)
    await Deal.updateOne({ _id: deal._id }, { stageKey: 'intro' })

    const won = await move(ctx, deal._id, 'signed')
    expect(won.body.data).toMatchObject({ stageKey: 'signed', status: 'won' })
    expect(won.body.data.closedAt).toBeDefined()
    expect(await notices(deal._id)).toBe(1)

    const lost = await move(ctx, deal._id, 'churned')
    expect(lost.body.data).toMatchObject({ stageKey: 'churned', status: 'lost' })
    expect(await logs(deal._id)).toEqual(['move-stage', 'move-stage'])
  })

  it('creating a deal in a custom closing stage closes it, with a close entry and a notification', async () => {
    const ctx = await orgWith(CUSTOM)
    const res = await createDeal(ctx, 'signed')
    expect(res.status).toBe(201)
    expect(res.body.data.status).toBe('won')
    expect(await logs(res.body.data._id)).toEqual(['create', 'close'])
    expect(await notices(res.body.data._id)).toBe(1)
  })

  it('a stage keyed "won" that is flagged closes: null does not close the deal', async () => {
    const ctx = await orgWith([
      { key: 'new', label: 'New', order: 0 },
      { key: 'won', label: 'Won (not a close)', order: 1, closes: null },
      { key: 'signed', label: 'Signed', order: 2, closes: 'won' },
      { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
    ])
    const deal = await makeRecord('deals', ctx.org, ctx.users.owner)
    const res = await move(ctx, deal._id, 'won')
    expect(res.body.data).toMatchObject({ stageKey: 'won', status: 'open' })
    expect(await notices(deal._id)).toBe(0)
  })

  it('an org from before the flag still closes on won/lost, and the warning is logged once per org', async () => {
    const warn = vi.spyOn(logger, 'warn')
    const ctx = await orgWith([
      { key: 'new', label: 'New', order: 0 },
      { key: 'won', label: 'Won', order: 1 },
      { key: 'lost', label: 'Lost', order: 2 },
    ])
    const a = await makeRecord('deals', ctx.org, ctx.users.owner)
    const b = await makeRecord('deals', ctx.org, ctx.users.owner)
    expect((await move(ctx, a._id, 'won')).body.data.status).toBe('won')
    expect((await move(ctx, b._id, 'lost')).body.data.status).toBe('lost')

    const forThisOrg = warn.mock.calls.filter(([fields]) => String(fields?.orgId) === String(ctx.org._id))
    expect(forThisOrg).toHaveLength(1)
  })
})

describe('the pipeline update keeps the closing config valid', () => {
  it('accepts one won and several lost, returns and stores `closes`, and a GET round trip keeps it', async () => {
    const ctx = await seedOrg('Valid')
    const res = await putStages(ctx, CUSTOM)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual(CUSTOM)
    expect(await stored(ctx)).toEqual(CUSTOM)

    const read = await request(app).get('/api/v1/org/pipeline-stages').set(as(ctx))
    expect((await putStages(ctx, read.body.data)).body.data).toEqual(CUSTOM)
  })

  it('flags the won and lost keys of a client that sends no `closes`', async () => {
    const ctx = await seedOrg('Plain')
    const res = await putStages(ctx, [
      { key: 'new', label: 'New', order: 0 },
      { key: 'won', label: 'Won', order: 1 },
      { key: 'lost', label: 'Lost', order: 2 },
    ])
    expect(res.status).toBe(200)
    expect(res.body.data.map((s) => s.closes)).toEqual([undefined, 'won', 'lost'])
    expect((await stored(ctx)).map((s) => s.closes)).toEqual([undefined, 'won', 'lost'])
  })

  it('keeps an explicit null on a stage keyed won, next to the stage that really closes as won', async () => {
    const ctx = await seedOrg('Explicit null')
    const stages = [
      { key: 'new', label: 'New', order: 0 },
      { key: 'won', label: 'Won (no close)', order: 1, closes: null },
      { key: 'signed', label: 'Signed', order: 2, closes: 'won' },
      { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
    ]
    const res = await putStages(ctx, stages)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual(stages)
    expect(await stored(ctx)).toEqual(stages)
  })

  it.each([
    ['two won stages', [...CUSTOM, { key: 'also', label: 'Also', order: 4, closes: 'won' }]],
    ['no won stage', CUSTOM.filter((s) => s.closes !== 'won')],
    ['no lost stage', CUSTOM.filter((s) => s.closes !== 'lost')],
    ['an empty pipeline', []],
    ['an unknown closes value', CUSTOM.map((s) => (s.key === 'intro' ? { ...s, closes: 'maybe' } : s))],
  ])('refuses %s with 400 VALIDATION_ERROR and keeps the stages', async (_label, stages) => {
    const ctx = await seedOrg('Invalid')
    const before = await stored(ctx)
    const res = await putStages(ctx, stages)
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ success: false, data: null, error: { code: 'VALIDATION_ERROR' }, meta: null })
    expect(await stored(ctx)).toEqual(before)
  })

  it('un-flagging the only won stage is refused, even with no deal in it', async () => {
    const ctx = await seedOrg('Unflag')
    const res = await putStages(ctx, [
      { key: 'new', label: 'New', order: 0 },
      { key: 'won', label: 'Won', order: 1, closes: null },
      { key: 'lost', label: 'Lost', order: 2, closes: 'lost' },
    ])
    expect(res.status).toBe(400)
  })

  // The rule for removing a stage has always been: there is none. The list is replaced as sent, and a deal keeps the
  // stage key it holds (the UI shows the raw key). Only the closing rules above can refuse a removal.
  it('removing a stage that holds deals is refused (STAGE_IN_USE) and leaves the deals as they are', async () => {
    const ctx = await seedOrg('Remove')
    const deal = await makeRecord('deals', ctx.org, ctx.users.owner)
    await Deal.updateOne({ _id: deal._id }, { stageKey: 'proposal' })

    const res = await putStages(ctx, [
      { key: 'new', label: 'New', order: 0 },
      { key: 'won', label: 'Won', order: 1 },
      { key: 'lost', label: 'Lost', order: 2 },
    ])
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('STAGE_IN_USE')
    expect(await Deal.findById(deal._id)).toMatchObject({ stageKey: 'proposal', status: 'open' })
  })

  it('removing one of two lost stages that still holds closed deals is refused; those deals stay lost', async () => {
    const ctx = await orgWith(CUSTOM)
    const deal = await createDeal(ctx, 'churned')
    const res = await putStages(
      ctx,
      CUSTOM.filter((s) => s.key !== 'churned'),
    )
    expect(res.status).toBe(409)
    expect(await Deal.findById(deal.body.data._id)).toMatchObject({ stageKey: 'churned', status: 'lost' })
  })

  it('removing the only lost stage is refused even though deals hold it', async () => {
    const ctx = await seedOrg('Last lost')
    await createDeal(ctx, 'lost')
    const res = await putStages(ctx, [
      { key: 'new', label: 'New', order: 0 },
      { key: 'won', label: 'Won', order: 1 },
    ])
    expect(res.status).toBe(400)
  })
})

describe('backfill-closing-stages', () => {
  const LEGACY = [
    { key: 'new', label: 'New', order: 0 },
    { key: 'won', label: 'Closed Won', order: 1 },
    { key: 'lost', label: 'Closed Lost', order: 2 },
  ]

  it('is a dry run by default: reports the orgs it would change and writes nothing', async () => {
    const ctx = await orgWith(LEGACY)
    const report = await backfillClosing()
    expect(report.apply).toBe(false)
    expect(report.orgs).toBeGreaterThanOrEqual(1)
    expect((await stored(ctx)).map((s) => s.closes)).toEqual([undefined, undefined, undefined])
  })

  it('--apply flags won and lost, leaves other stages alone, and a second run changes nothing', async () => {
    const ctx = await orgWith(LEGACY)
    await backfillClosing({ apply: true })
    expect((await stored(ctx)).map((s) => s.closes)).toEqual([undefined, 'won', 'lost'])

    const again = await backfillClosing({ apply: true })
    expect(again.orgs).toBe(0)
  })

  it('never overrides a stage that already says what it does, including an explicit null', async () => {
    const ctx = await orgWith([
      { key: 'won', label: 'Won', order: 0, closes: null },
      { key: 'signed', label: 'Signed', order: 1, closes: 'won' },
      { key: 'lost', label: 'Lost', order: 2, closes: 'lost' },
    ])
    await backfillClosing({ apply: true })
    expect((await stored(ctx)).map((s) => s.closes)).toEqual([null, 'won', 'lost'])
  })
})
