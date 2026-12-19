// @ts-check
// CSV import and export. Import: upload (parse, check limits) -> mapping -> preview / dry run (validate every row,
// dedupe in the file and against the database, write nothing) -> apply (a job a worker runs in batches, each batch one
// transaction that creates records through the same CRUD services as the UI, so each gets its audit entry, outbox event
// and search-index job, and moves the job's cursor in that same transaction). Export streams the org's records.
import ImportJob from '../models/ImportJob.js'
import { parseCsv } from '../utils/csv.js'
import { assertNotDemo } from '../utils/demo.js'
import { AppError, badRequest, conflict, notFound } from '../utils/http.js'
import {
  columnsOf,
  countRows,
  DEMO_IMPORT_ROWS,
  existingKeys,
  limits,
  markExisting,
  readRows,
  RESOURCES,
  suggestMapping,
  withoutKey,
} from './importRows.js'

export { streamExport } from './importExportService.js'
export { limits } from './importRows.js'
export { claimNext, drain, newWorkerId, reapExpired, runJob, startImportWorker } from './importWorkerService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('../schemas/imports.js').ImportMapping} ImportMapping */
/** @typedef {import('mongoose').HydratedDocument<import('../models/ImportJob.js').ImportJobRecord>} JobDoc */

/** @typedef {import('./importRows.js').Row} Row */
const PREVIEW_ROWS = 20
const DRY_RUN_ISSUES = 200

/**
 * What the API shows of a job (never the CSV).
 * @param {JobDoc | Record<string, any>} job
 * @returns {Record<string, unknown>}
 */
function view(job) {
  return {
    _id: job._id,
    resource: job.resource,
    filename: job.filename,
    state: job.state,
    headers: job.headers,
    rowCount: job.rowCount,
    mapping: job.mapping,
    progress: job.progress,
    errors: job.rowErrors,
    error: job.error,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  }
}

/**
 * @param {AuthUser} actor
 * @param {{ resource: 'lead' | 'contact' | 'company', filename?: string, text: string, charset?: string }} input
 * @returns {Promise<Record<string, unknown>>} The job with a sample of the rows and a suggested mapping.
 * @throws {AppError} 400 UNSUPPORTED_ENCODING | INVALID_ENCODING | EMPTY_FILE | BAD_HEADER | BAD_CSV | TOO_MANY_ROWS, 413
 */
export async function createUpload(actor, { resource, filename, text, charset }) {
  if (charset && !['utf-8', 'utf8'].includes(charset.toLowerCase())) {
    throw badRequest('The file must be UTF-8 (save it as "CSV UTF-8").', 'UNSUPPORTED_ENCODING')
  }
  if (Buffer.byteLength(text) > limits.importBytes) {
    throw new AppError(413, 'PAYLOAD_TOO_LARGE', `The file is larger than ${Math.round(limits.importBytes / 1024)} kB.`)
  }
  // Bytes that are not UTF-8 decode to U+FFFD: a file saved in another encoding would otherwise import as garbage.
  if (text.includes('�')) throw badRequest('The file is not valid UTF-8 (save it as "CSV UTF-8").', 'INVALID_ENCODING')
  /** @type {string[][]} */
  let rows
  try {
    rows = parseCsv(text, { maxRows: limits.importRows + 1 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'The file is not valid CSV.'
    throw badRequest(message, message.includes('more than') ? 'TOO_MANY_ROWS' : 'BAD_CSV')
  }
  // The demo takes small files only: it is a place to try the importer, not to load data (ADR 0032).
  if (rows.length - 1 > DEMO_IMPORT_ROWS) assertNotDemo(actor, `Importing more than ${DEMO_IMPORT_ROWS} rows`)
  if (rows.length < 2) throw badRequest('The file needs a header row and at least one row.', 'EMPTY_FILE')
  const headers = (rows[0] ?? []).map((h) => h.trim())
  if (headers.some((h) => !h) || new Set(headers).size !== headers.length || headers.length > limits.importColumns) {
    throw badRequest(`The header row needs distinct, non-empty names (at most ${limits.importColumns}).`, 'BAD_HEADER')
  }
  const config = RESOURCES[resource]
  const job = await ImportJob.create({
    orgId: actor.orgId,
    userId: actor.id,
    role: actor.role,
    resource,
    filename: filename ?? '',
    headers,
    rowCount: rows.length - 1,
    csv: text.startsWith('﻿') ? text.slice(1) : text,
  })
  return { ...view(job), sample: rows.slice(1, 6), suggestedMapping: suggestMapping(headers, config.fields) }
}

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<JobDoc>}
 * @throws {AppError} 404 (another user's or another org's job is just as missing)
 */
async function loadMine(actor, id) {
  const job = await ImportJob.findOne({ _id: id, orgId: actor.orgId, userId: actor.id })
  if (!job) throw notFound('Import not found.')
  // Boundary cast: the hydrated type from findOne and the model's differ only in a generic tsc cannot unify.
  return /** @type {JobDoc} */ (/** @type {unknown} */ (job))
}

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<Record<string, unknown>>}
 * @throws {AppError} 404
 */
