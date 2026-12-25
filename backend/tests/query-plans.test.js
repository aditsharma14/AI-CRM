// Query plans of the five most-used reads, and of the AI job queue's claim and stats (bench/sde1-baseline.md): every MongoDB command each endpoint sends is captured
// from the driver's command events, explained, and checked on its winning plan's stages, never on timing. A few hundred documents per
// collection, in two orgs, so the planner's choice is the one it makes on real data.
import mongoose from 'mongoose'
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import { reconcileStageTotals } from '../scripts/reconcile-stage-totals.js'
import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import AiJob from '../src/models/AiJob.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import { ActivityLog, Log } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { claimNext, queueStats } from '../src/services/aiJobService.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'converted']
const STAGES = ['new', 'qualified', 'proposal', 'negotiation', 'won', 'lost']
const NAMES = ['Sharma', 'Patel', 'Iyer', 'Nair', 'Reddy', 'Gupta', 'Mehta', 'Joshi']
let ctx

async function seedRecords({ org, users }, leads, deals) {
  const orgId = org._id
  const owners = Object.values(users).map((u) => u._id)
  const day = 86_400_000
  const companies = await Company.insertMany(
    Array.from({ length: 30 }, (_, i) => ({ orgId, name: `Co ${i}`, ownerId: owners[i % owners.length] })),
  )
  await Lead.insertMany(
    Array.from({ length: leads }, (_, i) => ({
      orgId,
      name: `Lead ${NAMES[i % NAMES.length]} ${i}`,
      email: `lead${i}@plans.example`,
      status: STATUSES[i % STATUSES.length],
      score: i % 101,
      ownerId: owners[i % owners.length],
      companyId: companies[i % companies.length]._id,
      createdAt: new Date(Date.UTC(2026, 0, 1) + (i % 97) * day),
    })),
  )
  await Deal.insertMany(
    Array.from({ length: deals }, (_, i) => {
      const stageKey = STAGES[i % STAGES.length]
      const closed = stageKey === 'won' || stageKey === 'lost'
      return {
        orgId,
        title: `Deal ${i}`,
        value: 1000 * (1 + (i % 50)),
        currency: ['INR', 'USD', 'EUR'][i % 3],
        stageKey,
        status: closed ? stageKey : 'open',
        ...(closed ? { closedAt: new Date(Date.UTC(2026, 3, 1) + (i % 60) * day) } : {}),
        ownerId: owners[i % owners.length],
        companyId: companies[i % companies.length]._id,
        createdAt: new Date(Date.UTC(2026, 0, 1) + (i % 89) * day),
      }
    }),
  )
  await ActivityLog.insertMany(
    Array.from({ length: 200 }, (_, i) => ({
      orgId,
      userId: owners[i % owners.length],
      action: 'update',
      entityType: 'lead',
      message: `Updated lead ${i}`,
    })),
  )
}

beforeAll(async () => {
  ctx = await seedOrg('Plans')
  await seedRecords(ctx, 600, 300)
  await seedRecords(await seedOrg('Neighbour'), 300, 150)
  // The planner can only choose indexes that exist: build every model's now, not in the background.
  for (const model of [Organization, User, Company, Contact, Lead, Deal, Activity, Log, DealStageTotal])
    await model.syncIndexes()
  // The deals above were inserted straight, so the counters the board reads are built from them, as an upgrade would.
  await reconcileStageTotals({ apply: true })
  await Organization.updateMany({}, { $set: { dealMoneyReady: true } }) // the money migration is part of a migrated database
})

/** A plan tree as one line, outermost stage first: "LIMIT > FETCH > IXSCAN {orgId_1_status_1}". */
function stages(plan) {
  const out = []
  for (let node = plan; node; node = node.inputStage) {
    out.push(`${node.stage}${node.indexName ? ` {${node.indexName}}` : ''}`)
    if (node.inputStages) out.push(`[${node.inputStages.map(stages).join(' | ')}]`)
  }
  return out.join(' > ')
}

const KEYS = ['find', 'filter', 'sort', 'skip', 'limit', 'projection', 'aggregate', 'pipeline']

/**
 * Every command `run` sends, as the driver sent it. Not the server's profiler: that writes its entries on a best-effort
 * basis, and one lost entry made "both deal sums" see one query in CI. A command event is raised in this process for
 * each command, so none can be missing when the request has returned.
 */
