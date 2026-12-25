// @ts-check
// The import worker: claims a queued CSV import, applies it batch by batch (one transaction each), reaps dead ones.
import { hostname } from 'node:os'

import { env } from '../config/index.js'
import ImportJob from '../models/ImportJob.js'
import User from '../models/User.js'
import { parseCsv } from '../utils/csv.js'
import { hasPermission } from '../utils/permissions.js'
import { logBulk } from './activityLogService.js'
import { columnsOf, existingKeys, limits, markExisting, readRows, RESOURCES } from './importRows.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('../schemas/imports.js').ImportMapping} ImportMapping */
/** @typedef {{ error: (o: object, m: string) => void }} Log */
/** @typedef {import('mongoose').HydratedDocument<import('../models/ImportJob.js').ImportJobRecord>} JobDoc */

const MAX_ERRORS = 100
const RELEASED = { lockedBy: null, lockedUntil: null }

/** @returns {string} */
export const newWorkerId = () => `${hostname()}:${process.pid}:import`

/**
 * Atomically takes the oldest queued job, or a running one whose lease ran out (its worker died).
 * @param {string} workerId
 * @param {{ leaseMs?: number }} [options]
 * @returns {Promise<JobDoc | null>}
 */
export async function claimNext(workerId, { leaseMs = env.aiJobLeaseMs } = {}) {
  const now = new Date()
  const claimed = await ImportJob.findOneAndUpdate(
    { $or: [{ state: 'queued' }, { state: 'running', lockedUntil: { $lt: now } }], attempts: { $lt: 3 } },
    {
      $set: { state: 'running', lockedBy: workerId, lockedUntil: new Date(now.getTime() + leaseMs) },
      $min: { startedAt: now },
      $inc: { attempts: 1 },
    },
    { sort: { createdAt: 1 }, returnDocument: 'after' },
  )
  return /** @type {JobDoc | null} */ (/** @type {unknown} */ (claimed))
}

class LeaseLost extends Error {}
class UserGone extends Error {}

/**
 * Applies a claimed job batch by batch. A batch is one transaction: its records, their audit entries, outbox events and
 * index jobs, and the job's cursor commit together or not at all, so a crash or a failure leaves whole batches.
 * @param {JobDoc} job
 * @param {{ workerId: string, leaseMs?: number, log?: Log }} options
 * @returns {Promise<void>}
 */
