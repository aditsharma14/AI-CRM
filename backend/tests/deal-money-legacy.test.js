// D2 on databases that are not (yet, or no longer) in whole minor units: a deal that cannot be stored counts as 0 and never
// pushes a counter below what it added; new code on a database not migrated reads the right totals; --rollback is safe
// 0, 1 or 2 times; a deal the previous code edited is repaired; and apply, rollback, apply with edits by old and new code
// in between keeps every total equal to the deals.
import mongoose from 'mongoose'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { migrateDealMoney } from '../scripts/migrate-deal-money.js'
import app from '../src/app.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import Organization from '../src/models/Organization.js'
import { minorOrZero } from '../src/utils/money.js'
import { bearer, seedOrg } from './helpers.js'

const oid = mongoose.Types.ObjectId

// The migration looks at every org of the database, so each test starts without the others' deals.
afterEach(async () => {
  await Deal.collection.deleteMany({})
  await DealStageTotal.collection.deleteMany({})
})
const as = (ctx) => bearer(ctx.tokens.owner)

/** A deal as the previous code left it: no valueMinor. */
async function oldDeal(ctx, value, stageKey = 'new', currency = 'USD') {
  const _id = new oid()
  await Deal.collection.insertOne({
    _id,
    orgId: ctx.org._id,
    ownerId: ctx.users.owner._id,
    title: `d ${_id}`,
    stageKey,
    status: 'open',
    currency,
    value,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  return _id
}
/** The previous code's counter write: it adds the decimal value in `value`. */
const oldInc = (ctx, stageKey, currency, count, value) =>
  DealStageTotal.collection.updateOne(
    { orgId: ctx.org._id, stageKey, currency },
    { $inc: { count, value } },
    { upsert: true },
  )
/** An org as the previous code kept it: counters in `value`, marked ready, and no money flag. */
async function oldOrg(name, values, stageKey = 'new') {
  const ctx = await seedOrg(name)
  await Organization.collection.updateOne({ _id: ctx.org._id }, { $set: { stageTotalsReady: true } })
  const ids = []
  for (const v of values) {
    ids.push(await oldDeal(ctx, v, stageKey))
    await oldInc(ctx, stageKey, 'USD', 1, v)
  }
  return { ctx, ids }
}

const counters = async (ctx) =>
  (await DealStageTotal.collection.find({ orgId: ctx.org._id }).toArray())
    .filter((r) => r.count !== 0 || r.valueMinor)
    .map((r) => `${r.stageKey}|${r.currency}|${r.count}|${r.valueMinor}`)
    .sort()
const rawRows = async (ctx) => DealStageTotal.collection.find({ orgId: ctx.org._id }).toArray()
const board = async (ctx) =>
  (await request(app).get('/api/v1/deals/board').set(as(ctx))).body.data.stages.map((s) => ({
    key: s.key,
    count: s.count,
    totals: s.totals,
  }))
const total = async (ctx, key) => (await board(ctx)).find((s) => s.key === key).totals[0]?.value ?? 0

describe('a deal that cannot be stored counts as 0 in the counters', () => {
  const setup = async () => {
    const { ctx, ids } = await oldOrg('Huge', [])
    ids.push(await oldDeal(ctx, 1e300))
    await oldInc(ctx, 'new', 'USD', 1, 1e300)
    await migrateDealMoney({ mode: 'apply' })
    expect(await counters(ctx)).toEqual(['new|USD|1|0'])
    return { ctx, id: String(ids[0]) }
  }
  const patch = (ctx, id, body) => request(app).patch(`/api/v1/deals/${id}`).set(as(ctx)).send(body)

  it('an edit to 500 adds 50000 and takes back nothing', async () => {
    const { ctx, id } = await setup()
    expect((await patch(ctx, id, { value: 500 })).status).toBe(200)
    expect(await counters(ctx)).toEqual(['new|USD|1|50000'])
    expect(await total(ctx, 'new')).toBe(500)
  })
  it('a move keeps the count and adds nothing', async () => {
    const { ctx, id } = await setup()
    const res = await request(app).patch(`/api/v1/deals/${id}/move-stage`).set(as(ctx)).send({ stageKey: 'qualified' })
    expect(res.status).toBe(200)
    expect(await counters(ctx)).toEqual(['qualified|USD|1|0'])
  })
  it('a delete takes back the count and nothing else', async () => {
    const { ctx, id } = await setup()
    expect((await request(app).delete(`/api/v1/deals/${id}`).set(as(ctx))).status).toBe(200)
    expect(await counters(ctx)).toEqual([])
  })
  it('a currency change moves the count and adds nothing', async () => {
    const { ctx, id } = await setup()
    expect((await patch(ctx, id, { currency: 'EUR' })).status).toBe(200)
    expect(await counters(ctx)).toEqual(['new|EUR|1|0'])
  })
})

describe('new code on a database that is not migrated yet', () => {
  it('the board and the dashboard read 350.50, then still do after the migration', async () => {
    const { ctx } = await oldOrg('Unmigrated', [200.25, 150.25])
    expect(await total(ctx, 'new')).toBe(350.5)
    const dash = async () => (await request(app).get('/api/v1/dashboard/overview').set(as(ctx))).body.data
    let d = await dash()
    expect(d.openPipelineTotals).toEqual([{ currency: 'USD', value: 350.5 }])
    expect(d.dealsByStage.find((s) => s.stageKey === 'new').totals).toEqual([{ currency: 'USD', value: 350.5 }])
    // the owner's own board is a grouping over deals
    const mine = await request(app).get(`/api/v1/deals/board?ownerId=${ctx.users.owner._id}`).set(as(ctx))
    expect(mine.body.data.stages.find((s) => s.key === 'new').totals[0].value).toBe(350.5)
    // a write by the new code in between changes nothing about what is read
    await request(app).post('/api/v1/deals').set(as(ctx)).send({ title: 'N', value: 0.1, stageKey: 'new' })
    expect(await total(ctx, 'new')).toBe(350.6)
    await migrateDealMoney({ mode: 'apply' })
    expect(await total(ctx, 'new')).toBe(350.6)
    d = await dash()
    expect(d.openPipelineTotals).toEqual([{ currency: 'USD', value: 350.6 }])
    expect((await Organization.findById(ctx.org._id).select('+dealMoneyReady')).dealMoneyReady).toBe(true)
  })
  it('the won and lost report reads the decimals too', async () => {
    const { ctx, ids } = await oldOrg('Report', [10.1, 20.2])
    await Deal.collection.updateMany({ _id: { $in: ids } }, { $set: { status: 'won', closedAt: new Date() } })
    const rep = (await request(app).get('/api/v1/dashboard/reports').set(as(ctx))).body.data
    expect(rep.wonLostByMonth[0].totals).toEqual([{ currency: 'USD', value: 30.3 }])
  })
})

describe('--rollback', () => {
  it('on a database never migrated changes nothing, however often it runs', async () => {
    const { ctx } = await oldOrg('Never', [10.5, 4.25])
    const before = await rawRows(ctx)
    for (let i = 0; i < 2; i += 1) {
      await migrateDealMoney({ mode: 'rollback' })
      expect(await rawRows(ctx)).toEqual(before)
    }
    expect(before[0].value).toBe(14.75)
  })
  it('run twice does not overwrite what the previous code wrote after the first', async () => {
    const { ctx, ids } = await oldOrg('Twice', [10.5, 4.25])
    await migrateDealMoney({ mode: 'apply' })
    await migrateDealMoney({ mode: 'rollback' })
    // the previous code, after the rollback
    await Deal.collection.updateOne({ _id: ids[0] }, { $set: { value: 99.5 } })
    await oldInc(ctx, 'new', 'USD', 0, 89)
    const mid = await rawRows(ctx)
    await migrateDealMoney({ mode: 'rollback' })
    expect(await rawRows(ctx)).toEqual(mid)
    const [row] = await rawRows(ctx)
    expect(row.value).toBeCloseTo(103.75, 6)
    expect(row.valueMinor).toBeUndefined()
    expect(await Deal.collection.countDocuments({ valueMinor: { $exists: true } })).toBe(0)
  })
  it('a counter that went wrong while migrated is rebuilt from the deals, not from its integer', async () => {
    const { ctx } = await oldOrg('Rebuilt', [10.5, 4.25])
    await migrateDealMoney({ mode: 'apply' })
    await DealStageTotal.collection.updateMany({ orgId: ctx.org._id }, { $set: { valueMinor: 7 } })
    await migrateDealMoney({ mode: 'rollback' })
    const [row] = await rawRows(ctx)
    expect(row).toMatchObject({ count: 2, value: 14.75 })
    expect(row.valueMinor).toBeUndefined()
  })
})

describe('a deal the previous code edited after the migration', () => {
  it('is listed by the dry run, repaired by apply, and then --check passes', async () => {
    const { ctx, ids } = await oldOrg('Edited', [10.5, 4.25])
    await migrateDealMoney({ mode: 'apply' })
    // the previous code writes value only, and the counter's decimal
    await Deal.collection.updateOne({ _id: ids[0] }, { $set: { value: 20.75 } })
    const check = await migrateDealMoney({ mode: 'check' })
    expect(check.ok).toBe(false)
    expect(check.mismatched).toBe(1)
    const dry = await migrateDealMoney({ mode: 'dry' })
    expect(dry.repairs).toEqual([
      { id: String(ids[0]), orgId: String(ctx.org._id), value: 20.75, was: 1050, now: 2075 },
    ])
    expect((await Deal.collection.findOne({ _id: ids[0] })).valueMinor).toBe(1050) // dry run wrote nothing
    const applied = await migrateDealMoney({ mode: 'apply' })
    expect(applied.repairs).toHaveLength(1)
    expect(applied.ok).toBe(true)
    expect((await Deal.collection.findOne({ _id: ids[0] })).valueMinor).toBe(2075)
    expect(await counters(ctx)).toEqual(['new|USD|2|2500'])
    expect((await migrateDealMoney({ mode: 'check' })).ok).toBe(true)
  })
})

/** A small seeded generator, so a failure repeats. */
const prng = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296
  return seed / 4294967296
}

describe('apply, rollback, apply with edits by old and new code in between', () => {
  const STAGES = ['new', 'qualified']
  const expectedNew = async (ctx) => {
    const m = new Map()
    for (const d of await Deal.collection.find({ orgId: ctx.org._id }).toArray()) {
      const k = `${d.stageKey}|${d.currency}`
      const r = m.get(k) ?? { count: 0, minor: 0 }
      m.set(k, { count: r.count + 1, minor: r.minor + minorOrZero(d.value) })
    }
    return [...m].map(([k, r]) => `${k}|${r.count}|${r.minor}`).sort()
  }
  const expectedOld = async (ctx) => {
    const m = new Map()
    for (const d of await Deal.collection.find({ orgId: ctx.org._id }).toArray()) {
      const k = `${d.stageKey}|${d.currency}`
      const r = m.get(k) ?? { count: 0, value: 0 }
      m.set(k, { count: r.count + 1, value: r.value + d.value })
    }
    return m
  }
  const newInvariant = async (ctx, where) => {
    expect(await counters(ctx), `counters after ${where}`).toEqual(await expectedNew(ctx))
    const groups = await board(ctx)
    for (const s of groups) {
      const want = (await expectedNew(ctx))
        .filter((x) => x.startsWith(`${s.key}|`))
        .reduce((n, x) => n + Number(x.split('|')[3]), 0)
      expect(Math.round((s.totals[0]?.value ?? 0) * 100), `board ${s.key} after ${where}`).toBe(want)
    }
  }
  const oldInvariant = async (ctx, where) => {
    const want = await expectedOld(ctx)
    const rows = (await rawRows(ctx)).filter((r) => r.count !== 0)
    expect(rows.length, `rows after ${where}`).toBe(want.size)
    for (const r of rows) {
      const w = want.get(`${r.stageKey}|${r.currency}`)
      expect(r.count, `${where} ${r.stageKey}`).toBe(w.count)
      expect(Math.abs(r.value - w.value), `${where} ${r.stageKey} value ${r.value} vs ${w.value}`).toBeLessThan(1e-3)
      expect(r.valueMinor, `${where}: no integer after a rollback`).toBeUndefined()
    }
  }

  it.each([11, 22, 33, 44, 55])('seed %i', async (seed) => {
    const rnd = prng(seed)
    const pickValue = () =>
      [0, 0.1, 1.005, 12.345, 99.99, 679518137.93, 20_000_000_000, 10_000_000_000, 0.07][Math.floor(rnd() * 9)]
    const { ctx, ids } = await oldOrg(`Round ${seed}`, [])
    const live = ids
    // old-code writes (raw), each keeping the counter the way the previous code does
    const oldAdd = async () => {
      const v = pickValue()
      const st = STAGES[Math.floor(rnd() * 2)]
      live.push(await oldDeal(ctx, v, st))
      await oldInc(ctx, st, 'USD', 1, v)
    }
    const oldEdit = async () => {
      if (!live.length) return
      const id = live[Math.floor(rnd() * live.length)]
      const d = await Deal.collection.findOne({ _id: id })
      const v = pickValue()
      await Deal.collection.updateOne({ _id: id }, { $set: { value: v } })
      await oldInc(ctx, d.stageKey, 'USD', 0, v - d.value)
    }
    const oldDelete = async () => {
      if (!live.length) return
      const i = Math.floor(rnd() * live.length)
      const d = await Deal.collection.findOne({ _id: live[i] })
      await Deal.collection.deleteOne({ _id: live[i] })
      live.splice(i, 1)
      await oldInc(ctx, d.stageKey, 'USD', -1, -d.value)
    }
    // new-code writes, through the API
    const newAdd = async () => {
      const v = [0, 0.1, 12.34, 99.99, 679518137.93, 10_000_000_000][Math.floor(rnd() * 6)]
      const res = await request(app)
        .post('/api/v1/deals')
        .set(as(ctx))
        .send({ title: 'n', value: v, stageKey: STAGES[Math.floor(rnd() * 2)] })
      expect(res.status).toBe(201)
      live.push(new oid(res.body.data._id))
    }
    const newEdit = async () => {
      if (!live.length) return
      const id = live[Math.floor(rnd() * live.length)]
      const res = await request(app)
        .patch(`/api/v1/deals/${id}`)
        .set(as(ctx))
        .send({ value: [0.3, 5, 12.34][Math.floor(rnd() * 3)] })
      expect(res.status).toBe(200)
    }
    const newMove = async () => {
      if (!live.length) return
      const id = live[Math.floor(rnd() * live.length)]
      const res = await request(app)
        .patch(`/api/v1/deals/${id}/move-stage`)
        .set(as(ctx))
        .send({ stageKey: STAGES[Math.floor(rnd() * 2)] })
      expect(res.status).toBe(200)
    }
    const newDelete = async () => {
      if (!live.length) return
      const i = Math.floor(rnd() * live.length)
      expect((await request(app).delete(`/api/v1/deals/${live[i]}`).set(as(ctx))).status).toBe(200)
      live.splice(i, 1)
    }
    const run = async (ops, n) => {
      for (let i = 0; i < n; i += 1) await ops[Math.floor(rnd() * ops.length)]()
    }

    for (let i = 0; i < 6; i += 1) await oldAdd()
    await oldInvariant(ctx, 'seed')
    await run([oldAdd, oldEdit, oldDelete], 6) // the previous code, unmigrated
    await oldInvariant(ctx, 'old edits before apply')

    expect((await migrateDealMoney({ mode: 'apply' })).ok).toBe(true)
    await newInvariant(ctx, 'apply 1')
    await run([newAdd, newEdit, newMove, newDelete], 8)
    await newInvariant(ctx, 'new edits')

    await migrateDealMoney({ mode: 'rollback' })
    await oldInvariant(ctx, 'rollback 1')
    await run([oldAdd, oldEdit, oldDelete], 8)
    await oldInvariant(ctx, 'old edits after rollback')
    await migrateDealMoney({ mode: 'rollback' }) // twice is safe
    await oldInvariant(ctx, 'rollback 2')

    expect((await migrateDealMoney({ mode: 'apply' })).ok).toBe(true)
    await newInvariant(ctx, 'apply 2')
    // the previous code writes again while migrated: apply repairs it
    await run([oldEdit], 3)
    expect((await migrateDealMoney({ mode: 'apply' })).ok).toBe(true)
    await newInvariant(ctx, 'apply 3 after old edits on a migrated db')
  })
})