async function captureCommands(run) {
  const client = mongoose.connection.getClient()
  const commands = []
  const onStarted = (event) => commands.push(event.command)
  client.on('commandStarted', onStarted)
  try {
    await run()
  } finally {
    client.off('commandStarted', onStarted)
  }
  return commands
}

/** Every find and aggregate one GET sends, explained: [{ collection, kind, plan, docsExamined, returned }]. */
async function plansFor(path) {
  const db = mongoose.connection.db
  let res
  const entries = await captureCommands(async () => {
    res = await request(app).get(`${api}${path}`).set(bearer(ctx.tokens.owner))
  })
  expect(res.status, JSON.stringify(res.body.error)).toBe(200)

  const plans = []
  for (const command of entries) {
    if ((!command.find && !command.aggregate) || /^system\./.test(command.find ?? command.aggregate)) continue
    const plain = Object.fromEntries(KEYS.filter((k) => k in command).map((k) => [k, command[k]]))
    if (plain.aggregate) plain.cursor = {}
    const explain = await db.command({ explain: plain, verbosity: 'executionStats' })
    const cursor = explain.stages?.[0]?.$cursor ?? explain
    const winning = cursor.queryPlanner.winningPlan
    plans.push({
      collection: plain.find ?? plain.aggregate,
      kind: plain.find ? 'find' : 'aggregate',
      plan: stages(winning.queryPlan ?? winning),
      docsExamined: cursor.executionStats.totalDocsExamined,
      returned: cursor.executionStats.nReturned,
    })
  }
  return plans
}

const onlyOn = (plans, collection) => plans.filter((p) => p.collection === collection)
// A blocking SORT stage means every match is read and sorted in memory. SORT_MERGE (a merge of sorted scans) is fine.
const sortsInMemory = (plan) => /(^|> )SORT( |$)/.test(plan)

const LISTS = [
  ['lead list, default sort', '/leads?limit=20', 'leads'],
  ['lead list, status filter', '/leads?limit=20&status=qualified', 'leads'],
  ['deal list', '/deals?limit=20&sort=-createdAt', 'deals'],
]

