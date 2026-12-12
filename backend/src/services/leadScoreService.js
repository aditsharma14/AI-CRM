// @ts-check
// Lead win-probability scores. A lead write queues one debounced job; a worker builds the features from the lead as it
// is then (counts, ages and buckets: no name, email, phone or free text, and nothing the outcome writes, such as the
// lead's status), asks the AI service, and stores the answer on the lead.
//
// THE SCORE WRITE IS A DERIVED-FIELD WRITE, not a change of the lead (ADR 0027, conventions "Derived fields"): it
// bumps no version and no updatedAt, writes no audit entry, queues no outbox event (no webhook), no search-index job
// and no score job. That is also what stops a loop: scoring a lead never causes the lead to be scored again.
import mongoose from 'mongoose'

import { env } from '../config/index.js'
import Activity from '../models/Activity.js'
import { Company, Lead } from '../models/CRM.js'
import LeadScoreJob from '../models/LeadScoreJob.js'
import Note from '../models/Note.js'
import { contextFromTraceparent, currentTraceparent, orgLabel, withSpan } from '../telemetry/tracing.js'
import * as aiProxy from './aiProxyService.js'

/** @typedef {import('./aiBriefService.js').Log} Log */
/** @typedef {import('../models/LeadScoreJob.js').LeadScoreJobRecord & { _id: mongoose.Types.ObjectId }} ScoreJob */

export const SCORE_MAX_ATTEMPTS = 3
export const SCORE_RETRY_BACKOFF_MS = 10_000
const DAY_MS = 86_400_000
/** Statuses worth scoring: a converted or unqualified lead has had its outcome. */
const OPEN_STATUSES = ['new', 'contacted', 'qualified']
const SIZE_RANK = /** @type {Record<string, number>} */ ({
  '1-10': 1,
  '11-50': 2,
  '51-200': 3,
  '201-1000': 4,
  '1000+': 5,
})

/**
 * The lead's free-text `source` as one of a few buckets, so no text leaves Express.
 * @param {unknown} source
 * @returns {'referral' | 'inbound' | 'event' | 'outbound' | 'other'}
 */
export function sourceBucket(source) {
  const s = typeof source === 'string' ? source.toLowerCase() : ''
  if (/referr|partner|word of mouth|customer/.test(s)) return 'referral'
  if (/event|webinar|conference|trade ?show|expo|meetup/.test(s)) return 'event'
  if (/cold|outbound|outreach|linkedin|prospect|list/.test(s)) return 'outbound'
  if (/web|site|form|inbound|organic|search|ads?\b|indiamart|email|signup|demo/.test(s)) return 'inbound'
  return 'other'
}

/**
 * Everything the model may see about a lead, as it is now. This list is the whole feature surface: a test pins it, and
 * the AI service refuses any field it doesn't know (and the loader refuses a model that uses an outcome column).
 * @param {string | mongoose.Types.ObjectId} orgId
 * @param {string | mongoose.Types.ObjectId} leadId
 * @param {Date} [now]
 * @returns {Promise<{ source: string, hasCompany: boolean, companySize: number, ageDays: number, activities: number, doneActivities: number, notes: number, daysSinceTouch: number } | null>}
 *   Null when the lead is gone.
 */
export async function featuresFor(orgId, leadId, now = new Date()) {
  const lead = await Lead.findOne({ _id: leadId, orgId }).select('source companyId createdAt').lean()
  if (!lead) return null
  const link = { orgId, 'linkedTo.entityType': /** @type {const} */ ('lead'), 'linkedTo.entityId': leadId }
  const noteLink = { orgId, entityType: /** @type {const} */ ('lead'), entityId: leadId }
  const [company, activities, doneActivities, notes, lastActivity, lastNote] = await Promise.all([
    lead.companyId ? Company.findOne({ _id: lead.companyId, orgId }).select('size').lean() : null,
    Activity.countDocuments(link),
    Activity.countDocuments({ ...link, status: 'done' }),
    Note.countDocuments(noteLink),
    Activity.findOne(link).sort({ createdAt: -1 }).select('createdAt').lean(),
    Note.findOne(noteLink).sort({ createdAt: -1 }).select('createdAt').lean(),
  ])
  const created = new Date(lead.createdAt ?? now).getTime()
  const touches = [lastActivity?.createdAt, lastNote?.createdAt, lead.createdAt]
    .filter(Boolean)
    .map((d) => new Date(/** @type {Date} */ (d)).getTime())
  const days = (/** @type {number} */ from) => Math.max(0, Math.floor((now.getTime() - from) / DAY_MS))
  return {
    source: sourceBucket(lead.source),
    hasCompany: Boolean(company),
    companySize: company?.size ? (SIZE_RANK[company.size] ?? 0) : 0,
    ageDays: days(created),
    activities,
    doneActivities,
    notes,
    daysSinceTouch: days(Math.max(...touches)),
  }
}

