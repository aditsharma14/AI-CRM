// @ts-check
// CSV import and export. Import: upload (parse, check limits) -> mapping -> preview / dry run (validate every row,
// dedupe in the file and against the database, write nothing) -> apply (a job a worker runs in batches, each batch one
// transaction that creates records through the same CRUD services as the UI, so each gets its audit entry, outbox event
// and search-index job, and moves the job's cursor in that same transaction). Export streams the org's records.
import { once } from 'node:events'
import { hostname } from 'node:os'

import { env } from '../config/index.js'
import { Company, Contact, Lead } from '../models/CRM.js'
import ImportJob from '../models/ImportJob.js'
import { companyCreate, contactCreate } from '../schemas/crm.js'
import { leadCreate } from '../schemas/leads.js'
import { csvLine, parseCsv } from '../utils/csv.js'
import { assertNotDemo } from '../utils/demo.js'
import { AppError, badRequest, conflict, notFound, zodIssuesMessage } from '../utils/http.js'
import { logBulk } from './activityLogService.js'
import { crud as companiesCrud } from './companiesService.js'
import { crud as contactsCrud } from './contactsService.js'
import { crud as leadsCrud } from './leadsService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('../schemas/imports.js').ImportMapping} ImportMapping */
/** @typedef {{ error: (o: object, m: string) => void }} Log */
/** @typedef {import('mongoose').HydratedDocument<import('../models/ImportJob.js').ImportJobRecord>} JobDoc */

/** Mutable on purpose: tests lower them to reach the limits with small files. */
/** A demo visitor may import files up to this many rows (ADR 0032). */
const DEMO_IMPORT_ROWS = 500

export const limits = {
  importBytes: 5 * 1024 * 1024,
  importRows: 10_000,
  importColumns: 50,
  batchSize: 100,
  exportRows: 50_000,
}

const RESOURCES = {
  lead: {
    Model: Lead,
    crud: leadsCrud,
    schema: leadCreate,
    fields: ['name', 'email', 'phone', 'source'],
    dedupeBy: 'email',
    noun: ['lead', 'leads'],
    columns: ['name', 'email', 'phone', 'source', 'status', 'score', 'ownerId', 'companyId', 'createdAt'],
  },
  contact: {
    Model: Contact,
    crud: contactsCrud,
    schema: contactCreate,
    fields: ['name', 'email', 'phone', 'title'],
    dedupeBy: 'email',
    noun: ['contact', 'contacts'],
    columns: ['name', 'email', 'phone', 'title', 'tags', 'ownerId', 'companyId', 'createdAt'],
  },
  company: {
    Model: Company,
    crud: companiesCrud,
    schema: companyCreate,
    fields: ['name', 'domain', 'industry', 'size'],
    dedupeBy: 'name',
    noun: ['company', 'companies'],
    columns: ['name', 'domain', 'industry', 'size', 'ownerId', 'createdAt'],
  },
}
const EXPORT_RESOURCE = /** @type {const} */ ({ leads: 'lead', contacts: 'contact', companies: 'company' })

const MAX_ERRORS = 100
const PREVIEW_ROWS = 20
const DRY_RUN_ISSUES = 200
const RELEASED = { lockedBy: null, lockedUntil: null }

/** @returns {string} */
export const newWorkerId = () => `${hostname()}:${process.pid}:import`

/**
 * @param {string} text
 * @returns {string} Lowercase letters and digits only: "E-mail" and "email" meet.
 */
const squash = (text) =>
  [...text.toLowerCase()].filter((c) => (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')).join('')

const ALIASES = /** @type {Record<string, string[]>} */ ({
  name: ['name', 'fullname', 'companyname'],
  email: ['email', 'emailaddress', 'mail'],
  phone: ['phone', 'phonenumber', 'tel', 'telephone', 'mobile'],
  source: ['source', 'leadsource'],
  title: ['title', 'jobtitle'],
  domain: ['domain', 'website'],
  industry: ['industry'],
  size: ['size', 'companysize'],
})

/**
 * @param {string[]} headers
 * @param {readonly string[]} fields
 * @returns {Record<string, string>} field -> the header that most likely holds it.
 */
function suggestMapping(headers, fields) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const field of fields) {
    const hit = headers.find((h) => (ALIASES[field] ?? [field]).includes(squash(h)))
    if (hit) out[field] = hit
  }
  return out
}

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
 * @typedef {object} Row
 * @property {number} line Line number in the file (the header is line 1).
 * @property {'valid' | 'invalid' | 'duplicate_in_file' | 'duplicate_existing'} status
 * @property {Record<string, unknown>} [data]
 * @property {string[]} [errors]
 * @property {string} [key] The dedupe key of a valid row.
 */

/**
 * @param {string} resource
 * @param {string[]} headers
 * @param {ImportMapping} mapping
 * @returns {Record<string, number>} field -> column index.
 * @throws {AppError} 400
 */
function columnsOf(resource, headers, mapping) {
  const config = RESOURCES[/** @type {keyof typeof RESOURCES} */ (resource)]
  /** @type {Record<string, number>} */
  const out = {}
  for (const [field, header] of Object.entries(mapping)) {
    if (!config.fields.includes(field))
      throw badRequest(`mapping: "${field}" cannot be imported into a ${resource}.`, 'BAD_MAPPING')
    const at = headers.indexOf(header)
    if (at < 0) throw badRequest(`mapping: the file has no column "${header}".`, 'BAD_MAPPING')
    out[field] = at
  }
  return out
}

