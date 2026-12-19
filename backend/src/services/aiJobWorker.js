// @ts-check
// The brief worker loop (startWorker) and the reads of the job queue.
import mongoose from 'mongoose'

import { env } from '../config/index.js'
import AiBrief from '../models/AiBrief.js'
import AiJob from '../models/AiJob.js'
import { notFound } from '../utils/http.js'
import { present } from './aiBriefService.js'
import { claimNext, GAVE_UP, newWorkerId, reapExpired, runJob } from './aiJobService.js'
import { claimNextScore, maybeQueueScoreBatch, runScoreJob } from './leadScoreService.js'
import { claimNextIndex, runIndexJob } from './ragIndexService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('./aiBriefService.js').Log} Log */
/** @typedef {import('../models/AiJob.js').AiJobRecord & { _id: import('mongoose').Types.ObjectId }} Job */

/**
 * The worker loop: claim and run until the queue is empty, then wait `pollMs`. stop() lets the job in hand finish,
 * claims nothing more, and resolves once the loop has ended.
 * `onBeat` is the liveness signal (the container healthcheck reads a file it touches): called at the start of every
 * tick, idle ones too, and every `pollMs` while a long job runs, so a busy worker never looks dead.
 * @param {{ workerId?: string, leaseMs?: number, pollMs?: number, log: Log, onBeat?: () => void }} options
 * @returns {{ workerId: string, stop: () => Promise<void> }}
 */
export function startWorker({
  workerId = newWorkerId(),
  leaseMs = env.aiJobLeaseMs,
  pollMs = env.aiWorkerPollMs,
  log,
  onBeat,
}) {
  let stopping = false
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @type {(() => void) | undefined} */
  let wake
  const loop = (async () => {
    while (!stopping) {
      onBeat?.()
      const beat = onBeat && setInterval(onBeat, pollMs)
      try {
        await reapExpired()
        const job = await claimNext(workerId, { leaseMs })
        if (job) {
          await runJob(job, { workerId, leaseMs, log })
          continue
        }
        // Briefs first (a person waits for one); search-index updates in the gaps.
        const indexJob = await claimNextIndex(workerId, { leaseMs })
        if (indexJob) {
          await runIndexJob(indexJob, { workerId, leaseMs, log })
          continue
        }
        const scoreJob = await claimNextScore(workerId, { leaseMs })
        if (scoreJob) {
          await runScoreJob(scoreJob, { workerId, leaseMs, log })
          continue
        }
        await maybeQueueScoreBatch(log)
      } catch (err) {
        log.error({ err, workerId }, 'ai worker: tick failed')
      } finally {
        clearInterval(beat)
      }
      if (stopping) break
      await new Promise((resolve) => {
        wake = () => resolve(undefined)
        timer = setTimeout(wake, pollMs)
      })
    }
  })()
  return {
    workerId,
    stop: async () => {
      stopping = true
      clearTimeout(timer)
      wake?.()
      await loop
    },
  }
}

/**
 * A job as its client sees it: its state, and the brief once done or the typed error once failed.
 * @param {AuthUser} actor
 * @param {string} jobId
 * @returns {Promise<{ state: string, brief?: Record<string, unknown>, error?: { code: string, message: string } }>}
 * @throws {import('../utils/http.js').AppError} 404 for an unknown job or another org's
 */
export async function getJob(actor, jobId) {
  const job = await AiJob.findOne({ _id: jobId, orgId: actor.orgId }).select('state briefId error').lean()
  if (!job) throw notFound('Job not found.')
  if (job.state === 'failed') {
    return { state: 'failed', error: { code: job.error?.code ?? GAVE_UP.code, message: job.error?.message ?? '' } }
  }
  if (job.state !== 'done') return { state: job.state }
  const brief = await AiBrief.findOne({ _id: job.briefId, orgId: actor.orgId }).lean()
  // Gone since (its lead was deleted, or the cache entry expired): say so instead of an empty brief.
  if (!brief) return { state: 'failed', error: { code: 'NOT_FOUND', message: 'This brief is no longer available.' } }
  return { state: 'done', brief: present(brief, false) }
}

/**
 * The org's queue, for its owner: queued and running counts and how long the oldest queued job has waited.
 * @param {AuthUser} actor
 * @returns {Promise<{ queued: number, running: number, oldestQueuedMs: number | null }>}
 */
export async function queueStats(actor) {
  const orgId = new mongoose.Types.ObjectId(actor.orgId)
  const [queued, running, oldest] = await Promise.all([
    AiJob.countDocuments({ orgId, state: 'queued' }),
    AiJob.countDocuments({ orgId, state: 'running' }),
    AiJob.findOne({ orgId, state: 'queued' }).sort({ createdAt: 1 }).select('createdAt').lean(),
  ])
  return { queued, running, oldestQueuedMs: oldest ? Date.now() - new Date(oldest.createdAt).getTime() : null }
}
