// Lead win-probability scores: a lead write queues one debounced job; the worker sends counts, ages and buckets only
// (never the outcome, never personal data), stores the answer as a DERIVED field (no version, no audit entry, no outbox
// event, no index job, no new score job, so no loop), and a failing AI service never loses or corrupts a lead.
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { scoreStaleLeads } from '../scripts/rescore-leads.js'
import app from '../src/app.js'
import { env } from '../src/config/index.js'
import Activity from '../src/models/Activity.js'
import { Company, Lead } from '../src/models/CRM.js'
import LeadScoreJob from '../src/models/LeadScoreJob.js'
import { ActivityLog } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import OutboxEvent from '../src/models/OutboxEvent.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { startWorker } from '../src/services/aiJobService.js'
import {
  claimNextScore,
  drainScores,
  featuresFor,
  maybeQueueScoreBatch,
  resetScoreBatch,
  runScoreJob,
  SCORE_MAX_ATTEMPTS,
  sourceBucket,
} from '../src/services/leadScoreService.js'
import { startAiStub } from './aiStub.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const quiet = { info: () => {}, warn: () => {}, error: () => {} }
let ctx, other, stub, saved
const as = (c, role = 'owner') => bearer(c.tokens[role])
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const newLead = async (c = ctx, body = { name: 'Scored lead', source: 'Referral from Dana' }) => {
  const res = await request(app).post(`${api}/leads`).set(as(c)).send(body)
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  return res.body.data._id
}
const jobs = (filter = {}) => LeadScoreJob.find(filter).lean()
/** Makes the queued job due now (the debounce is a delay, not a state). */
const dueNow = () => LeadScoreJob.updateMany({ state: 'queued' }, { $set: { runAfter: new Date(0) } })
const counts = async () => ({
  logs: await ActivityLog.countDocuments({}),
  outbox: await OutboxEvent.countDocuments({}),
  index: await RagIndexJob.countDocuments({}),
})

beforeAll(async () => {
  ctx = await seedOrg('Score')
  other = await seedOrg('Score other')
  stub = await startAiStub()
  saved = { ...env }
  await LeadScoreJob.syncIndexes()
})

beforeEach(async () => {
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: 'test-ai-internal-token-0123',
    aiTimeoutMs: 5000,
    scoreDebounceMs: 30_000,
  })
  Object.assign(stub.state, { scoreBodies: [], scoreStatus: 200, scoreReply: null })
  await LeadScoreJob.deleteMany({})
  resetScoreBatch()
})

afterEach(() => Object.assign(env, saved))
afterAll(() => new Promise((resolve) => stub.server.close(resolve)))

describe('queueing', () => {
  it('a new lead queues one score job that waits out the debounce', async () => {
    const before = Date.now()
    const id = await newLead()
    const [job] = await jobs({ leadId: id })
    expect(job).toMatchObject({ state: 'queued', orgId: ctx.org._id, attempts: 0 })
    expect(job.runAfter.getTime()).toBeGreaterThanOrEqual(before + 29_000)
    expect(await claimNextScore('w')).toBeNull() // not due yet
  })

  it('a burst of edits shares the one waiting job', async () => {
    const id = await newLead()
    for (const name of ['One', 'Two', 'Three']) {
      expect((await request(app).patch(`${api}/leads/${id}`).set(as(ctx)).send({ name })).status).toBe(200)
    }
    expect(await jobs({ leadId: id })).toHaveLength(1)
  })

  it('queues nothing while AI is off, and nothing for a deleted lead', async () => {
    env.aiEnabled = false
    await newLead()
    expect(await jobs()).toHaveLength(0)
    env.aiEnabled = true
    const id = await newLead()
    await LeadScoreJob.deleteMany({})
    expect((await request(app).delete(`${api}/leads/${id}`).set(as(ctx))).status).toBe(200)
    expect(await jobs()).toHaveLength(0)
  })

  it('a request cannot write the prediction itself', async () => {
    const forged = { probability: 1, reasons: [], model: 'x', scoredAt: new Date().toISOString() }
    const res = await request(app).post(`${api}/leads`).set(as(ctx)).send({ name: 'Forger', prediction: forged })
    expect(res.status).toBe(201)
    expect(res.body.data.prediction).toBeUndefined()
    const id = res.body.data._id
    await request(app).patch(`${api}/leads/${id}`).set(as(ctx)).send({ prediction: forged })
    expect((await Lead.findById(id).lean()).prediction).toBeUndefined()
  })
})

