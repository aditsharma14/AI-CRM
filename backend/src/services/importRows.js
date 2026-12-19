// @ts-check
// What an import file means: the per-resource config, header aliases, row validation, dedupe keys and counts.
// Pure except existingKeys, which asks the database which keys the org already has.
import { Company, Contact, Lead } from '../models/CRM.js'
import { companyCreate, contactCreate } from '../schemas/crm.js'
import { leadCreate } from '../schemas/leads.js'
import { AppError, badRequest, zodIssuesMessage } from '../utils/http.js'
import { crud as companiesCrud } from './companiesService.js'
import { crud as contactsCrud } from './contactsService.js'
import { crud as leadsCrud } from './leadsService.js'

/** @typedef {import('../schemas/imports.js').ImportMapping} ImportMapping */

/** Mutable on purpose: tests lower them to reach the limits with small files. */
/** A demo visitor may import files up to this many rows (ADR 0032). */
export const DEMO_IMPORT_ROWS = 500

export const limits = {
  importBytes: 5 * 1024 * 1024,
  importRows: 10_000,
  importColumns: 50,
  batchSize: 100,
  exportRows: 50_000,
}

export const RESOURCES = {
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
export const EXPORT_RESOURCE = /** @type {const} */ ({ leads: 'lead', contacts: 'contact', companies: 'company' })

/**
 * @param {string} text
 * @returns {string} Lowercase letters and digits only: "E-mail" and "email" meet.
 */
export const squash = (text) =>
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
export function suggestMapping(headers, fields) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const field of fields) {
    const hit = headers.find((h) => (ALIASES[field] ?? [field]).includes(squash(h)))
    if (hit) out[field] = hit
  }
  return out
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
export function columnsOf(resource, headers, mapping) {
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
export function readRows(resource, dataRows, columns) {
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
export async function existingKeys(resource, orgId, keys, session) {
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
export function withoutKey(row) {
  const { line, status, data, errors } = row
  return { line, status, data, errors }
}

/**
 * @param {Row[]} rows
 * @param {Set<string>} existing
 * @returns {void} Marks valid rows that already exist as duplicate_existing.
 */
export function markExisting(rows, existing) {
  for (const row of rows)
    if (row.status === 'valid' && row.key !== undefined && existing.has(row.key)) row.status = 'duplicate_existing'
}

/**
 * @param {Row[]} rows
 * @returns {{ total: number, valid: number, invalid: number, duplicateInFile: number, duplicateExisting: number }}
 */
export function countRows(rows) {
  const n = (/** @type {Row['status']} */ s) => rows.filter((r) => r.status === s).length
  return {
    total: rows.length,
    valid: n('valid'),
    invalid: n('invalid'),
    duplicateInFile: n('duplicate_in_file'),
    duplicateExisting: n('duplicate_existing'),
  }
}
