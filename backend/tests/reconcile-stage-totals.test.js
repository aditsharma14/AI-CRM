// scripts/reconcile-stage-totals.js rebuilds the counters from the deals (dry run by default, idempotent, per org), and the
// two backfills keep the counters in step with the deals they change.
import mongoose from 'mongoose'
import { describe, expect, it } from 'vitest'

import { backfillDealCurrency } from '../scripts/backfill-deal-currency.js'
import { backfillOrphanDeals } from '../scripts/backfill-orphan-deals.js'
import { reconcileStageTotals } from '../scripts/reconcile-stage-totals.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import Organization from '../src/models/Organization.js'
import { seedOrg } from './helpers.js'

const oid = mongoose.Types.ObjectId
const rows = async (org) =>
  (await DealStageTotal.find({ orgId: org._id }).lean())
    .filter((r) => r.count || r.valueMinor)
    .map((r) => `${r.stageKey}|${r.currency}|${r.count}|${r.valueMinor}`)
    .sort()
const rawDeal = (org, stageKey, value, currency = 'USD') =>
  Deal.collection.insertOne({
    _id: new oid(),
    orgId: org._id,
    ownerId: new oid(),
    title: 'D',
    stageKey,
    value,
    valueMinor: Math.round(value * 100),
    currency,
  })

describe('reconcile-stage-totals', () => {
  it('a dry run reports a drifted org and writes nothing', async () => {
    const { org } = await seedOrg('Reconcile dry')
    await rawDeal(org, 'new', 5)
    const result = await reconcileStageTotals()
    expect(result.drifted).toBeGreaterThanOrEqual(1)
    expect(await rows(org)).toEqual([])
  })

  it('--apply builds missing rows, fixes wrong ones and deletes rows no deal backs; a second run changes nothing', async () => {
    const { org } = await seedOrg('Reconcile apply')
    await rawDeal(org, 'new', 5)
    await rawDeal(org, 'new', 7)
    await rawDeal(org, 'won', 3, 'INR')
    await DealStageTotal.create({ orgId: org._id, stageKey: 'new', currency: 'USD', count: 9, valueMinor: 9900 })
    await DealStageTotal.create({ orgId: org._id, stageKey: 'ghost', currency: 'USD', count: 1, valueMinor: 100 })
    await reconcileStageTotals({ apply: true })
    expect(await rows(org)).toEqual(['new|USD|2|1200', 'won|INR|1|300'])
    expect((await reconcileStageTotals({ apply: true })).drifted).toBe(0)
  })

  it('an org with no deals and no rows is not counted as drifted', async () => {
    const { org } = await seedOrg('Reconcile empty')
    await reconcileStageTotals({ apply: true })
    expect(await rows(org)).toEqual([])
  })
})

describe('the backfills keep the counters in step', () => {
  it('backfill-deal-currency moves the counted deals from the null currency to the org currency', async () => {
    const { org } = await seedOrg('Backfill currency')
    await Organization.collection.updateOne({ _id: org._id }, { $set: { currency: 'EUR' } })
    await rawDeal(org, 'new', 10, null)
    await rawDeal(org, 'new', 5, null)
    await reconcileStageTotals({ apply: true })
    expect(await rows(org)).toEqual(['new|null|2|1500'])
    await backfillDealCurrency({ apply: true })
    expect(await rows(org)).toEqual(['new|EUR|2|1500'])
    expect((await reconcileStageTotals()).drifted).toBe(0)
  })

  it('backfill-orphan-deals moves the counted deals from the missing stage to the first open one', async () => {
    const { org } = await seedOrg('Backfill orphan')
    await Organization.collection.updateOne(
      { _id: org._id },
      { $set: { pipelineStages: [{ key: 'lead', label: 'Lead', order: 0, closes: null }] } },
    )
    await rawDeal(org, 'gone', 40)
    await rawDeal(org, 'lead', 2)
    await reconcileStageTotals({ apply: true })
    expect(await rows(org)).toEqual(['gone|USD|1|4000', 'lead|USD|1|200'])
    await backfillOrphanDeals({ apply: true })
    expect(await rows(org)).toEqual(['lead|USD|2|4200'])
  })
})