describe('the features', () => {
  it('are counts, ages and buckets only: this is the whole list', async () => {
    const company = await Company.create({
      orgId: ctx.org._id,
      name: 'Acme',
      size: '51-200',
      ownerId: ctx.users.owner._id,
    })
    const id = await newLead(ctx, {
      name: 'Ann Private',
      email: 'ann@secret.test',
      phone: '+14155550123',
      source: 'webinar',
      companyId: String(company._id),
    })
    await Note.create({
      orgId: ctx.org._id,
      entityType: 'lead',
      entityId: id,
      body: 'private words',
      authorId: ctx.users.owner._id,
    })
    await Activity.create([
      {
        orgId: ctx.org._id,
        type: 'task',
        title: 'Call',
        assigneeId: ctx.users.owner._id,
        linkedTo: { entityType: 'lead', entityId: id },
        status: 'done',
      },
      {
        orgId: ctx.org._id,
        type: 'task',
        title: 'Email',
        assigneeId: ctx.users.owner._id,
        linkedTo: { entityType: 'lead', entityId: id },
      },
    ])
    const features = await featuresFor(ctx.org._id, id)
    expect(features).toEqual({
      source: 'event',
      hasCompany: true,
      companySize: 3,
      ageDays: 0,
      activities: 2,
      doneActivities: 1,
      notes: 1,
      daysSinceTouch: 0,
    })
    const text = JSON.stringify(features)
    for (const secret of ['Ann', 'secret.test', '4155550123', 'private', 'Acme', String(id)]) {
      expect(text).not.toContain(secret)
    }
  })

  it('never include anything the outcome writes: changing the status changes no feature', async () => {
    const id = await newLead()
    const at = new Date('2030-01-01')
    const before = await featuresFor(ctx.org._id, id, at)
    await Lead.updateOne({ _id: id }, { $set: { status: 'qualified' } })
    expect(await featuresFor(ctx.org._id, id, at)).toEqual(before)
    await Lead.updateOne({ _id: id }, { $set: { status: 'converted', convertedAt: new Date() } })
    expect(await featuresFor(ctx.org._id, id, at)).toEqual(before)
    const forbidden = /status|stage|closed|convert|won|lost/i
    expect(Object.keys(before).filter((k) => forbidden.test(k))).toEqual([])
  })

  it('count only this lead in this org, and age with time', async () => {
    const id = await newLead()
    const otherId = await newLead(other)
    await Note.create({
      orgId: other.org._id,
      entityType: 'lead',
      entityId: id,
      body: 'x',
      authorId: other.users.owner._id,
    })
    const later = new Date(Date.now() + 10 * 86_400_000)
    expect(await featuresFor(ctx.org._id, id, later)).toMatchObject({ notes: 0, ageDays: 10, daysSinceTouch: 10 })
    expect(await featuresFor(ctx.org._id, otherId)).toBeNull() // another org's lead is simply not there
  })

  it('buckets the free-text source', () => {
    expect(
      ['Customer referral', 'Webinar Q3', 'Cold list', 'IndiaMART', 'Trade show', '', undefined, 'Hallway'].map(
        sourceBucket,
      ),
    ).toEqual(['referral', 'event', 'outbound', 'inbound', 'event', 'other', 'other', 'other'])
  })
})

