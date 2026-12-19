// @ts-check
// Streams an org's records as CSV (same visibility as the list; the whole org, optionally one owner).
import { once } from 'node:events'

import { csvLine } from '../utils/csv.js'
import { AppError } from '../utils/http.js'
import { logBulk } from './activityLogService.js'
import { EXPORT_RESOURCE, limits, RESOURCES } from './importRows.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */

/**
 * Streams the org's records as CSV into `res`. Same visibility as the list (the whole org); `ownerId` narrows it.
 * @param {AuthUser} actor
 * @param {'leads' | 'contacts' | 'companies'} resourcePlural
 * @param {import('../schemas/imports.js').ExportQuery} query
 * @param {import('express').Response} res
 * @returns {Promise<void>}
 * @throws {AppError} 413 EXPORT_TOO_LARGE (before anything is written)
 */
export async function streamExport(actor, resourcePlural, query, res) {
  const resource = EXPORT_RESOURCE[resourcePlural]
  const config = RESOURCES[resource]
  const filter = /** @type {Record<string, unknown>} */ ({ orgId: actor.orgId })
  if (query.ownerId) filter.ownerId = query.ownerId === 'me' ? actor.id : query.ownerId
  const Model = /** @type {import('mongoose').Model<any>} */ (config.Model)
  const count = await Model.countDocuments(filter)
  if (count > limits.exportRows) {
    throw new AppError(
      413,
      'EXPORT_TOO_LARGE',
      `That is ${count} records; an export holds at most ${limits.exportRows}. Filter by owner to export less.`,
    )
  }
  await logBulk({
    orgId: actor.orgId,
    userId: actor.id,
    action: 'export',
    message: `Exported ${count} ${config.noun[count === 1 ? 0 : 1]} to CSV`,
  })
  res.status(200)
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${resourcePlural}-${new Date().toISOString().slice(0, 10)}.csv"`,
  )
  // A byte order mark so Excel reads the file as UTF-8; the importer drops it again.
  res.write('﻿' + csvLine(config.columns))
  let written = 0
  for await (const doc of Model.find(filter).sort({ _id: 1 }).lean().cursor()) {
    if (++written > limits.exportRows) break
    if (!res.write(csvLine(config.columns.map((c) => doc[c])))) await once(res, 'drain')
  }
  res.end()
}
