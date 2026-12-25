// scripts/migrate-deal-money.js: a dry run that lists every deal outside the rule and writes nothing, an apply that is
// idempotent and rebuilds the counters, a check, and a way back.
import mongoose from 'mongoose'
import { describe, expect, it } from 'vitest'

import { classify, migrateDealMoney } from '../scripts/migrate-deal-money.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import { seedOrg } from './helpers.js'

const oid = mongoose.Types.ObjectId
const legacy = (org, title, value) =>
  Deal.collection.insertOne({
    _id: new oid(),
    orgId: org._id,
    ownerId: new oid(),
    title,
    stageKey: 'new',
    status: 'open',
    currency: 'USD',
    value,
  })

describe('classify', () => {
  it('says what is stored and what is outside the rule', () => {
    expect(classify(12.34)).toEqual({ minor: 1234, problem: null })
    expect(classify(679518137.93)).toEqual({ minor: 67951813793, problem: null })
    expect(classify(1.005).problem).toMatch(/more than 2 decimals/)
    expect(classify(20_000_000_000)).toMatchObject({ minor: 2e12, problem: expect.stringMatching(/above the maximum/) })
    expect(classify(1e300)).toEqual({ minor: null, problem: 'too large to store exactly' })
    expect(classify(-5)).toEqual({ minor: null, problem: 'negative' })
    expect(classify('7')).toEqual({ minor: null, problem: 'not a number' })
  })
})

describe('migrate-deal-money', () => {
  async function legacyOrg() {
    const { org } = await seedOrg('Migrate')
    for (const [t, v] of [
      ['ok a', 12.34],
      ['ok b', 0.1],
      ['ok c', 0.2],
      ['three decimals', 1.005],
      ['above the maximum', 20_000_000_000],
      ['unusable', 1e300],
    ])
      await legacy(org, t, v)
    return org
  }
  const minors = async (org) =>
    (await Deal.collection.find({ orgId: org._id }).sort({ title: 1 }).toArray()).map((d) => d.valueMinor)

  it('a dry run lists every deal outside the rule and writes nothing', async () => {
    const org = await legacyOrg()
    const r = await migrateDealMoney()
    const mine = r.outsideRule.filter((o) => o.orgId === String(org._id))
    expect(mine.map((o) => o.problem).sort()).toEqual([
      'above the maximum of 10 billion',
      'more than 2 decimals (rounded to the nearest unit)',
      'too large to store exactly',
    ])
    expect(r.migrated).toBe(0)
    expect((await minors(org)).every((m) => m === undefined)).toBe(true)
  })

  it('apply stores integers, never changes a decimal value, rebuilds the counters, and is idempotent', async () => {
    const org = await legacyOrg()
    const before = (await Deal.find({ orgId: org._id }).sort({ title: 1 }).lean()).map((d) => d.value)
    await migrateDealMoney({ mode: 'apply' })
    const byTitle = Object.fromEntries(
      (await Deal.collection.find({ orgId: org._id }).toArray()).map((d) => [d.title, d.valueMinor]),
    )
    expect(byTitle).toMatchObject({
      'ok a': 1234,
      'ok b': 10,
      'ok c': 20,
      'three decimals': 100,
      'above the maximum': 2e12,
    })
    expect(byTitle.unusable).toBeUndefined()
    expect((await Deal.find({ orgId: org._id }).sort({ title: 1 }).lean()).map((d) => d.value)).toEqual(before)
    const rows = await DealStageTotal.find({ orgId: org._id }).lean()
    expect(rows).toHaveLength(1)
    expect(rows[0].valueMinor).toBe(1234 + 10 + 20 + 100 + 2e12)
    expect((await migrateDealMoney({ mode: 'apply' })).migrated).toBe(0)
  })

  it('check fails while a deal cannot be stored, and passes for a clean org', async () => {
    await legacyOrg()
    const r = await migrateDealMoney({ mode: 'check' })
    expect(r.ok).toBe(false) // the 1e300 deal has no integer
    await Deal.collection.deleteMany({ value: 1e300 })
    expect((await migrateDealMoney({ mode: 'apply' })).ok).toBe(true)
    expect((await migrateDealMoney({ mode: 'check' })).ok).toBe(true)
  })

  it('rollback gives the counters their decimal value back and removes valueMinor from the deals', async () => {
    const org = await legacyOrg()
    await Deal.collection.deleteMany({ value: 1e300 })
    await migrateDealMoney({ mode: 'apply' })
    await migrateDealMoney({ mode: 'rollback' })
    expect((await minors(org)).every((m) => m === undefined)).toBe(true)
    const [row] = await DealStageTotal.collection.find({ orgId: org._id }).toArray()
    // rebuilt from the deals' decimals (the previous code's sum), so 1.005 counts as 1.005
    expect(row.value).toBeCloseTo(12.34 + 0.1 + 0.2 + 1.005 + 20_000_000_000, 3)
    expect(row.valueMinor).toBeUndefined()
  })
})