describe('running a job', () => {
  it('stores the score and reasons on the lead as a derived field: no version, no log, no event, no job', async () => {
    const id = await newLead()
    await dueNow()
    const lead = await Lead.findById(id).lean()
    const baseline = await counts()
    expect(await drainScores({ log: quiet })).toBe(1)

    const scored = await Lead.findById(id).lean()
    expect(scored.prediction).toMatchObject({ probability: 0.72, model: 'lead-score-v1' })
    expect(scored.prediction.reasons).toHaveLength(2)
    expect(scored.prediction.scoredAt).toBeInstanceOf(Date)
    // Not a change of the lead:
    expect(scored.version).toBe(lead.version)
    expect(scored.updatedAt).toEqual(lead.updatedAt)
    expect(await counts()).toEqual(baseline) // no audit entry, no webhook event, no search-index job
    // ...and not a reason to score again: nothing queued, a second drain finds nothing.
    expect(await jobs({ state: 'queued' })).toHaveLength(0)
    expect(await drainScores({ log: quiet })).toBe(0)
    expect(stub.state.scoreBodies).toHaveLength(1)
  })

  it('sends exactly the feature fields and nothing else', async () => {
    const id = await newLead(ctx, { name: 'Ann Private', email: 'ann@secret.test', source: 'referral' })
    await dueNow()
    await drainScores({ log: quiet })
    expect(Object.keys(stub.state.scoreBodies[0]).sort()).toEqual(
      [
        'activities',
        'ageDays',
        'companySize',
        'daysSinceTouch',
        'doneActivities',
        'hasCompany',
        'notes',
        'source',
      ].sort(),
    )
    expect(JSON.stringify(stub.state.scoreBodies)).not.toMatch(/Ann|secret|referral from|orgId|_id/)
    expect(JSON.stringify(stub.state.scoreBodies)).not.toContain(String(id))
  })

  it('a lead write after a score queues a fresh job (the score is not a lead write, a real edit is)', async () => {
    const id = await newLead()
    await dueNow()
    await drainScores({ log: quiet })
    await request(app).patch(`${api}/leads/${id}`).set(as(ctx)).send({ source: 'event' })
    expect(await jobs({ state: 'queued' })).toHaveLength(1)
  })

  it('the lead API returns the prediction to the people who can read the lead', async () => {
    const id = await newLead()
    await dueNow()
    await drainScores({ log: quiet })
    const res = await request(app).get(`${api}/leads/${id}`).set(as(ctx, 'member'))
    expect(res.body.data.prediction).toMatchObject({ probability: 0.72, model: 'lead-score-v1' })
    expect(res.body.data.prediction.reasons[0]).toEqual({
      feature: 'source_referral',
      label: 'Came from a referral',
      direction: 'up',
    })
    expect((await request(app).get(`${api}/leads/${id}`).set(as(other))).status).toBe(404)
  })

  it('skips a converted lead, a lead that is gone, and another org', async () => {
    const converted = await newLead()
    const gone = await newLead()
    await Lead.updateOne({ _id: converted }, { $set: { status: 'converted' } })
    await Lead.deleteOne({ _id: gone })
    await dueNow()
    expect(await drainScores({ log: quiet })).toBe(2)
    expect(stub.state.scoreBodies).toHaveLength(0)
    expect((await Lead.findById(converted).lean()).prediction).toBeUndefined()
    // A job whose orgId does not own the lead scores nothing and stores nothing.
    const id = await newLead()
    await LeadScoreJob.deleteMany({})
    await LeadScoreJob.create({ orgId: other.org._id, leadId: id })
    expect(await drainScores({ log: quiet })).toBe(1)
    expect((await Lead.findById(id).lean()).prediction).toBeUndefined()
  })
})

describe('when the AI service fails', () => {
  it('retries with a backoff, then gives up, and the lead is untouched', async () => {
    const id = await newLead()
    stub.state.scoreStatus = 503
    for (let attempt = 1; attempt <= SCORE_MAX_ATTEMPTS; attempt++) {
      await dueNow()
      const job = await claimNextScore('w')
      expect(job.attempts).toBe(attempt)
      const outcome = await runScoreJob(job, { workerId: 'w', log: quiet })
      expect(outcome).toBe(attempt < SCORE_MAX_ATTEMPTS ? 'requeued' : 'failed')
    }
    const [job] = await jobs({ leadId: id })
    expect(job).toMatchObject({ state: 'failed' })
    expect((await Lead.findById(id).lean()).prediction).toBeUndefined()
    expect(await claimNextScore('w')).toBeNull()
  })

  it('refuses an answer that is not a score (out of range, wrong shape)', async () => {
    const id = await newLead()
    for (const bad of [{ probability: 1.5, reasons: [], model: 'm', sha256: 'a'.repeat(64) }, { hello: 'x' }]) {
      stub.state.scoreReply = bad
      await dueNow()
      const job = await claimNextScore('w')
      expect(await runScoreJob(job, { workerId: 'w', log: quiet })).toBe('requeued')
    }
    expect((await Lead.findById(id).lean()).prediction).toBeUndefined()
  })

  it('a lost lease does not overwrite another worker: only the claimant finishes the job', async () => {
    await newLead()
    await dueNow()
    const job = await claimNextScore('w1')
    await LeadScoreJob.updateOne({ _id: job._id }, { $set: { lockedBy: 'w2' } })
    expect(await runScoreJob(job, { workerId: 'w1', log: quiet })).toBe('lost')
  })

  it('a claim that hits a running job for the same lead moves on, and any other claim error is thrown', async () => {
    const id = await newLead()
    await dueNow()
    await LeadScoreJob.create({
      orgId: ctx.org._id,
      leadId: id,
      state: 'running',
      lockedBy: 'w0',
      lockedUntil: new Date(Date.now() + 60_000),
    })
    expect(await claimNextScore('w1')).toBeNull() // the queued one would duplicate the running one: left for later
    const original = LeadScoreJob.findOneAndUpdate
    LeadScoreJob.findOneAndUpdate = () => ({ lean: () => Promise.reject(new Error('disk on fire')) })
    try {
      await LeadScoreJob.deleteMany({ state: 'running' })
      await dueNow()
      await expect(claimNextScore('w1')).rejects.toThrow('disk on fire')
    } finally {
      LeadScoreJob.findOneAndUpdate = original
    }
  })

  it('a retry that collides with a newer queued job for the lead ends instead of failing', async () => {
    const id = await newLead()
    stub.state.scoreStatus = 503
    await dueNow()
    const job = await claimNextScore('w')
    // While it runs a write queues the next job for this lead; the retry would be a second queued job.
    await LeadScoreJob.create({
      orgId: ctx.org._id,
      leadId: id,
      state: 'queued',
      runAfter: new Date(Date.now() + 30_000),
    })
    expect(await runScoreJob(job, { workerId: 'w', log: quiet })).toBe('requeued')
    expect((await LeadScoreJob.findById(job._id).lean()).state).toBe('done')
  })

  it('two workers never run one lead at once', async () => {
    await newLead()
    await dueNow()
    const [a, b] = await Promise.all([claimNextScore('w1'), claimNextScore('w2')])
    expect([a, b].filter(Boolean)).toHaveLength(1)
  })
})

