// @ts-check
// The AI lead brief: load the lead and its history (org-scoped), build the minimal bundle, answer from the cache or
// queue a job (one active job per org and key), enforce the limits, and, in the worker, call the AI service and
// re-check grounding. What leaves the API for the AI service is listed in docs/ai.md; this file is where that list
// is enforced. Nothing here is kept in process memory: the limits, the queue and the cache are in MongoDB.

import { env } from '../config/index.js'
import AiBrief from '../models/AiBrief.js'
import AiCall, { WINDOW_MS } from '../models/AiCall.js'
import AiJob, { ACTIVE_STATES } from '../models/AiJob.js'
import { Lead } from '../models/CRM.js'
import { scopeFor } from '../policies/ownership.js'
import { scopedPopulate } from '../policies/references.js'
import { currentTraceparent } from '../telemetry/tracing.js'
import { isDemoActor } from '../utils/demo.js'
import { notFound } from '../utils/http.js'
import { buildBundle, cacheKey } from './aiBriefBundle.js'
import * as aiProxy from './aiProxyService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('../schemas/ai.js').LeadBrief} LeadBrief */
/**
 * req.log, or the worker's logger.
 * @typedef {{ info: (obj: Record<string, unknown>, msg?: string) => void, warn: (obj: Record<string, unknown>, msg?: string) => void, error: (obj: Record<string, unknown>, msg?: string) => void }} Log
 */

export const ORG_CALLS_PER_HOUR = 20
export const REFRESHES_PER_LEAD_PER_HOUR = 5

/**
 * Clears the cached AI service info (tests). The limits, the queue and the cache are in MongoDB.
 * @returns {void}
 */
export function resetAiBriefState() {
  aiProxy.resetInfoCache()
}

/**
 * @param {Date | undefined} oldest The oldest call still in the window.
 * @param {Date} now
 * @returns {number} Whole minutes until it leaves the window (at least 1).
 */
const minutesLeft = (oldest, now) =>
  Math.max(1, Math.ceil(((oldest ?? now).getTime() + WINDOW_MS - now.getTime()) / 60_000))

/**
 * Counts one AI call against the org's hourly limit (and, for a refresh, the lead's). Insert first, then count: two
 * processes can't both see room for one more call. At the boundary both may be refused, never both let through.
 * The count filters on `at` itself: the TTL monitor deletes old rows only about once a minute.
 * @param {string} orgId
 * @param {import('mongoose').Types.ObjectId} leadId
 * @param {boolean} refresh
 * @param {boolean} [demo] A demo visitor's workspace has a lower hourly limit (ADR 0032).
 * @returns {Promise<import('mongoose').Types.ObjectId[]>} The rows written (released again if no job is queued).
 * @throws {aiProxy.AiError} 429 AI_RATE_LIMITED
 */
async function countCall(orgId, leadId, refresh, demo = false) {
  const orgCalls = demo ? env.demoBriefOrgPerHour : ORG_CALLS_PER_HOUR
  const now = new Date()
  const since = new Date(now.getTime() - WINDOW_MS)
  /** @type {import('mongoose').Types.ObjectId[]} */
  const rows = []
  /**
   * @param {'call' | 'refresh'} kind
   * @param {Record<string, unknown>} scope
   * @param {number} limit
   * @param {(minutes: number) => string} message
   * @returns {Promise<void>}
   */
  const take = async (kind, scope, limit, message) => {
    rows.push((await AiCall.create({ orgId, leadId, kind, at: now }))._id)
    const window = { ...scope, kind, at: { $gt: since } }
    if ((await AiCall.countDocuments(window)) <= limit) return
    await AiCall.deleteMany({ _id: { $in: rows } })
    const oldest = await AiCall.findOne(window).sort({ at: 1 }).select('at').lean()
    throw aiProxy.aiRateLimited(message(minutesLeft(oldest?.at, now)))
  }
  await take(
    'call',
    { orgId },
    orgCalls,
    (m) => `Your workspace has used its ${orgCalls} AI briefs for this hour. Try again in ${m} minutes.`,
  )
  if (refresh) {
    await take(
      'refresh',
      { orgId, leadId },
      REFRESHES_PER_LEAD_PER_HOUR,
      (m) =>
        `This brief was regenerated ${REFRESHES_PER_LEAD_PER_HOUR} times in the last hour. Try again in ${m} minutes.`,
    )
  }
  return rows
}

/**
 * @param {{ brief?: object | null, provider?: string, model?: string, promptVersion?: string, truncated?: boolean | number, createdAt: Date | string | number }} doc An AiBrief row.
 * @param {boolean} cached
 * @returns {Record<string, unknown>} The brief as the client gets it.
 */