/**
 * Queues a score for a lead, in the write's transaction. A job already waiting for this lead is reused: it reads the lead
 * when it runs, so it covers this write too (that is the debounce: `runAfter` is now + SCORE_DEBOUNCE_MS). Does nothing
 * while AI is off.
 * @param {string | mongoose.Types.ObjectId} orgId
 * @param {string | mongoose.Types.ObjectId} leadId
 * @param {{ session?: import('mongoose').ClientSession, delayMs?: number }} [options]
 * @returns {Promise<void>}
 */
export async function enqueueScore(orgId, leadId, { session, delayMs = env.scoreDebounceMs } = {}) {
  if (!env.aiEnabled) return
  const traceparent = currentTraceparent()
  await LeadScoreJob.updateOne(
    { orgId, leadId, state: 'queued' },
    {
      $setOnInsert: {
        attempts: 0,
        runAfter: new Date(Date.now() + delayMs),
        createdAt: new Date(),
        ...(traceparent ? { traceparent } : {}),
      },
    },
    { upsert: true, session },
  )
}

/**
 * Takes the oldest due job whose lead has no other job running (the unique index on running jobs is the guard), or a
 * running one whose lease ran out.
 * @param {string} workerId
 * @param {{ leaseMs?: number }} [options]
 * @returns {Promise<ScoreJob | null>}
 */