describe('the batch and the worker', () => {
  it('queues open leads that were never scored or are stale, and only on apply', async () => {
    const batch = await seedOrg('Batch')
    const fresh = await newLead(batch)
    const stale = await newLead(batch)
    const done = await newLead(batch)
    const scope = String(batch.org._id)
    await LeadScoreJob.deleteMany({})
    const now = new Date()
    await Lead.updateOne(
      { _id: fresh },
      { $set: { prediction: { probability: 0.5, reasons: [], model: 'm', scoredAt: now } } },
    )
    await Lead.updateOne(
      { _id: stale },
      {
        $set: {
          prediction: { probability: 0.5, reasons: [], model: 'm', scoredAt: new Date(Date.now() - 2 * 86_400_000) },
        },
      },
    )
    await Lead.updateOne({ _id: done }, { $set: { status: 'converted' } })
    expect(await scoreStaleLeads({ apply: false, orgId: scope, olderThanMs: 86_400_000 })).toBe(1)
    expect(await jobs()).toHaveLength(0)
    expect(await scoreStaleLeads({ apply: true, orgId: scope, olderThanMs: 86_400_000 })).toBe(1)
    expect((await jobs()).map((j) => String(j.leadId))).toEqual([String(stale)])
    // Idempotent, and due at once (the batch is not debounced).
    await scoreStaleLeads({ apply: true, orgId: scope, olderThanMs: 86_400_000 })
    expect(await jobs()).toHaveLength(1)
    expect(await claimNextScore('w')).not.toBeNull()
    // One org only:
    const solo = await seedOrg('Solo')
    await newLead(solo)
    await LeadScoreJob.deleteMany({})
    expect(await scoreStaleLeads({ apply: false, orgId: String(solo.org._id), olderThanMs: 0 })).toBe(1)
  })

  it('the batch runs on an idle worker once per interval, and not when off', async () => {
    await newLead()
    await LeadScoreJob.deleteMany({})
    env.scoreBatchIntervalMs = 0
    expect(await maybeQueueScoreBatch(quiet)).toBeNull()
    env.scoreBatchIntervalMs = 60_000
    const t = Date.now() + 1_000_000
    expect(await maybeQueueScoreBatch(quiet, t)).toBeGreaterThanOrEqual(1)
    expect(await maybeQueueScoreBatch(quiet, t + 1000)).toBeNull() // not yet time again
    expect(await maybeQueueScoreBatch(quiet, t + 61_000)).not.toBeNull()
    env.aiEnabled = false
    resetScoreBatch()
    expect(await maybeQueueScoreBatch(quiet, t)).toBeNull()
  })

  it('the worker process scores a lead on its own', async () => {
    env.scoreDebounceMs = 0
    env.aiWorkerPollMs = 20
    env.scoreBatchIntervalMs = 0
    const id = await newLead()
    const worker = startWorker({ log: quiet, pollMs: 20 })
    try {
      for (let i = 0; i < 100 && !(await Lead.findById(id).lean()).prediction; i++) await wait(30)
    } finally {
      await worker.stop()
    }
    expect((await Lead.findById(id).lean()).prediction).toMatchObject({ model: 'lead-score-v1' })
  })
})
