// scripts/backfill-orphan-deals.js: a deal in a stage its org no longer has goes to the org's first open stage, reopened
// and logged; dry run by default; idempotent; deals in existing stages are never touched; an org with no open stage is skipped.
import mongoose from 'mongoose'
import { beforeAll, describe, expect, it } from 'vitest'

import { backfillOrphanDeals } from '../scripts/backfill-orphan-deals.js'
import Deal from '../src/models/Deal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import { seedOrg } from './helpers.js'

const oid = mongoose.Types.ObjectId
let ctx
let closedOnly

const raw = (org, title, extra) =>
  Deal.collection.insertOne({
    _id: new oid(),
    orgId: org._id,
    ownerId: new oid(),
    title,
    value: 1,
    currency: 'USD',
    ...extra,
  })
const stored = (title) => Deal.collection.findOne({ title })

beforeAll(async () => {
  ctx = await seedOrg('Orphans')
  await Organization.collection.updateOne(
    { _id: ctx.org._id },
    {
      $set: {
        pipelineStages: [
          { key: 'won', label: 'Won', order: 0, closes: 'won' },
          { key: 'lead', label: 'Lead', order: 1, closes: null },
          { key: 'qualified', label: 'Qualified', order: 2, closes: null },
          { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
        ],
      },
    },
  )
  await raw(ctx.org, 'orphan-open', { stageKey: 'gone', status: 'open' })
  await raw(ctx.org, 'orphan-closed', { stageKey: 'gone_too', status: 'won', closedAt: new Date(), wonLostReason: 'x' })
  await raw(ctx.org, 'fine', { stageKey: 'qualified', status: 'open' })
  closedOnly = await seedOrg('No open stage')
  await Organization.collection.updateOne(
    { _id: closedOnly.org._id },
    {
      $set: {
        pipelineStages: [
          { key: 'won', label: 'Won', order: 0, closes: 'won' },
          { key: 'lost', label: 'Lost', order: 1, closes: 'lost' },
        ],
      },
    },
  )
  await raw(closedOnly.org, 'stuck', { stageKey: 'gone', status: 'open' })
})

describe('backfill-orphan-deals', () => {
  it('a dry run reports and writes nothing', async () => {
    expect(await backfillOrphanDeals()).toMatchObject({ apply: false, orgs: 1, deals: 2, skipped: 1 })
    expect((await stored('orphan-open')).stageKey).toBe('gone')
  })

  it('--apply moves each orphan to the first open stage by order (not array position), reopens it and logs it', async () => {
    expect(await backfillOrphanDeals({ apply: true })).toMatchObject({ apply: true, orgs: 1, deals: 2 })
    expect(await stored('orphan-open')).toMatchObject({ stageKey: 'lead', status: 'open' })
    const closed = await stored('orphan-closed')
    expect(closed).toMatchObject({ stageKey: 'lead', status: 'open' })
    expect(closed.closedAt).toBeUndefined()
    expect(closed.wonLostReason).toBeUndefined()
    const log = await ActivityLog.findOne({ entityId: closed._id })
    expect(log).toMatchObject({ action: 'move-stage', entityType: 'deal' })
    expect(log.message).toMatch(/"gone_too" no longer exists/)
  })

  it('never touches a deal in an existing stage, and an org with no open stage is left alone', async () => {
    expect((await stored('fine')).stageKey).toBe('qualified')
    expect((await stored('stuck')).stageKey).toBe('gone')
  })

  it('running it again changes nothing', async () => {
    expect(await backfillOrphanDeals({ apply: true })).toMatchObject({ orgs: 0, deals: 0, skipped: 1 })
    expect(await ActivityLog.countDocuments({ orgId: ctx.org._id, action: 'move-stage' })).toBe(2)
  })
})
