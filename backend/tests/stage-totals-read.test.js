// What the board and the dashboard read: the counters of the caller's own org, only once the org is marked ready, with
// a negative counter logged and left out. Written for the stage 7 mutation survivors of stageTotalsService.js.
import mongoose from 'mongoose'
import { describe, expect, it, vi } from 'vitest'

import { logger } from '../src/config/logger.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import Organization from '../src/models/Organization.js'
import { applyDeltas, dealMoneyReady, groupDeals, stageGroups } from '../src/services/stageTotalsService.js'
import { stageDrift } from '../src/telemetry/metrics.js'
import { seedOrg } from './helpers.js'

const setFlags = (orgId, flags) => Organization.updateOne({ _id: orgId }, { $set: flags })
const row = (orgId, stageKey, count, valueMinor, currency = 'USD') =>
  DealStageTotal.create({ orgId, stageKey, currency, count, valueMinor })

describe('dealMoneyReady', () => {
  it('is false until the org is migrated, true after, and false for an org that does not exist', async () => {
    const { org } = await seedOrg('Money flag')
    await setFlags(org._id, { dealMoneyReady: false })
    expect(await dealMoneyReady(org._id)).toBe(false)
    await setFlags(org._id, { dealMoneyReady: true })
    expect(await dealMoneyReady(org._id)).toBe(true)
    expect(await dealMoneyReady(new mongoose.Types.ObjectId())).toBe(false)
  })
})

describe('stageGroups', () => {
  it('reads the counters of its own org only, as groups', async () => {
    const mine = (await seedOrg('Counters mine')).org
    const other = (await seedOrg('Counters other')).org
    await setFlags(mine._id, { stageTotalsReady: true, dealMoneyReady: true })
    await row(mine._id, 'new', 2, 1234)
    await row(other._id, 'new', 9, 999900)
    await row(other._id, 'demo', 4, 400)
    expect(await stageGroups(mine._id)).toEqual([
      { _id: { stageKey: 'new', currency: 'USD' }, count: 2, valueMinor: 1234, value: 12.34 },
    ])
  })

  it('leaves out an empty counter and logs a negative one with its org, stage and currency', async () => {
    const { org } = await seedOrg('Drift')
    await setFlags(org._id, { stageTotalsReady: true, dealMoneyReady: true })
    await row(org._id, 'ok', 3, 300)
    await row(org._id, 'empty', 0, 0)
    await row(org._id, 'negcount', -1, 0)
    await row(org._id, 'negvalue', 2, -50)
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const drift = vi.spyOn(stageDrift, 'inc')
    try {
      const groups = await stageGroups(org._id)
      expect(groups.map((g) => g._id.stageKey).sort()).toEqual(['negvalue', 'ok'])
      const logged = warn.mock.calls.filter(([, msg]) => String(msg).includes('negative deal stage counter'))
      expect(drift).toHaveBeenCalledTimes(2)
      expect(logged.map(([fields]) => fields.stageKey).sort()).toEqual(['negcount', 'negvalue'])
      expect(logged[0][0]).toMatchObject({ orgId: String(org._id), currency: 'USD' })
    } finally {
      warn.mockRestore()
    }
  })

  it.each([
    ['counters not ready', { stageTotalsReady: false, dealMoneyReady: true }],
    ['money not migrated', { stageTotalsReady: true, dealMoneyReady: false }],
    ['neither', { stageTotalsReady: false, dealMoneyReady: false }],
  ])('groups the deals themselves when %s, whatever the counters say', async (_name, flags) => {
    const { org, users } = await seedOrg('Not ready')
    await setFlags(org._id, flags)
    await row(org._id, 'new', 50, 5000000)
    await Deal.create({
      orgId: org._id,
      ownerId: users.owner._id,
      title: 'D',
      stageKey: 'new',
      value: 10,
      valueMinor: 1000,
      currency: 'USD',
    })
    const groups = await stageGroups(org._id)
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ _id: { stageKey: 'new', currency: 'USD' }, count: 1 })
  })

  it('answers for an org that does not exist with no groups', async () => {
    expect(await stageGroups(new mongoose.Types.ObjectId())).toEqual([])
  })
})

describe('groupDeals', () => {
  it('sees a deal written inside an open transaction only through that transaction', async () => {
    const { org, users } = await seedOrg('Group session')
    await Deal.db.transaction(async (session) => {
      await Deal.create(
        [
          {
            orgId: org._id,
            ownerId: users.owner._id,
            title: 'In flight',
            stageKey: 'new',
            value: 5,
            valueMinor: 500,
            currency: 'USD',
          },
        ],
        { session },
      )
      expect(await groupDeals(org._id, session)).toHaveLength(1)
      expect(await groupDeals(org._id)).toHaveLength(0)
    })
  })
})

describe('applyDeltas', () => {
  it('writes a counter for any delta that is not nothing, and none for one that is', async () => {
    const { org } = await seedOrg('Deltas')
    await applyDeltas(org._id, [{ stageKey: 'zero', currency: 'USD', count: 0, valueMinor: 0 }], undefined)
    await applyDeltas(org._id, [{ stageKey: 'count', currency: 'USD', count: 1, valueMinor: 0 }], undefined)
    await applyDeltas(org._id, [{ stageKey: 'value', currency: 'USD', count: 0, valueMinor: 7 }], undefined)
    await applyDeltas(org._id, [], undefined)
    const keys = (await DealStageTotal.find({ orgId: org._id })).map((r) => r.stageKey).sort()
    expect(keys).toEqual(['count', 'value'])
  })
})