export async function claimNextScore(workerId, { leaseMs = env.aiJobLeaseMs } = {}) {
  /** @type {mongoose.Types.ObjectId[]} */
  const skipped = []
  // Ends when no due job is left that has not been skipped: every pass skips one more, so it is finite.
  for (;;) {
    const now = new Date()
    /** @type {import('mongoose').QueryFilter<any>} */
    const due = {
      _id: { $nin: skipped },
      $or: [
        { state: 'queued', runAfter: { $lte: now } },
        { state: 'running', lockedUntil: { $lt: now } },
      ],
      attempts: { $lt: SCORE_MAX_ATTEMPTS },
    }
    const next = await LeadScoreJob.findOne(due).sort({ createdAt: 1 }).select('_id').lean()
    if (!next) return null
    try {
      const job = await LeadScoreJob.findOneAndUpdate(
        { ...due, _id: next._id },
        {
          $set: { state: 'running', lockedBy: workerId, lockedUntil: new Date(now.getTime() + leaseMs) },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after' },
      ).lean()
      if (job) return /** @type {ScoreJob} */ (job)
    } catch (err) {
      if (/** @type {{ code?: number }} */ (err).code !== 11000) throw err
    }
    skipped.push(next._id)
  }
}

/**
 * Stores a score on a lead as a derived field: no version, no updatedAt, no log, no outbox event, no other job.
 * @param {string | mongoose.Types.ObjectId} orgId
 * @param {string | mongoose.Types.ObjectId} leadId
 * @param {import('../schemas/score.js').ScoreResponse} score
 * @returns {Promise<boolean>} Whether the lead still existed.
 */
async function storeScore(orgId, leadId, score) {
  const res = await Lead.updateOne(
    { _id: leadId, orgId },
    {
      $set: {
        prediction: {
          probability: score.probability,
          reasons: score.reasons,
          model: score.model,
          scoredAt: new Date(),
        },
      },
    },
    { timestamps: false },
  )
  return res.matchedCount > 0
}

/**
 * @param {ScoreJob} job
 * @param {{ workerId: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<'done' | 'skipped' | 'requeued' | 'failed' | 'lost'>}
 */
async function runScoreJobBody(job, { workerId, leaseMs = env.aiJobLeaseMs, log }) {
  const mine = { _id: job._id, lockedBy: workerId, state: /** @type {const} */ ('running') }
  const finish = { state: 'done', finishedAt: new Date(), lockedBy: null, lockedUntil: null }
  try {
    const lead = await Lead.findOne({ _id: job.leadId, orgId: job.orgId }).select('status').lean()
    /** @type {'done' | 'skipped'} */
    let outcome = 'skipped'
    if (lead && OPEN_STATUSES.includes(lead.status ?? '')) {
      const features = await featuresFor(job.orgId, job.leadId)
      if (features) {
        const score = await aiProxy.scoreLead(features, AbortSignal.timeout(Math.floor(leaseMs * 0.8)))
        outcome = (await storeScore(job.orgId, job.leadId, score)) ? 'done' : 'skipped'
      }
    }
    const res = await LeadScoreJob.updateOne(mine, { $set: finish })
    log.info({ event: 'lead_score_job', jobId: String(job._id), outcome }, 'lead score job')
    return res.matchedCount === 0 ? 'lost' : outcome
  } catch (err) {
    const retry = job.attempts < SCORE_MAX_ATTEMPTS
    const message = err instanceof Error ? err.message : 'failed'
    const res = await LeadScoreJob.updateOne(
      mine,
      retry
        ? {
            $set: {
              state: 'queued',
              runAfter: new Date(Date.now() + SCORE_RETRY_BACKOFF_MS * job.attempts),
              lockedBy: null,
              lockedUntil: null,
              error: message,
            },
          }
        : { $set: { state: 'failed', finishedAt: new Date(), lockedBy: null, lockedUntil: null, error: message } },
    ).catch(
      // A newer queued job for this lead exists: this retry is redundant.
      () => LeadScoreJob.updateOne(mine, { $set: { ...finish, error: message } }),
    )
    log.warn(
      { event: 'lead_score_job', jobId: String(job._id), outcome: retry ? 'requeued' : 'failed' },
      'lead score job',
    )
    return res.matchedCount === 0 ? 'lost' : retry ? 'requeued' : 'failed'
  }
}

/**
 * runScoreJobBody inside a span that continues the trace of the write that queued the job.
 * @param {ScoreJob} job
 * @param {{ workerId: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<'done' | 'skipped' | 'requeued' | 'failed' | 'lost'>}
 */
export function runScoreJob(job, options) {
  return withSpan(
    'ai.job.score',
    { 'nimbus.org': orgLabel(job.orgId) },
    async (span) => {
      const outcome = await runScoreJobBody(job, options)
      span.setAttribute('nimbus.outcome', outcome)
      return outcome
    },
    contextFromTraceparent(/** @type {{ traceparent?: string }} */ (job).traceparent),
  )
}

/**
 * Runs score jobs until none is due (tests and the batch script).
 * @param {{ workerId?: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<number>}
 */
export async function drainScores({ workerId = 'drain', leaseMs = env.aiJobLeaseMs, log }) {
  let ran = 0
  for (;;) {
    const job = await claimNextScore(workerId, { leaseMs })
    if (!job) return ran
    await runScoreJob(job, { workerId, leaseMs, log })
    ran += 1
  }
}

/**
 * The batch ("nightly"): queues a score for every open lead not scored within `olderThanMs` (all of them when 0), so
 * leads whose counts moved since (an activity, a note, a day passing) are refreshed. Idempotent: a waiting job is
 * reused. Runs in the worker every SCORE_BATCH_INTERVAL_MS and from scripts/rescore-leads.js.
 * @param {{ apply: boolean, orgId?: string, olderThanMs?: number }} options
 * @returns {Promise<number>} Leads that are (or would be) queued.
 */
export async function scoreStaleLeads({ apply, orgId, olderThanMs = env.scoreBatchIntervalMs }) {
  const cutoff = new Date(Date.now() - olderThanMs)
  /** @type {import('mongoose').QueryFilter<any>} */
  const filter = {
    status: { $in: OPEN_STATUSES },
    ...(orgId ? { orgId } : {}),
    ...(olderThanMs > 0
      ? { $or: [{ prediction: { $exists: false } }, { 'prediction.scoredAt': { $lt: cutoff } }] }
      : {}),
  }
  let n = 0
  for await (const row of Lead.find(filter).select('_id orgId').lean().cursor()) {
    n += 1
    if (apply) await enqueueScore(row.orgId, row._id, { delayMs: 0 })
  }
  return n
}

let lastBatchAt = 0
/**
 * Called on an idle worker tick: when SCORE_BATCH_INTERVAL_MS has passed since this process last did, queues the stale
 * leads. Several workers may each do it; the single-flight queue makes that harmless. 0 turns it off.
 * @param {Log} log
 * @param {number} [now]
 * @returns {Promise<number | null>} Leads queued, or null when it was not time (or AI is off).
 */
export async function maybeQueueScoreBatch(log, now = Date.now()) {
  if (!env.aiEnabled || env.scoreBatchIntervalMs === 0 || now - lastBatchAt < env.scoreBatchIntervalMs) return null
  lastBatchAt = now
  const queued = await scoreStaleLeads({ apply: true })
  log.info({ event: 'lead_score_batch', queued }, 'lead score batch')
  return queued
}

/**
 * Forgets when the batch last ran (tests).
 * @returns {void}
 */
export function resetScoreBatch() {
  lastBatchAt = 0
}