export async function getJob(actor, id) {
  return view(await loadMine(actor, id))
}

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @param {ImportMapping} mapping
 * @returns {Promise<{ job: JobDoc, rows: Row[] }>}
 */
async function analyze(actor, id, mapping) {
  const job = await loadMine(actor, id)
  if (job.state !== 'uploaded') throw conflict('This import has already been applied.', 'ALREADY_APPLIED')
  const columns = columnsOf(job.resource, job.headers, mapping)
  const rows = readRows(job.resource, parseCsv(job.csv ?? '').slice(1), columns)
  const keys = rows.filter((r) => r.status === 'valid' && r.key !== undefined).map((r) => /** @type {string} */ (r.key))
  markExisting(rows, await existingKeys(job.resource, actor.orgId, keys, null))
  return { job, rows }
}

/**
 * The first rows with their verdicts and the counts for the whole file. Writes nothing.
 * @param {AuthUser} actor
 * @param {string} id
 * @param {ImportMapping} mapping
 * @returns {Promise<{ counts: ReturnType<typeof countRows>, rows: Row[] }>}
 * @throws {AppError} 400 BAD_MAPPING, 404, 409
 */
export async function preview(actor, id, mapping) {
  const { rows } = await analyze(actor, id, mapping)
  return { counts: countRows(rows), rows: rows.slice(0, PREVIEW_ROWS).map(withoutKey) }
}

/**
 * A dry run validates and dedupes the whole file and reports it, writing nothing; otherwise the job is queued.
 * @param {AuthUser} actor
 * @param {string} id
 * @param {ImportMapping} mapping
 * @param {boolean} dryRun
 * @returns {Promise<{ queued: false, counts: ReturnType<typeof countRows>, issues: Row[] } | { queued: true, job: Record<string, unknown> }>}
 * @throws {AppError} 400 BAD_MAPPING, 404, 409 ALREADY_APPLIED | IMPORT_IN_PROGRESS
 */
export async function apply(actor, id, mapping, dryRun) {
  const { job, rows } = await analyze(actor, id, mapping)
  if (dryRun) {
    const issues = rows
      .filter((r) => r.status !== 'valid')
      .slice(0, DRY_RUN_ISSUES)
      .map(withoutKey)
    return { queued: false, counts: countRows(rows), issues }
  }
  try {
    const queued = await ImportJob.findOneAndUpdate(
      { _id: job._id, state: 'uploaded' },
      { $set: { state: 'queued', mapping } },
      { returnDocument: 'after' },
    )
    if (!queued) throw conflict('This import has already been applied.', 'ALREADY_APPLIED')
    return { queued: true, job: view(queued) }
  } catch (err) {
    if (/** @type {{ code?: number }} */ (err).code === 11000) {
      throw conflict(
        'Another import is already running for this organization. Wait for it to finish.',
        'IMPORT_IN_PROGRESS',
      )
    }
    throw err
  }
}
