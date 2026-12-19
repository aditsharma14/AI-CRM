// @ts-check
// Bulk indexing: enqueue many records, reindex a company's dependents, and the full reindex.
import mongoose from 'mongoose'

import { env } from '../config/index.js'
import { Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import RagIndexJob, { RAG_TYPES } from '../models/RagIndexJob.js'
import { enqueueIndex, MODELS } from './ragIndexService.js'

/** @typedef {import('../models/RagIndexJob.js').RagType} RagType */
/** @typedef {import('./aiBriefService.js').Log} Log */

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
