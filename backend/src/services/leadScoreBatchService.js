// @ts-check
// The scheduled lead-score batch: rescore stale leads and queue the daily batch.

import { env } from '../config/index.js'
import { Lead } from '../models/CRM.js'
import { enqueueScore, OPEN_STATUSES } from './leadScoreService.js'

/** @typedef {import('./aiBriefService.js').Log} Log */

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
