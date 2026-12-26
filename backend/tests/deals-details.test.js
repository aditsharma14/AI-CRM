// Creating a deal and moving it between stages, below the routes: what each write bumps, that a failure after its audit
// entry leaves nothing (the deal, its counters, the pipeline revision, the index job), and the exact conflict words.
// Written for the stage 7 mutation survivors of dealsService.js (money, ownership).
import { afterEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { create, moveStage } from '../src/services/dealsService.js'
import { seedOrg } from './helpers.js'

const was = { aiEnabled: env.aiEnabled }
afterEach(() => {
  Object.assign(env, was)
  vi.restoreAllMocks()
})
const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'demo', label: 'Demo', order: 1 },
  { key: 'won', label: 'Won', order: 2, closes: 'won' },
  { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
]
async function org(stages = STAGES) {
  const ctx = await seedOrg('Deal details')
  await Organization.updateOne({ _id: ctx.org._id }, { $set: { pipelineStages: stages, currency: 'EUR' } })
  const actor = { id: String(ctx.users.manager._id), orgId: String(ctx.org._id), role: 'manager' }
  return { ctx, actor }
}
const rev = async (ctx) => (await Organization.findById(ctx.org._id).select('+pipelineRev')).pipelineRev
function failAfterAudit() {
  const real = ActivityLog.create.bind(ActivityLog)
  return vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
    await real(...args)
    throw new Error('boom after the audit entry')
  })
}
const body = (over = {}) => ({ title: 'Big deal', value: 12.34, ...over })

describe('create', () => {
  it('an org with no stages refuses in words', async () => {
    const { actor } = await org([])
    const err = await create(actor, body()).catch((e) => e)
    expect(err).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'stageKey: this organization has no pipeline stages.',
    })
  })

  it('goes in the first stage and the org currency, counts once, and revises the pipeline once', async () => {
    const { ctx, actor } = await org()
    const before = await rev(ctx)
    const deal = await create(actor, body())
    expect(deal).toMatchObject({ stageKey: 'new', currency: 'EUR', version: 1 })
    expect(await rev(ctx)).toBe(before + 1)
    const rows = await DealStageTotal.find({ orgId: ctx.org._id })
    expect(rows.map((r) => [r.stageKey, r.currency, r.count, r.valueMinor])).toEqual([['new', 'EUR', 1, 1234]])
  })

  it('created in a closing stage it is closed at once and its version is counted', async () => {
    const { actor } = await org()
    const deal = await create(actor, body({ stageKey: 'won' }))
    expect(deal).toMatchObject({ stageKey: 'won', status: 'won', version: 2 })
    expect(deal.closedAt).toBeInstanceOf(Date)
    expect((await Deal.findById(deal._id)).version).toBe(2)
  })

  it('a failure after the audit entry leaves no deal, no counter, no job and the same revision', async () => {
    env.aiEnabled = true
    const { ctx, actor } = await org()
    const before = await rev(ctx)
    failAfterAudit()
    await expect(create(actor, body({ stageKey: 'won' }))).rejects.toThrow('boom')
    vi.restoreAllMocks()
    expect(await Deal.countDocuments({ orgId: ctx.org._id })).toBe(0)
    expect(await DealStageTotal.countDocuments({ orgId: ctx.org._id })).toBe(0)
    expect(await RagIndexJob.countDocuments({ orgId: ctx.org._id })).toBe(0)
    expect(await rev(ctx)).toBe(before)
  })
})

