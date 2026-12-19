// @ts-check
// What every agent tool shares: the ref table the model's numbers resolve through, permission checks and messages.
import { Company, Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import { badRequest, forbidden, notFound } from '../utils/http.js'
import { hasPermission } from '../utils/permissions.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {'lead' | 'deal' | 'contact' | 'company'} RecordType */
/** @typedef {{ ok: true, result: unknown } | { ok: false, error: string }} ToolOutcome */

export const MODELS = /** @type {Record<RecordType, import('mongoose').Model<Record<string, unknown>>>} */ (
  /** @type {unknown} */ ({ lead: Lead, deal: Deal, contact: Contact, company: Company })
)
const TITLE_MAX = 120
export const clip = (/** @type {unknown} */ s, max = TITLE_MAX) => String(s ?? '').slice(0, max)

/**
 * The numbers the model uses for records in one request. `ref` 1 is the first record any tool returned. A ref the table
 * did not hand out resolves to nothing, so the model cannot name a record the user's own queries did not return.
 */
export class RefTable {
  constructor() {
    /** @type {{ type: RecordType, id: string, title: string }[]} */
    this.rows = []
  }

  /**
   * @param {RecordType} type
   * @param {unknown} id
   * @param {string} title
   * @returns {number}
   */
  add(type, id, title) {
    const key = String(id)
    const at = this.rows.findIndex((r) => r.type === type && r.id === key)
    if (at >= 0) return at + 1
    this.rows.push({ type, id: key, title })
    return this.rows.length
  }

  /**
   * @param {number} ref
   * @returns {{ type: RecordType, id: string, title: string } | undefined}
   */
  get(ref) {
    return this.rows[ref - 1]
  }
}

/**
 * A tool failure the model may read (and the user may see in the step chip): short, and never a stack or a query.
 * @param {unknown} err
 * @returns {string}
 */
export function safeMessage(err) {
  const e = /** @type {{ status?: number, message?: string }} */ (err)
  return typeof e?.status === 'number' && e.status < 500 && e.message ? clip(e.message, 200) : 'That step failed.'
}

/**
 * @param {AuthUser} actor
 * @param {'read' | 'write'} action
 * @returns {void}
 * @throws {import('../utils/http.js').AppError} 403
 */
export function need(actor, action) {
  if (!hasPermission(actor.role, 'crm', action)) throw forbidden(`Your role cannot ${action} CRM records.`)
}

/**
 * @param {RefTable} refs
 * @param {number} ref
 * @param {RecordType[]} allowed
 * @returns {{ type: RecordType, id: string, title: string }}
 */
export function resolve(refs, ref, allowed) {
  const row = refs.get(ref)
  if (!row) throw notFound(`There is no record numbered ${ref} in this conversation. Search for it first.`)
  if (!allowed.includes(row.type)) throw badRequest(`Record ${ref} is a ${row.type}, not a ${allowed.join(' or ')}.`)
  return row
}

/**
 * @param {unknown} d
 * @returns {string | undefined}
 */
export const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : undefined)