export async function runJob(job, { workerId, leaseMs = env.aiJobLeaseMs, log }) {
  const config = RESOURCES[job.resource]
  // The job may wait or resume long after the upload: judge the user as they are now, not as the token said.
  const user = await User.findOne({ _id: job.userId, orgId: job.orgId }, { role: 1 }).lean()
  const actor = /** @type {AuthUser} */ ({
    id: String(job.userId),
    orgId: String(job.orgId),
    role: user?.role ?? job.role,
  })
  const mine = /** @type {import('mongoose').QueryFilter<import('../models/ImportJob.js').ImportJobRecord>} */ ({
    _id: job._id,
    state: 'running',
    lockedBy: workerId,
  })
  try {
    if (!user || !hasPermission(user.role, 'crm', 'write')) throw new UserGone()
    const columns = columnsOf(job.resource, job.headers, /** @type {ImportMapping} */ (job.mapping))
    const rows = readRows(job.resource, parseCsv(job.csv ?? '').slice(1), columns)
    for (let from = job.progress?.cursor ?? 0; from < rows.length; from += limits.batchSize) {
      const batch = rows.slice(from, from + limits.batchSize)
      await ImportJob.db.transaction(async (session) => {
        // The user is judged again for every batch, in the batch's own transaction: one who was removed or demoted since
        // the last batch stops the job here, and the batch is not written (audit R3-03).
        // A write, not a read (a read does not conflict): a removal that commits meanwhile makes this batch run again.
        const now = await User.findOneAndUpdate(
          { _id: job.userId, orgId: job.orgId },
          { $set: { updatedAt: new Date() } },
          { session, projection: { role: 1 }, lean: true },
        )
        if (!now || !hasPermission(now.role, 'crm', 'write')) throw new UserGone()
        actor.role = now.role
        // Rows are copied: a rerun of this callback (a transient error) starts from the same state.
        const work = batch.map((r) => ({ ...r }))
        const keys = work
          .filter((r) => r.status === 'valid' && r.key !== undefined)
          .map((r) => /** @type {string} */ (r.key))
        markExisting(work, await existingKeys(job.resource, actor.orgId, keys, session))
        let created = 0
        for (const row of work) {
          if (row.status === 'valid') {
            await config.crud.create(actor, /** @type {Record<string, unknown>} */ (row.data), { session })
            created += 1
          }
        }
        const refused = work.filter((r) => r.status === 'invalid')
        const room = Math.max(0, MAX_ERRORS - (job.rowErrors?.length ?? 0))
        const lease = await ImportJob.updateOne(
          mine,
          {
            $set: { lockedUntil: new Date(Date.now() + leaseMs), 'progress.cursor': from + batch.length },
            $inc: {
              'progress.processed': batch.length,
              'progress.created': created,
              'progress.invalid': refused.length,
              'progress.skippedDuplicates': work.filter((r) => r.status.startsWith('duplicate')).length,
            },
            $push: {
              rowErrors: {
                $each: refused.slice(0, room).map((r) => ({ line: r.line, message: (r.errors ?? []).join('; ') })),
              },
            },
          },
          { session },
        )
        if (lease.matchedCount !== 1) throw new LeaseLost()
      })
    }
    const done = await ImportJob.findOneAndUpdate(
      mine,
      { $set: { state: 'done', finishedAt: new Date(), ...RELEASED }, $unset: { csv: 1 } },
      { returnDocument: 'after' },
    )
    if (done) {
      const created = done.progress?.created ?? 0
      await logBulk({
        orgId: job.orgId,
        userId: job.userId,
        action: 'import',
        message: `Imported ${created} ${config.noun[created === 1 ? 0 : 1]} from CSV`,
      })
    }
  } catch (err) {
    if (err instanceof LeaseLost) return
    log?.error({ err, jobId: String(job._id) }, 'import: job failed')
    const error =
      err instanceof UserGone
        ? { code: 'IMPORT_USER_GONE', message: 'The user who started this import was removed or can no longer write.' }
        : {
            code: 'IMPORT_FAILED',
            message:
              'The import stopped. Records from the batches before it were kept; import the file again to add the rest.',
          }
    await ImportJob.updateOne(mine, {
      $set: {
        state: 'failed',
        finishedAt: new Date(),
        error,
        ...RELEASED,
      },
      $unset: { csv: 1 },
    })
  }
}

/**
 * Jobs whose workers kept dying: failed rather than retried for ever.
 * @returns {Promise<number>}
 */
export async function reapExpired() {
  const { modifiedCount } = await ImportJob.updateMany(
    { state: 'running', lockedUntil: { $lt: new Date() }, attempts: { $gte: 3 } },
    {
      $set: {
        state: 'failed',
        finishedAt: new Date(),
        error: { code: 'IMPORT_FAILED', message: 'The worker stopped before the import finished.' },
        ...RELEASED,
      },
      $unset: { csv: 1 },
    },
  )
  return modifiedCount
}

/**
 * Runs queued imports until none is left (tests; the worker process uses startImportWorker).
 * @param {{ workerId?: string, leaseMs?: number, log?: Log }} [options]
 * @returns {Promise<number>} Jobs run.
 */
export async function drain({ workerId = newWorkerId(), leaseMs, log } = {}) {
  let ran = 0
  await reapExpired()
  for (;;) {
    const job = await claimNext(workerId, { leaseMs })
    if (!job) return ran
    await runJob(job, { workerId, leaseMs, log })
    ran += 1
  }
}

/**
 * The import loop of a worker process. stop() lets the batch in hand commit, takes no more, and resolves when done.
 * @param {{ workerId?: string, pollMs?: number, log: Log, onBeat?: () => void }} options
 * @returns {{ workerId: string, stop: () => Promise<void> }}
 */
export function startImportWorker({ workerId = newWorkerId(), pollMs = env.aiWorkerPollMs, log, onBeat }) {
  let stopping = false
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @type {(() => void) | undefined} */
  let wake
  const loop = (async () => {
    while (!stopping) {
      onBeat?.()
      try {
        await reapExpired()
        const job = await claimNext(workerId)
        if (job) {
          await runJob(job, { workerId, log })
          continue
        }
      } catch (err) {
        log.error({ err, workerId }, 'import worker: tick failed')
      }
      if (stopping) break
      await new Promise((resolveWait) => {
        wake = () => resolveWait(undefined)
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