/**
 * Validates every row and finds duplicates inside the file (the first occurrence wins). No database access.
 * @param {string} resource
 * @param {string[][]} dataRows Rows without the header.
 * @param {Record<string, number>} columns
 * @returns {Row[]}
 */
function readRows(resource, dataRows, columns) {
  const config = RESOURCES[/** @type {keyof typeof RESOURCES} */ (resource)]
  const seen = new Set()
  return dataRows.map((cells, i) => {
    /** @type {Record<string, string>} */
    const body = {}
    for (const [field, at] of Object.entries(columns)) {
      const value = (cells[at] ?? '').trim()
      if (value !== '') body[field] = value
    }
    const parsed = config.schema.safeParse(body)
    if (!parsed.success) {
      return /** @type {Row} */ ({
        line: i + 2,
        status: 'invalid',
        data: body,
        errors: zodIssuesMessage(parsed.error.issues).split('; '),
      })
    }
    const data = /** @type {Record<string, unknown>} */ (parsed.data)
    const raw = data[config.dedupeBy]
    const key = typeof raw === 'string' && raw ? raw.toLowerCase() : undefined
    if (key !== undefined) {
      if (seen.has(key)) return /** @type {Row} */ ({ line: i + 2, status: 'duplicate_in_file', data, key })
      seen.add(key)
    }
    return /** @type {Row} */ ({ line: i + 2, status: 'valid', data, key })
  })
}

/**
 * Which of these keys already exist in the org (email, or company name, case-insensitively).
 * @param {string} resource
 * @param {unknown} orgId
 * @param {string[]} keys Lowercase.
 * @param {import('mongoose').ClientSession | null} session
 * @returns {Promise<Set<string>>}
 */
async function existingKeys(resource, orgId, keys, session) {
  const config = RESOURCES[/** @type {keyof typeof RESOURCES} */ (resource)]
  const found = new Set()
  const Model = /** @type {import('mongoose').Model<any>} */ (config.Model)
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000)
    const query = Model.find({ orgId, [config.dedupeBy]: { $in: chunk } })
      .select(config.dedupeBy)
      .session(session)
      .lean()
    // Names compare without regard to case; emails are stored lowercase already.
    const docs = await (config.dedupeBy === 'name' ? query.collation({ locale: 'en', strength: 2 }) : query)
    for (const d of docs) found.add(String(d[config.dedupeBy]).toLowerCase())
  }
  return found
}

/**
 * @param {Row} row
 * @returns {Omit<Row, 'key'>} The row as the API shows it: the dedupe key is internal.
 */
function withoutKey(row) {
  const { line, status, data, errors } = row
  return { line, status, data, errors }
}

/**
 * @param {Row[]} rows
 * @param {Set<string>} existing
 * @returns {void} Marks valid rows that already exist as duplicate_existing.
 */
function markExisting(rows, existing) {
  for (const row of rows)
    if (row.status === 'valid' && row.key !== undefined && existing.has(row.key)) row.status = 'duplicate_existing'
}

/**
 * @param {Row[]} rows
 * @returns {{ total: number, valid: number, invalid: number, duplicateInFile: number, duplicateExisting: number }}
 */
function countRows(rows) {
  const n = (/** @type {Row['status']} */ s) => rows.filter((r) => r.status === s).length
  return {
    total: rows.length,
    valid: n('valid'),
    invalid: n('invalid'),
    duplicateInFile: n('duplicate_in_file'),
    duplicateExisting: n('duplicate_existing'),
  }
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

/**
 * Applies a claimed job batch by batch. A batch is one transaction: its records, their audit entries, outbox events and
 * index jobs, and the job's cursor commit together or not at all, so a crash or a failure leaves whole batches.
 * @param {JobDoc} job
 * @param {{ workerId: string, leaseMs?: number, log?: Log }} options
 * @returns {Promise<void>}
 */
export async function runJob(job, { workerId, leaseMs = env.aiJobLeaseMs, log }) {
  const config = RESOURCES[job.resource]
  const actor = /** @type {AuthUser} */ ({ id: String(job.userId), orgId: String(job.orgId), role: job.role })
  const mine = /** @type {import('mongoose').QueryFilter<import('../models/ImportJob.js').ImportJobRecord>} */ ({
    _id: job._id,
    state: 'running',
    lockedBy: workerId,
  })
  try {
    const columns = columnsOf(job.resource, job.headers, /** @type {ImportMapping} */ (job.mapping))
    const rows = readRows(job.resource, parseCsv(job.csv ?? '').slice(1), columns)
    for (let from = job.progress?.cursor ?? 0; from < rows.length; from += limits.batchSize) {
      const batch = rows.slice(from, from + limits.batchSize)
      await ImportJob.db.transaction(async (session) => {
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
    await ImportJob.updateOne(mine, {
      $set: {
        state: 'failed',
        finishedAt: new Date(),
        error: {
          code: 'IMPORT_FAILED',
          message:
            'The import stopped. Records from the batches before it were kept; import the file again to add the rest.',
        },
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
