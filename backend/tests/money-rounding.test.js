// A deal not yet migrated is summed from its decimal value by MINOR_OF_DEAL, and stored by toMinor after the migration:
// the two must round every amount the same way, exact halves included (Mongo's $round goes to the even neighbour, Math.round up).
import mongoose from 'mongoose'
import { describe, expect, it } from 'vitest'

import Deal from '../src/models/Deal.js'
import { MINOR_OF_DEAL, storableMinor } from '../src/utils/money.js'

const amounts = () => {
  let seed = 20261225
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296
  const out = [
    0.125,
    0.375,
    0.625,
    0.875,
    2.125,
    2.375,
    1.005,
    0.005,
    0.015,
    0.025,
    0.035,
    1e9 + 0.125,
    4.35,
    0.49999999999999994,
  ]
  while (out.length < 1000) out.push(Math.round(rnd() * 1e9 * 1000) / 1000) // up to 3 decimals
  return out
}

describe('MINOR_OF_DEAL and storableMinor round alike', () => {
  it('on 1,000 amounts, exact halves included', async () => {
    const values = amounts()
    const orgId = new mongoose.Types.ObjectId()
    await Deal.collection.insertMany(
      values.map((value, i) => ({ _id: new mongoose.Types.ObjectId(), orgId, title: String(i), value })),
    )
    const rows = await Deal.aggregate([{ $match: { orgId } }, { $project: { value: 1, m: MINOR_OF_DEAL } }])
    expect(rows).toHaveLength(1000)
    const wrong = rows
      .filter((r) => r.m !== storableMinor(r.value))
      .map((r) => `${r.value}: ${r.m} vs ${storableMinor(r.value)}`)
    expect(wrong).toEqual([])
    expect(rows.find((r) => r.value === 0.125).m).toBe(13)
  })
})
