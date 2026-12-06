// Dashboard money is per currency: nothing is converted (there are no exchange rates), so each total is one
// { currency, value } entry per currency, and a single-currency org gets one entry that holds today's number.
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import { bearer, seedOrg } from './helpers.js'

let mixed
let single
let other

const day = (month, d) => new Date(Date.UTC(2026, month - 1, d))
const deal = (ctx, title, currency, value, stageKey, status = 'open', closedAt) =>
  Deal.create({ orgId: ctx.org._id, ownerId: ctx.users.owner._id, title, currency, value, stageKey, status, closedAt })
const get = (ctx, path) => request(app).get(`/api/v1${path}`).set(bearer(ctx.tokens.owner))

beforeAll(async () => {
  mixed = await seedOrg('Mixed currency')
  await Organization.updateOne({ _id: mixed.org._id }, { currency: 'INR' })
  await Promise.all([
    deal(mixed, 'a', 'INR', 1000, 'new'),
    deal(mixed, 'b', 'USD', 50, 'new'),
    deal(mixed, 'c', 'USD', 25, 'new'),
    deal(mixed, 'd', 'EUR', 10, 'qualified'),
    deal(mixed, 'e', 'INR', 500, 'won', 'won', day(3, 10)),
    deal(mixed, 'f', 'USD', 100, 'won', 'won', day(3, 20)),
    deal(mixed, 'g', 'USD', 40, 'lost', 'lost', day(3, 5)),
    deal(mixed, 'h', 'INR', 700, 'won', 'won', day(4, 2)),
  ])

  single = await seedOrg('Single currency')
  await Promise.all([
    deal(single, 'a', 'USD', 100, 'new'),
    deal(single, 'b', 'USD', 50, 'new'),
    deal(single, 'c', 'USD', 300, 'proposal'),
    deal(single, 'd', 'USD', 1000, 'won', 'won', day(1, 15)),
  ])

  other = await seedOrg('Other currency org')
  await deal(other, 'theirs', 'JPY', 9_999_999, 'new')
})

describe('GET /dashboard/overview, mixed currencies', () => {
  it('sums each currency on its own, never together', async () => {
    const { dealsByStage, openPipelineTotals } = (await get(mixed, '/dashboard/overview')).body.data

    expect(dealsByStage).toHaveLength(4)
    expect(dealsByStage).toEqual(
      expect.arrayContaining([
        {
          stageKey: 'new',
          count: 3,
          totals: [
            { currency: 'INR', value: 1000 },
            { currency: 'USD', value: 75 },
          ],
        },
        { stageKey: 'qualified', count: 1, totals: [{ currency: 'EUR', value: 10 }] },
        {
          stageKey: 'won',
          count: 3,
          totals: [
            { currency: 'INR', value: 1200 },
            { currency: 'USD', value: 100 },
          ],
        },
        { stageKey: 'lost', count: 1, totals: [{ currency: 'USD', value: 40 }] },
      ]),
    )
    // Open deals only (new + qualified), sorted by currency code.
    expect(openPipelineTotals).toEqual([
      { currency: 'EUR', value: 10 },
      { currency: 'INR', value: 1000 },
      { currency: 'USD', value: 75 },
    ])
  })

  it('has no flat value left to misread', async () => {
    const data = (await get(mixed, '/dashboard/overview')).body.data
    expect(data).not.toHaveProperty('openPipelineValue')
    for (const row of data.dealsByStage) expect(row).not.toHaveProperty('value')
  })
})

describe('GET /dashboard/reports, mixed currencies', () => {
  it('splits each month and status by currency', async () => {
    const { wonLostByMonth, won, lost } = (await get(mixed, '/dashboard/reports')).body.data
    expect({ won, lost }).toEqual({ won: 3, lost: 1 })
    expect(wonLostByMonth).toEqual([
      { _id: { year: 2026, month: 3, status: 'lost' }, count: 1, totals: [{ currency: 'USD', value: 40 }] },
      {
        _id: { year: 2026, month: 3, status: 'won' },
        count: 2,
        totals: [
          { currency: 'INR', value: 500 },
          { currency: 'USD', value: 100 },
        ],
      },
      { _id: { year: 2026, month: 4, status: 'won' }, count: 1, totals: [{ currency: 'INR', value: 700 }] },
    ])
  })
})

describe('a single-currency org', () => {
  it('gets one entry per total, holding the same numbers as before', async () => {
    const { dealsByStage, openPipelineTotals } = (await get(single, '/dashboard/overview')).body.data
    expect(openPipelineTotals).toEqual([{ currency: 'USD', value: 450 }])
    expect(dealsByStage).toEqual(
      expect.arrayContaining([
        { stageKey: 'new', count: 2, totals: [{ currency: 'USD', value: 150 }] },
        { stageKey: 'proposal', count: 1, totals: [{ currency: 'USD', value: 300 }] },
        { stageKey: 'won', count: 1, totals: [{ currency: 'USD', value: 1000 }] },
      ]),
    )
    const reports = (await get(single, '/dashboard/reports')).body.data
    expect(reports.wonLostByMonth).toEqual([
      { _id: { year: 2026, month: 1, status: 'won' }, count: 1, totals: [{ currency: 'USD', value: 1000 }] },
    ])
  })

  it('an org with no deals has no totals', async () => {
    const empty = await seedOrg('No deals')
    const { dealsByStage, openPipelineTotals } = (await get(empty, '/dashboard/overview')).body.data
    expect({ dealsByStage, openPipelineTotals }).toEqual({ dealsByStage: [], openPipelineTotals: [] })
  })
})

describe('isolation', () => {
  it("never adds another org's deals, or its currency, to a total", async () => {
    for (const ctx of [mixed, single]) {
      const { openPipelineTotals } = (await get(ctx, '/dashboard/overview')).body.data
      expect(openPipelineTotals.map((t) => t.currency)).not.toContain('JPY')
    }
    expect((await get(other, '/dashboard/overview')).body.data.openPipelineTotals).toEqual([
      { currency: 'JPY', value: 9_999_999 },
    ])
  })
})

describe('a deal must carry its currency', () => {
  it('is rejected without one, so every total has a currency to group on', async () => {
    await expect(
      Deal.create({
        orgId: mixed.org._id,
        ownerId: mixed.users.owner._id,
        title: 'No currency',
        value: 1,
        stageKey: 'new',
      }),
    ).rejects.toThrow(/currency/)
  })
})