describe('moveStage', () => {
  it('moves it, counts both stages, queues the index job, and revises the pipeline once', async () => {
    env.aiEnabled = true
    const { ctx, actor } = await org()
    const deal = await create(actor, body())
    await RagIndexJob.deleteMany({ orgId: ctx.org._id })
    const before = await rev(ctx)
    const moved = await moveStage(actor, String(deal._id), 'demo')
    expect(moved.stageKey).toBe('demo')
    expect(await rev(ctx)).toBe(before + 1)
    expect(await RagIndexJob.findOne({ orgId: ctx.org._id, recordType: 'deal' })).toMatchObject({ kind: 'index' })
    const rows = Object.fromEntries(
      (await DealStageTotal.find({ orgId: ctx.org._id })).map((r) => [r.stageKey, [r.count, r.valueMinor]]),
    )
    expect(rows).toEqual({ new: [0, 0], demo: [1, 1234] })
  })

  it('a failure after the audit entry leaves the deal where it was, with its counters and revision', async () => {
    env.aiEnabled = true
    const { ctx, actor } = await org()
    const deal = await create(actor, body())
    await RagIndexJob.deleteMany({ orgId: ctx.org._id })
    const before = await rev(ctx)
    failAfterAudit()
    await expect(moveStage(actor, String(deal._id), 'won')).rejects.toThrow('boom')
    vi.restoreAllMocks()
    expect((await Deal.findById(deal._id)).stageKey).toBe('new')
    expect(await rev(ctx)).toBe(before)
    expect(await RagIndexJob.countDocuments({ orgId: ctx.org._id })).toBe(0)
    const rows = Object.fromEntries(
      (await DealStageTotal.find({ orgId: ctx.org._id })).map((r) => [r.stageKey, r.count]),
    )
    expect(rows).toEqual({ new: 1 })
  })

  it('a deal someone else moved after it was read is refused in words, and not moved', async () => {
    const { ctx, actor } = await org()
    const deal = await create(actor, body())
    const stale = await Deal.findById(deal._id)
    await Deal.updateOne({ _id: deal._id }, { $set: { stageKey: 'demo' } })
    vi.spyOn(Deal, 'findOne').mockReturnValueOnce(Promise.resolve(stale))
    const err = await moveStage(actor, String(deal._id), 'won').catch((e) => e)
    expect(err).toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'This deal was moved by someone else. Reload it and try again.',
    })
    expect((await Deal.findById(deal._id)).stageKey).toBe('demo')
    expect(await DealStageTotal.countDocuments({ orgId: ctx.org._id, stageKey: 'won' })).toBe(0)
  })

  it('a stage that is gone when the move claims it is refused in words, and the deal stays', async () => {
    const { actor } = await org()
    const deal = await create(actor, body())
    vi.spyOn(Organization, 'updateOne').mockResolvedValueOnce({ matchedCount: 0 })
    const err = await moveStage(actor, String(deal._id), 'demo').catch((e) => e)
    expect(err).toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'The pipeline changed while this deal was being saved. Reload and try again.',
    })
    vi.restoreAllMocks()
    expect((await Deal.findById(deal._id)).stageKey).toBe('new')
  })
})

