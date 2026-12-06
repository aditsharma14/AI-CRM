// scripts/backfill-deal-currency.js: gives each deal without a currency its org's currency (USD for an org from before
// orgs had one), dry run by default, idempotent, and never touches a deal that already has one.
import mongoose from 'mongoose'
import { beforeAll, describe, expect, it } from 'vitest'

import { backfillDealCurrency } from '../scripts/backfill-deal-currency.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import { seedOrg } from './helpers.js'

let inr
let legacy
const oid = mongoose.Types.ObjectId

/** A deal written straight to the collection, as an old database has it: no currency field at all. */
const bare = (org, title, extra = {}) =>
  Deal.collection.insertOne({
    _id: new oid(),
    orgId: org._id,
    ownerId: new oid(),
    title,
    value: 10,
    stageKey: 'new',
    ...extra,
  })
const currencyOf = async (title) => (await Deal.collection.findOne({ title }))?.currency

beforeAll(async () => {
  inr = await seedOrg('Backfill INR')
  await Organization.updateOne({ _id: inr.org._id }, { currency: 'INR' })
  legacy = await seedOrg('Backfill legacy')
  // An org from before orgs had a currency: the field isn't stored at all.
  await Organization.collection.updateOne({ _id: legacy.org._id }, { $unset: { currency: '' } })
  await Promise.all([
    bare(inr.org, 'inr bare'),
    bare(inr.org, 'inr null', { currency: null }),
    bare(inr.org, 'inr keeps', { currency: 'EUR' }),
    bare(legacy.org, 'legacy bare'),
  ])
})

describe('backfill-deal-currency', () => {
  it('is a dry run by default: it counts and writes nothing', async () => {
    const report = await backfillDealCurrency()
    expect(report).toMatchObject({ apply: false })
    expect(report.deals).toBeGreaterThanOrEqual(3)
    expect(report.orgs).toBeGreaterThanOrEqual(2)
    expect(await currencyOf('inr bare')).toBeUndefined()
  })

  it('--apply sets the org currency on a missing or null one, USD for an org with none, and keeps the rest', async () => {
    await backfillDealCurrency({ apply: true })
    expect(await currencyOf('inr bare')).toBe('INR')
    expect(await currencyOf('inr null')).toBe('INR')
    expect(await currencyOf('legacy bare')).toBe('USD')
    expect(await currencyOf('inr keeps')).toBe('EUR')
  })

  it('a second run finds nothing to do', async () => {
    expect(await backfillDealCurrency({ apply: true })).toMatchObject({ orgs: 0, deals: 0 })
  })
})
