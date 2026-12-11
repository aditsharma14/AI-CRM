// @ts-check
// Keeping the search index in step with the CRM: a write queues one small job per record (inside its transaction), a
// worker later loads the record as it is then and sends its text to the AI service, or deletes its vectors when it is
// gone. Jobs carry no text, so a job that runs late can only ever send the current version, and the version number
// (updatedAt) lets the AI service refuse anything older than what it holds.
import mongoose from 'mongoose'

import { env } from '../config/index.js'
import { Company, Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import Note from '../models/Note.js'
import RagIndexJob, { RAG_TYPES } from '../models/RagIndexJob.js'
import { contextFromTraceparent, currentTraceparent, orgLabel, withSpan } from '../telemetry/tracing.js'
import * as aiProxy from './aiProxyService.js'

/** @typedef {import('../models/RagIndexJob.js').RagType} RagType */
/** @typedef {import('./aiBriefService.js').Log} Log */
/** @typedef {import('../models/RagIndexJob.js').RagIndexJobRecord & { _id: mongoose.Types.ObjectId }} IndexJob */

export const INDEX_MAX_ATTEMPTS = 4
export const RETRY_BACKOFF_MS = 5000
const TEXT_CHARS = 12_000

/** Models by record type: the only place the index learns which collections exist. */
const MODELS = /** @type {Record<RagType, import('mongoose').Model<any>>} */ ({
  lead: Lead,
  deal: Deal,
  contact: Contact,
  company: Company,
  note: Note,
})

/**
 * Queues an index update for a record, in the write's transaction. A job already waiting for this record is reused
 * (single-flight): it will read the record when it runs, so it covers this write too. Does nothing while AI is off.
 * @param {string | mongoose.Types.ObjectId} orgId
 * @param {RagType} recordType
 * @param {string | mongoose.Types.ObjectId} recordId
 * @param {'index' | 'delete'} kind
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
export async function enqueueIndex(orgId, recordType, recordId, kind, { session } = {}) {
  if (!env.aiEnabled) return
  const traceparent = currentTraceparent()
  const tp = traceparent ? { traceparent } : {}
  await RagIndexJob.updateOne(
    { orgId, recordType, recordId, state: 'queued' },
    { $set: { kind }, $setOnInsert: { attempts: 0, runAfter: new Date(0), createdAt: new Date(), ...tp } },
    { upsert: true, session },
  )
}

/**
 * @param {unknown} value
 * @returns {string}
 */
const str = (value) => (typeof value === 'string' ? value.trim() : '')
/**
 * @param {(string | null | undefined | false | 0)[]} parts
 * @returns {string}
 */
const sentences = (parts) => parts.filter(Boolean).join('. ')

/**
 * The record as the index should see it, now: a title, minimal text (no emails, phones, owners or ids) and its
 * version. Null when the record no longer exists in the org.
 * @param {string | mongoose.Types.ObjectId} orgId
 * @param {RagType} recordType
 * @param {string | mongoose.Types.ObjectId} recordId
 * @returns {Promise<{ title: string, text: string, version: number } | null>}
 */
export async function loadRecordDoc(orgId, recordType, recordId) {
  const doc = await MODELS[recordType].findOne({ _id: recordId, orgId }).lean()
  if (!doc) return null
  const companyName = async () => {
    if (!doc.companyId) return ''
    const company = await Company.findOne({ _id: doc.companyId, orgId }).select('name').lean()
    return str(company?.name)
  }
  const version = new Date(doc.updatedAt ?? doc.createdAt ?? 0).getTime()
  /** @type {string} */
  let title
  /** @type {string} */
  let text
  switch (recordType) {
    case 'lead': {
      title = `Lead ${str(doc.name)}`
      const company = await companyName()
      text = sentences([
        `Lead ${str(doc.name)}${company ? ` at ${company}` : ''}`,
        `Status ${doc.status}`,
        doc.source && `Source ${str(doc.source)}`,
        `Score ${doc.score ?? 0}`,
      ])
      break
    }
    case 'deal': {
      title = `Deal ${str(doc.title)}`
      const company = await companyName()
      text = sentences([
        `Deal ${str(doc.title)}${company ? ` with ${company}` : ''}`,
        `Value ${doc.value} ${doc.currency}`,
        `Stage ${doc.stageKey}`,
        `Status ${doc.status}`,
        doc.wonLostReason && `Reason ${str(doc.wonLostReason)}`,
      ])
      break
    }
    case 'contact': {
      title = `Contact ${str(doc.name)}`
      const company = await companyName()
      text = sentences([
        `Contact ${str(doc.name)}${doc.title ? `, ${str(doc.title)}` : ''}${company ? ` at ${company}` : ''}`,
        doc.tags?.length && `Tags ${doc.tags.join(', ')}`,
      ])
      break
    }
    case 'company': {
      title = `Company ${str(doc.name)}`
      text = sentences([
        `Company ${str(doc.name)}`,
        doc.domain && `Website ${str(doc.domain)}`,
        doc.industry && `Industry ${str(doc.industry)}`,
        doc.size && `Size ${doc.size} employees`,
      ])
      break
    }
    default: {
      // note
      const body = str(doc.body)
      title = `Note: ${body.length > 60 ? `${body.slice(0, 60)}…` : body}`
      text = body
    }
  }
  return { title: title.slice(0, 300), text: text.slice(0, TEXT_CHARS), version }
}

/**
 * Takes the oldest due job whose record has no other job running, or a running one whose lease ran out. The unique
 * index on running jobs per record is what makes this safe with several workers: a claim that would start a second
 * running job for one record fails with a duplicate key, and the next candidate is tried.
 * @param {string} workerId
 * @param {{ leaseMs?: number }} [options]
 * @returns {Promise<IndexJob | null>}
 */
export async function claimNextIndex(workerId, { leaseMs = env.aiJobLeaseMs } = {}) {
  /** @type {mongoose.Types.ObjectId[]} */
  const skipped = []
  for (let tries = 0; tries < 25; tries++) {
    const now = new Date()
    /** @type {import('mongoose').QueryFilter<any>} */
    const due = {
      _id: { $nin: skipped },
      $or: [
        { state: 'queued', runAfter: { $lte: now } },
        { state: 'running', lockedUntil: { $lt: now } },
      ],
      attempts: { $lt: INDEX_MAX_ATTEMPTS },
    }
    const next = await RagIndexJob.findOne(due).sort({ createdAt: 1 }).select('_id').lean()
    if (!next) return null
    try {
      const job = await RagIndexJob.findOneAndUpdate(
        { ...due, _id: next._id },
        {
          $set: { state: 'running', lockedBy: workerId, lockedUntil: new Date(now.getTime() + leaseMs) },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after' },
      ).lean()
      if (job) return /** @type {IndexJob} */ (job)
    } catch (err) {
      if (/** @type {{ code?: number }} */ (err).code !== 11000) throw err
      skipped.push(next._id) // its record has a job running: leave it for later
      continue
    }
    skipped.push(next._id) // taken by another worker between the read and the claim
  }
  return null
}

/**
 * Runs one claimed index job against the CURRENT record. Missing record: its vectors are deleted. A failure is retried
 * with a backoff; after the last attempt the job fails (the reindex script repairs what it left).
 * @param {IndexJob} job
 * @param {{ workerId: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<'done' | 'requeued' | 'failed' | 'lost'>}
 */
async function runIndexJobBody(job, { workerId, leaseMs = env.aiJobLeaseMs, log }) {
  const mine = { _id: job._id, lockedBy: workerId, state: /** @type {const} */ ('running') }
  const started = Date.now()
  try {
    const doc = await loadRecordDoc(job.orgId, job.recordType, job.recordId)
    const ref = { orgId: String(job.orgId), recordType: job.recordType, recordId: String(job.recordId) }
    // The call may not outlive the lease, or another worker could take the job while this one still talks.
    const signal = AbortSignal.timeout(Math.floor(leaseMs * 0.8))
    if (doc) await aiProxy.indexRecord({ ...ref, ...doc }, signal)
    else await aiProxy.deleteRecordVectors({ ...ref, version: Date.now() }, signal)
    const res = await RagIndexJob.updateOne(mine, {
      $set: { state: 'done', finishedAt: new Date(), lockedBy: null, lockedUntil: null },
    })
    log.info(
      {
        event: 'rag_index_job',
        jobId: String(job._id),
        recordType: job.recordType,
        deleted: !doc,
        ms: Date.now() - started,
      },
      'rag index job',
    )
    return res.matchedCount === 0 ? 'lost' : 'done'
  } catch (err) {
    const retry = job.attempts < INDEX_MAX_ATTEMPTS
    const message = err instanceof Error ? err.message : 'failed'
    const res = await RagIndexJob.updateOne(
      mine,
      retry
        ? {
            $set: {
              state: 'queued',
              runAfter: new Date(Date.now() + RETRY_BACKOFF_MS * job.attempts),
              lockedBy: null,
              lockedUntil: null,
              error: message,
            },
          }
        : { $set: { state: 'failed', finishedAt: new Date(), lockedBy: null, lockedUntil: null, error: message } },
    ).catch(
      // A new queued job for the same record exists (single-flight index): this retry is redundant, so end it.
      () =>
        RagIndexJob.updateOne(mine, {
          $set: { state: 'done', finishedAt: new Date(), lockedBy: null, lockedUntil: null, error: message },
        }),
    )
    log.warn(
      {
        event: 'rag_index_job',
        jobId: String(job._id),
        recordType: job.recordType,
        outcome: retry ? 'requeued' : 'failed',
      },
      'rag index job',
    )
    return res.matchedCount === 0 ? 'lost' : retry ? 'requeued' : 'failed'
  }
}

/**
 * runIndexJobBody inside a span that continues the trace of the write that queued the job.
 * @param {IndexJob} job
 * @param {{ workerId: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<'done' | 'requeued' | 'failed' | 'lost'>}
 */
export function runIndexJob(job, options) {
  return withSpan(
    'ai.job.index',
    { 'nimbus.org': orgLabel(job.orgId), 'nimbus.record_type': job.recordType },
    async (span) => {
      const outcome = await runIndexJobBody(job, options)
      span.setAttribute('nimbus.outcome', outcome)
      return outcome
    },
    contextFromTraceparent(job.traceparent),
  )
}

/**
 * Runs index jobs until none is due (tests and the reindex script).
 * @param {{ workerId?: string, leaseMs?: number, log: Log }} options
 * @returns {Promise<number>}
 */
export async function drainIndex({ workerId = 'drain', leaseMs = env.aiJobLeaseMs, log }) {
  let ran = 0
  for (;;) {
    const job = await claimNextIndex(workerId, { leaseMs })
    if (!job) return ran
    await runIndexJob(job, { workerId, leaseMs, log })
    ran += 1
  }
}

/** Records per bulk write when a change touches many (a company rename). */
export const INDEX_BATCH = 500

/**
 * `enqueueIndex` for many records, in bulk writes of INDEX_BATCH, inside the caller's transaction.
 * @param {string | mongoose.Types.ObjectId} orgId
 * @param {RagType} recordType
 * @param {(string | mongoose.Types.ObjectId)[]} ids
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
export async function enqueueIndexMany(orgId, recordType, ids, { session } = {}) {
  if (!env.aiEnabled) return
  for (let at = 0; at < ids.length; at += INDEX_BATCH) {
    await RagIndexJob.bulkWrite(
      ids.slice(at, at + INDEX_BATCH).map((recordId) => ({
        updateOne: {
          filter: { orgId, recordType, recordId, state: 'queued' },
          update: {
            $set: { kind: 'index' },
            $setOnInsert: { attempts: 0, runAfter: new Date(0), createdAt: new Date() },
          },
          upsert: true,
        },
      })),
      { session, ordered: false },
    )
  }
}

/**
 * A company's name is part of the text of the leads, deals and contacts that point at it: when it changes or the
 * company goes, they are queued for reindexing (in the write's transaction; the company's own job is queued by the
 * CRUD factory). Meant for the company CRUD factory's `onChange`.
 * @param {unknown} orgId
 * @param {{ _id: unknown, name?: string } | null} before
 * @param {{ _id: unknown, name?: string } | null} after
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<void>}
 */
export async function reindexCompanyDependents(orgId, before, after, session) {
  if (!env.aiEnabled || !before) return // a create has no dependents yet
  if (after && after.name === before.name) return
  for (const [type, Model] of /** @type {[RagType, import('mongoose').Model<any>][]} */ ([
    ['lead', Lead],
    ['deal', Deal],
    ['contact', Contact],
  ])) {
    const rows = await Model.find({ orgId, companyId: before._id }).select('_id').session(session).lean()
    await enqueueIndexMany(
      /** @type {string} */ (orgId),
      type,
      rows.map((/** @type {{ _id: mongoose.Types.ObjectId }} */ r) => r._id),
      { session },
    )
  }
}

/**
 * Queues every record of every org (the reindex script). Idempotent: waiting jobs are reused.
 * @param {{ apply: boolean, orgId?: string }} options
 * @returns {Promise<Record<string, number>>} Records per type (queued when `apply`).
 */
export async function reindexAll({ apply, orgId }) {
  /** @type {Record<string, number>} */
  const counts = {}
  for (const type of RAG_TYPES) {
    counts[type] = 0
    const filter = orgId ? { orgId } : {}
    for await (const row of MODELS[type].find(filter).select('_id orgId').lean().cursor()) {
      counts[type] += 1
      if (apply) await enqueueIndex(row.orgId, type, row._id, 'index')
    }
  }
  return counts
}