export const present = (doc, cached) => ({
  ...doc.brief,
  cached,
  provider: doc.provider,
  model: doc.model,
  promptVersion: doc.promptVersion,
  truncated: doc.truncated,
  generatedAt: new Date(doc.createdAt).toISOString(),
})

/**
 * Answers a brief request: the cached brief (200), or a job for the worker (202 with its id). A request for a brief
 * that already has a queued or running job gets that job, without counting against a limit.
 * @param {AuthUser} actor
 * @param {string} leadId
 * @param {{ refresh?: boolean }} options refresh skips the cache read; the worker then replaces the entry.
 * @param {Log} log req.log: one line per request, numbers only.
 * @returns {Promise<{ status: 200, data: Record<string, unknown> } | { status: 202, data: { jobId: string } }>}
 * @throws {import('../utils/http.js').AppError} 404 for a lead outside the org; 429 AI_RATE_LIMITED; 503 when AI is off
 */
export async function requestLeadBrief(actor, leadId, { refresh = false }, log) {
  const started = Date.now()
  if (!env.aiEnabled) throw aiProxy.aiUnavailable('AI features are turned off for this workspace.')

  const lead = await Lead.findOne({ _id: leadId, orgId: actor.orgId, ...scopeFor(actor, 'lead', 'read') })
    .populate(scopedPopulate({ path: 'companyId', select: 'name domain' }, actor.orgId))
    .lean()
  if (!lead) throw notFound('Lead not found.')

  const { bundle, versions } = await buildBundle(actor.orgId, lead)
  const info = await aiProxy.info()
  const key = cacheKey(actor.orgId, lead, bundle.lead.companyDomain, versions, info)
  /**
   * @param {Record<string, unknown>} fields
   * @returns {void}
   */
  const logLine = (fields) =>
    log.info(
      {
        event: 'ai_lead_brief',
        orgId: actor.orgId,
        provider: info.provider,
        model: info.model,
        promptVersion: info.promptVersion,
        refresh,
        ...fields,
        latencyMs: Date.now() - started,
      },
      'ai lead brief',
    )

  if (!refresh) {
    const hit = await AiBrief.findOne({ orgId: actor.orgId, key }).lean()
    if (hit) {
      logLine({ cacheHit: true, outcome: 'ok' })
      return { status: 200, data: present(hit, true) }
    }
  }

  const activeJob = { orgId: actor.orgId, key, state: { $in: [...ACTIVE_STATES] } }
  /**
   * @param {unknown} id
   * @param {boolean} shared
   * @returns {{ status: 202, data: { jobId: string } }}
   */
  const queued = (id, shared) => {
    logLine({ cacheHit: false, outcome: 'queued', jobId: String(id), sharedJob: shared })
    return { status: 202, data: { jobId: String(id) } }
  }
  const joined = await AiJob.findOne(activeJob).select('_id').lean()
  if (joined) return queued(joined._id, true)

  // The limits guard what costs time or money: jobs that will reach the AI service.
  const counted = await countCall(actor.orgId, lead._id, refresh, isDemoActor(actor))
  try {
    const job = await AiJob.create({
      orgId: actor.orgId,
      leadId: lead._id,
      key,
      refresh,
      bundle,
      traceparent: currentTraceparent() ?? undefined,
    })
    return queued(job._id, false)
  } catch (err) {
    await AiCall.deleteMany({ _id: { $in: counted } })
    // Another request queued the same brief between our read and our insert (the partial unique index): join it.
    const duplicate = /** @type {{ code?: number }} */ (err).code === 11000
    const raced = duplicate ? await AiJob.findOne(activeJob).select('_id').lean() : null
    if (!raced) throw err
    return queued(raced._id, true)
  }
}

/**
 * The worker's half: one AI call for a job's bundle, with grounding checked again (only ids that were in the bundle
 * survive).
 * @param {import('./aiBriefBundle.js').Bundle} bundle
 * @param {AbortSignal} [signal] Aborts the call (a worker that lost the job's lease).
 * @returns {Promise<{ brief: LeadBrief, meta: import('../schemas/ai.js').AiCallMeta, rejected: number }>}
 * @throws {aiProxy.AiError}
 */
export async function generateFromBundle(bundle, signal) {
  const answer = await aiProxy.leadBrief(bundle, signal)
  const sentIds = new Set(bundle.history.map((item) => String(item.id)))
  let rejected = 0
  const citations = answer.brief.citations
    .map((c) => {
      const kept = c.sourceIds.filter((id) => sentIds.has(id))
      rejected += c.sourceIds.length - kept.length
      return { ...c, sourceIds: kept }
    })
    .filter((c) => c.sourceIds.length > 0)
  return { brief: { ...answer.brief, citations }, meta: answer.meta, rejected }
}

export { BUNDLE_CHARS, HISTORY_LIMIT, ITEM_CHARS, TITLE_CHARS } from './aiBriefBundle.js'