describe('query plans of the five most-used reads', () => {
  it.each(LISTS)(
    '%s: an index scan in sort order that reads only the page, no in-memory sort',
    async (_, path, coll) => {
      const plans = await plansFor(path)
      for (const { plan } of plans) expect(plan).not.toContain('COLLSCAN')
      const [list, ...others] = onlyOn(plans, coll)
      expect(others, 'one query on the list collection: no count of every match').toEqual([])
      expect(list.plan).toContain('IXSCAN')
      expect(sortsInMemory(list.plan), list.plan).toBe(false)
      expect(list.docsExamined, list.plan).toBeLessThanOrEqual(21) // the page, plus one to know there is more
    },
  )

  it.each(LISTS)(
    '%s, page 2 (after a cursor): starts at the cursor, reads the page plus its ties',
    async (_, path, coll) => {
      const first = await request(app).get(`${api}${path}`).set(bearer(ctx.tokens.owner))
      const plans = await plansFor(`${path}&cursor=${first.body.meta.nextCursor}`)
      const [list, ...others] = onlyOn(plans, coll)
      expect(others).toEqual([])
      expect(list.plan).not.toContain('COLLSCAN')
      expect(sortsInMemory(list.plan), list.plan).toBe(false)
      // The scan starts at the cursor's sort value, so page 1's rows tied with it are read again and dropped by the _id
      // tie-break; nothing before them is. (Skip/limit would read all of page 1, and page n would read n pages.)
      const model = coll === 'leads' ? Lead : Deal
      const last = first.body.data.at(-1)
      const ties = await model.countDocuments({
        orgId: ctx.org._id,
        createdAt: last.createdAt,
        _id: { $gte: last._id },
      })
      expect(list.docsExamined, list.plan).toBeLessThanOrEqual(21 + ties)
    },
  )

  it('lead search: the org-prefixed text index (only this org’s leads are examined), no collection scan', async () => {
    const plans = await plansFor('/leads?limit=20&q=sharma')
    for (const { plan } of plans) expect(plan).not.toContain('COLLSCAN')
    const [search, ...others] = onlyOn(plans, 'leads')
    expect(others).toEqual([])
    expect(search.plan).toContain('TEXT_MATCH {orgId_1_name_text_email_text}')
  })

  it('the search palette: contacts and companies use their org-prefixed text indexes too', async () => {
    const plans = await plansFor('/search?q=sharma')
    for (const { plan } of plans) expect(plan).not.toContain('COLLSCAN')
    expect(onlyOn(plans, 'leads')[0].plan).toContain('{orgId_1_name_text_email_text}')
    expect(onlyOn(plans, 'contacts')[0].plan).toContain('{orgId_1_name_text_email_text}')
    expect(onlyOn(plans, 'companies')[0].plan).toContain('{orgId_1_name_text}')
  })

  it('dashboard overview: no collection scans; the deal sums and lead counts read only the index', async () => {
    const plans = await plansFor('/dashboard/overview')
    for (const { plan } of plans) expect(plan).not.toContain('COLLSCAN')
    const aggregates = [...onlyOn(plans, 'deals'), ...onlyOn(plans, 'leads')]
    expect(aggregates.length).toBeGreaterThan(0)
    for (const { plan, docsExamined } of aggregates) {
      expect(docsExamined, plan).toBe(0) // covered: answered from the index alone
    }
  })

  it('dashboard overview: the per-stage sums are the counter rows, and the open sum reads only the {status, currency, valueMinor} index', async () => {
    const plans = await plansFor('/dashboard/overview')
    const deals = onlyOn(plans, 'deals')
    expect(deals, 'one aggregation over the deals: the open pipeline').toHaveLength(1)
    const [open] = deals
    expect(open.plan).toContain('{orgId_1_status_1_currency_1_valueMinor_1}')
    expect(open.plan).not.toContain('FETCH')
    expect(open.docsExamined, open.plan).toBe(0) // totalDocsExamined 0: no deal document is read
    const [stageTotals, ...more] = onlyOn(plans, 'dealstagetotals')
    expect(more).toEqual([])
    expect(stageTotals.plan).toContain('{orgId_1_stageKey_1_currency_1}')
  })

  describe('GET /deals/board', () => {
    const CARDS = '{orgId_1_stageKey_1_createdAt_-1__id_-1}'
    const OWNER_CARDS = '{orgId_1_ownerId_1_stageKey_1_createdAt_-1__id_-1}'

    it('whole org: the totals are one read of the org’s counter rows on the unique {orgId, stageKey, currency} index, not a walk over the deals', async () => {
      const plans = await plansFor('/deals/board')
      for (const { plan } of plans) expect(plan).not.toContain('COLLSCAN')
      expect(onlyOn(plans, 'deals').filter((p) => p.kind === 'aggregate')).toEqual([])
      const [totals, ...more] = onlyOn(plans, 'dealstagetotals')
      expect(more, 'one read for every stage').toEqual([])
      expect(totals.plan).toContain('{orgId_1_stageKey_1_currency_1}')
    })

    it('whole org: each stage’s 20 cards are an index scan in card order on {orgId, stageKey, createdAt, _id}: no sort, only the cards read', async () => {
      const cards = onlyOn(await plansFor('/deals/board'), 'deals').filter((p) => p.kind === 'find')
      expect(cards).toHaveLength(6) // one per stage of the default pipeline
      for (const { plan, docsExamined } of cards) {
        expect(plan).toContain(`IXSCAN ${CARDS}`)
        expect(sortsInMemory(plan), plan).toBe(false)
        expect(docsExamined, plan).toBeLessThanOrEqual(20)
      }
    })

    it('one owner: the cards use {orgId, ownerId, stageKey, createdAt, _id} the same way, and nothing scans the collection', async () => {
      const plans = await plansFor(`/deals/board?ownerId=${ctx.users.owner._id}`)
      for (const { plan } of plans) expect(plan).not.toContain('COLLSCAN')
      const cards = onlyOn(plans, 'deals').filter((p) => p.kind === 'find')
      expect(cards).toHaveLength(6)
      for (const { plan, docsExamined } of cards) {
        expect(plan).toContain(`IXSCAN ${OWNER_CARDS}`)
        expect(sortsInMemory(plan), plan).toBe(false)
        expect(docsExamined, plan).toBeLessThanOrEqual(20)
      }
      const [totals] = onlyOn(plans, 'deals').filter((p) => p.kind === 'aggregate')
      expect(totals.plan).toMatch(/{orgId_1_ownerId_1[_}]/) // an owner-prefixed index; the deals are fetched for their value
    })
  })

  it('dashboard overview: lead counts are one bounded COUNT_SCAN per status, not a walk over every lead', async () => {
    const plans = onlyOn(await plansFor('/dashboard/overview'), 'leads')
    expect(plans.length).toBeGreaterThan(0)
    for (const { plan } of plans) expect(plan).toMatch(/COUNT_SCAN \{orgId_1_status_1/)
  })
})

describe('query plans of the AI job queue', () => {
  // A queue that has run a while: mostly finished jobs, some queued, some running (a few with an expired lease), in
  // two orgs, created in no particular order.
  beforeAll(async () => {
    const orgs = [ctx.org._id, new mongoose.Types.ObjectId()]
    const now = Date.now()
    const states = ['done', 'done', 'done', 'failed', 'queued', 'running']
    await AiJob.insertMany(
      Array.from({ length: 600 }, (_, i) => {
        const state = states[i % states.length]
        return {
          orgId: orgs[i % 2],
          leadId: new mongoose.Types.ObjectId(),
          key: `key-${i}`,
          state,
          attempts: state === 'queued' ? 0 : 1,
          ...(state === 'running'
            ? { lockedBy: 'w', lockedUntil: new Date(now + (i % 4 === 0 ? -1000 : 60_000)) }
            : {}),
          createdAt: new Date(now - ((i * 7919) % 600) * 1000),
        }
      }),
    )
    await AiJob.syncIndexes()
  })

  /** Every command `run` sends to aijobs, explained: [{ op, plan, docsExamined }]. */
  async function queuePlans(run) {
    const db = mongoose.connection.db
    const commands = await captureCommands(run)
    const entries = commands.filter((c) => (c.find ?? c.aggregate ?? c.findAndModify) === 'aijobs')
    const out = []
    for (const command of entries) {
      let explain
      if (command.findAndModify) {
        const { findAndModify, query, sort, update, new: returnNew } = command
        explain = { findAndModify, query, sort, update, new: returnNew }
      } else if (command.find) {
        explain = Object.fromEntries(KEYS.filter((k) => k in command).map((k) => [k, command[k]]))
      } else if (command.aggregate) {
        explain = { aggregate: command.aggregate, pipeline: command.pipeline, cursor: {} }
      } else continue
      const result = await db.command({ explain, verbosity: 'executionStats' })
      const cursor = result.stages?.[0]?.$cursor ?? result
      const winning = cursor.queryPlanner.winningPlan
      out.push({
        op: Object.keys(explain)[0],
        plan: stages(winning.queryPlan ?? winning),
        docsExamined: cursor.executionStats.totalDocsExamined,
      })
    }
    return out
  }

  it('the claim: the oldest claimable job through the index, in createdAt order, no collection scan or sort', async () => {
    let claimed
    const plans = await queuePlans(async () => {
      claimed = await claimNext('plan-worker', { leaseMs: 30_000 })
    })
    const claims = plans.filter((p) => p.op === 'findAndModify')
    expect(claims, JSON.stringify(plans)).toHaveLength(1)
    const [{ plan, docsExamined }] = claims
    expect(plan).not.toContain('COLLSCAN')
    expect(plan).toContain('IXSCAN {state_1_createdAt_1_lockedUntil_1}')
    expect(sortsInMemory(plan), plan).toBe(false)
    // The head of the queue, plus the running jobs ahead of it whose lease still holds (one per busy worker): read
    // and passed over. Not every queued job. (The explain runs after the claim, so the job just claimed is one of them.)
    const passedOver = await AiJob.countDocuments({
      state: 'running',
      lockedUntil: { $gte: claimed.startedAt },
      createdAt: { $lte: claimed.createdAt },
    })
    expect(docsExamined, plan).toBeLessThanOrEqual(passedOver + 2)
    // FIFO: nothing claimable is older than what was claimed.
    const older = await AiJob.countDocuments({
      createdAt: { $lt: claimed.createdAt },
      attempts: { $lt: 2 },
      $or: [{ state: 'queued' }, { state: 'running', lockedUntil: { $lt: claimed.startedAt } }],
    })
    expect(older).toBe(0)
  })

  it("queue stats: the org's queued count and its oldest job through the org-prefixed index", async () => {
    const plans = await queuePlans(() =>
      queueStats({ id: String(ctx.users.owner._id), orgId: String(ctx.org._id), role: 'owner' }),
    )
    expect(plans.length).toBeGreaterThan(0)
    for (const { plan } of plans) {
      expect(plan).not.toContain('COLLSCAN')
      expect(sortsInMemory(plan), plan).toBe(false)
      expect(plan).toContain('{orgId_1_state_1_createdAt_1}')
    }
  })
})