describe('the board', () => {
  it('adds a stage per currency in whole minor units, sorts the currencies, lists newest first, and reports orphans', async () => {
    const { board } = await import('../src/services/dealBoardService.js')
    const { ctx, actor } = await org()
    const make = async (title, value, currency, who = ctx.users.manager) => {
      const d = await create({ ...actor, id: String(who._id) }, { title, value, currency, ownerId: String(who._id) })
      await new Promise((r) => setTimeout(r, 5))
      return d
    }
    await make('usd one', 1, 'USD')
    await make('eur ten', 10.1, 'EUR')
    await make('eur five', 5.05, 'EUR')
    await make('other owner', 100, 'EUR', ctx.users.owner)
    await Deal.collection.insertOne({
      orgId: ctx.org._id,
      title: 'ghost',
      stageKey: 'ghost',
      value: 7,
      valueMinor: 700,
      currency: 'EUR',
      ownerId: ctx.users.manager._id,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const same = new Date()
    for (const title of ['tie one', 'tie two'])
      await Deal.collection.insertOne({
        orgId: ctx.org._id,
        title,
        stageKey: 'demo',
        value: 1,
        valueMinor: 100,
        currency: 'EUR',
        ownerId: ctx.users.manager._id,
        createdAt: same,
        updatedAt: same,
      })
    await Deal.collection.insertOne({
      orgId: ctx.org._id,
      title: 'ghost2',
      stageKey: 'ghost2',
      value: 3,
      valueMinor: 300,
      currency: 'EUR',
      ownerId: ctx.users.manager._id,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    })
    const all = await board(actor, {})
    const first = all.stages.find((s) => s.key === 'new')
    expect(first.count).toBe(4)
    expect(first.totals).toEqual([
      { currency: 'EUR', value: 115.15 },
      { currency: 'USD', value: 1 },
    ])
    expect(first.deals.map((d) => d.title)).toEqual(['other owner', 'eur five', 'eur ten', 'usd one'])
    expect(all.stages.find((s) => s.key === 'demo')).toMatchObject({
      count: 2,
      totals: [{ currency: 'EUR', value: 2 }],
    })
    expect(all.stages.find((s) => s.key === 'demo').deals.map((d) => d.title)).toEqual(['tie two', 'tie one'])
    expect(all.orphans.count).toBe(2)
    expect(all.orphans.deals.map((d) => d.title)).toEqual(['ghost', 'ghost2'])
    expect(all.orphans.totals).toEqual([{ currency: 'EUR', value: 10 }])

    const mine = await board(actor, { ownerId: String(ctx.users.manager._id) })
    const col = mine.stages.find((s) => s.key === 'new')
    expect(col.count).toBe(3)
    expect(col.totals).toEqual([
      { currency: 'EUR', value: 15.15 },
      { currency: 'USD', value: 1 },
    ])
    expect(col.deals.map((d) => d.title)).toEqual(['eur five', 'eur ten', 'usd one'])
    expect(mine.orphans.deals.map((d) => d.title)).toEqual(['ghost', 'ghost2'])
    const clean = await org()
    expect((await board(clean.actor, {})).orphans).toEqual({ count: 0, totals: [], deals: [] })
  })
})

describe('a move that races with another write', () => {
  it('a deal changed (not moved) since it was read is a stale save; one moved too is the move conflict', async () => {
    const { actor } = await org()
    const deal = await create(actor, body())
    const readAt = (await Deal.findById(deal._id)).updatedAt.toISOString()
    await new Promise((r) => setTimeout(r, 15))
    await Deal.updateOne({ _id: deal._id }, { $set: { title: 'Edited by someone' } })
    const stale = await moveStage(actor, String(deal._id), 'demo', undefined, { ifUpdatedAt: readAt }).catch((e) => e)
    expect(stale).toMatchObject({ status: 409, code: 'STALE_SAVE' })
    expect((await Deal.findById(deal._id)).stageKey).toBe('new')
    await Deal.updateOne({ _id: deal._id }, { $set: { stageKey: 'demo' } })
    const read = await Deal.findById(deal._id)
    await Deal.updateOne({ _id: deal._id }, { $set: { stageKey: 'won' } })
    vi.spyOn(Deal, 'findOne').mockReturnValueOnce(Promise.resolve(read))
    const moved = await moveStage(actor, String(deal._id), 'lost', undefined, { ifUpdatedAt: readAt }).catch((e) => e)
    expect(moved).toMatchObject({ status: 409, code: 'CONFLICT' })
  })

  it('a deal deleted after it was read is a 404, not a conflict', async () => {
    const { actor } = await org()
    const deal = await create(actor, body())
    const read = await Deal.findById(deal._id)
    await Deal.deleteOne({ _id: deal._id })
    vi.spyOn(Deal, 'findOne').mockReturnValueOnce(Promise.resolve(read))
    expect(await moveStage(actor, String(deal._id), 'demo').catch((e) => e)).toMatchObject({ status: 404 })
  })

  it("a move to the stage it is already in, with fields, is saved in the caller's transaction", async () => {
    const { actor } = await org()
    const deal = await create(actor, body())
    await expect(
      Deal.db.transaction(async (session) => {
        await moveStage(actor, String(deal._id), 'new', undefined, { title: 'Renamed in tx' }, { session })
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect((await Deal.findById(deal._id)).title).toBe('Big deal')
  })
})
