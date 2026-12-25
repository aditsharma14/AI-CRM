// @ts-check
// Shared Zod schema fragments (pagination, ObjectId, email/phone).
import mongoose from 'mongoose'
import { z } from 'zod'

import { CURRENCIES } from './currencies.js'

// RHF always sends '' for an untouched optional text input, never undefined —
// so a plain `.optional()` (which only accepts undefined) rejects it. These
// preprocess '' to undefined first, so "left blank" behaves as "omitted".
/**
 * @param {unknown} v
 * @returns {unknown}
 */
const emptyToUndefined = (v) => (v === '' ? undefined : v)

/**
 * @template {z.ZodType} S
 * @param {S} schema
 * @returns The same output type as `schema.optional()` (inferred: z.ZodPreprocess<z.ZodOptional<S>>).
 */
const optional = (schema) => z.preprocess(emptyToUndefined, schema.optional())

/**
 * A blank string, or null, is "clear this field".
 * @param {unknown} v
 * @returns {unknown}
 */
const blankToNull = (v) => (v === null || (typeof v === 'string' && v.trim() === '') ? null : v)

/**
 * For an UPDATE only: '' and null both mean "clear this field" (the crud factory unsets it), anything else is the schema's own
 * value. A create keeps `optional`: there '' means "not given" (imports and forms), and there is nothing to clear.
 * Required fields and owners never use it: for them a blank or null is a 400.
 * @template {z.ZodType} S
 * @param {S} schema
 * @returns The schema's output, or null.
 */
export const clearable = (schema) => z.preprocess(blankToNull, schema.nullable().optional())

/**
 * Any schema, where '' in a create is "not given".
 * @template {z.ZodType} S
 * @param {S} schema
 * @returns The same output type as `schema.optional()`.
 */
export const optionalOf = (schema) => optional(schema)

/**
 * An optional enum where '' means "left blank", like every optional* helper here (§7.1): the company form sends
 * size: '' for an untouched select.
 * @template {readonly [string, ...string[]]} T
 * @param {T} values
 * @returns The enum, accepting '' as omitted (z.ZodPreprocess<z.ZodOptional<z.ZodEnum>>).
 */
export const optionalEnum = (values) => optional(z.enum(values))

export const objectId = z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid id')
export const optionalObjectId = optional(objectId)

const page = z.coerce.number().int().min(1).default(1)
const limit = z.coerce.number().int().min(1).max(100).default(20)

/** Pagination only, for lists that take no filters. Strict, like listQuery. */
export const paginationQuery = z.object({ page, limit }).strict()

// Filter value fragments. Each accepts exactly one scalar string, so a
// repeated key (?a=1&a=2 → array) or anything operator-shaped fails here.
export const isoDate = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'must be a date')
export const booleanParam = z.enum(['true', 'false']).transform((v) => v === 'true')
/** Pipeline stage keys are org-defined, so a pattern, not an enum. */
// A deal value: 0 to 10 billion, at most 2 decimals (all supported currencies have 2). The bound keeps every stage total
// exactly summable: a value like 1e300 used to swallow every other deal in its total (it read as 0). "At most 2
// decimals" is decided on the number's own decimal text: a 2-decimal amount is the double nearest to it, so rounding to 2
// places gives the same double back; any more digits do not (a tolerance on `v * 100` refused valid amounts).
export const DEAL_VALUE_MAX = 10_000_000_000
export const dealValue = z
  .number()
  .min(0)
  .max(DEAL_VALUE_MAX, `must be at most ${DEAL_VALUE_MAX}`)
  .refine((v) => Number(v.toFixed(2)) === v, 'must have at most 2 decimals')

// What an editor was looking at: the record's `updatedAt`, as the API gave it. A PATCH that carries it is refused with a
// 409 if the record has changed since; one that omits it is applied as before (older API clients keep working).
export const ifUpdatedAt = z.iso.datetime().optional()

export const currency = z.enum(CURRENCIES, `must be one of ${CURRENCIES.join(', ')}`)

export const stageKeyParam = z.string().regex(/^[a-z0-9_-]{1,40}$/, 'must be a stage key (a-z, 0-9, _ or -)')

/**
 * What a resource's list endpoint accepts beyond page/limit. The same spec
 * feeds the route's schema (listQuery) and the service's buildListQuery
 * options, so the two can't drift apart again.
 * @template {z.ZodRawShape} [F=z.ZodRawShape]
 * @typedef {object} ListSpec
 * @property {F} filters Allowlisted equality filters, each a scalar schema.
 * @property {string[]} [sort] Sortable fields; `?sort=field` or `-field`. Omit to accept no `sort`.
 * @property {boolean} [search] Accept `?q=` (the model needs a text index).
 * @property {boolean} [dateRange] Accept `?dateFrom=&dateTo=` (inclusive).
 * @property {boolean} [cursor] Cursor pagination (`?cursor=`, utils/cursor.js) instead of `?page=`: for lists too
 *   long to count or skip through (leads, deals). `?page=` is then a 400.
 */

// The type-level shape of every list query. Which of sort/q/dateFrom/dateTo
// a resource really accepts is decided at runtime from its spec; to the
// types they're simply optional strings that may be absent.
const listBase = {
  page,
  limit,
  cursor: z.string().max(200).optional(),
  sort: z.string().optional(),
  q: z.string().optional(),
  dateFrom: isoDate.optional(),
  dateTo: isoDate.optional(),
}

/**
 * A strict list-query schema: anything not in the spec (an unknown key, a
 * bad value, `status[$ne]`, a repeated key, an unsupported sort) is a 400.
 * Stripping would silently ignore it, which is how filters went missing
 * for leads, deals, contacts, companies, notes and notifications.
 * @template {z.ZodRawShape} F
 * @param {ListSpec<F>} spec
 * @returns {z.ZodObject<typeof listBase & F>}
 */
export function listQuery({ filters, sort, search = false, dateRange = false, cursor = false }) {
  /** @type {Record<string, z.core.$ZodType>} */
  const shape = cursor ? { cursor: listBase.cursor, limit, ...filters } : { page, limit, ...filters }
  if (sort?.length) {
    // Boundary cast: z.enum wants a non-empty tuple; the length check proves it.
    const values = /** @type {[string, ...string[]]} */ (sort.flatMap((f) => [f, `-${f}`]))
    shape.sort = z.enum(values).optional()
  }
  if (search) shape.q = listBase.q
  if (dateRange) Object.assign(shape, { dateFrom: listBase.dateFrom, dateTo: listBase.dateTo })
  // Boundary cast: the runtime shape is a subset of listBase & F (see listBase).
  return /** @type {z.ZodObject<typeof listBase & F>} */ (/** @type {unknown} */ (z.object(shape).strict()))
}

export const email = z.string().trim().toLowerCase().email()
export const optionalEmail = optional(email)

export const phoneValue = z.string().trim().min(6).max(20)
export const phone = optional(phoneValue)

/** A person's name. 120 is the User model's maxlength: say it here, by field, before anything is written. */
export const NAME_MAX = 120
export const personName = z.string().trim().min(1).max(NAME_MAX)

// Free text is capped so a request can't store a 90,000-character name (audit R1-18). The frontend's fragments.js has the same numbers
// and parity.test.js runs both. A name, title, label or subject is a line; a description is a paragraph; a template body is a letter.
export const TITLE_MAX = 200
export const TEXT_MAX = 2000
export const TEMPLATE_BODY_MAX = 10_000
export const AVATAR_URL_MAX = 2048
/** A required line of text: a record's name or title, a label, a subject. */
export const title = z.string().trim().min(1).max(TITLE_MAX)
/** An organisation's name: two characters at least, a line at most. */
export const orgName = z.string().trim().min(2).max(TITLE_MAX)
/** An optional line of text (a blank stays blank, like the other optional text fields here). */
export const optionalTitle = optional(z.string().trim().max(TITLE_MAX))
/** An optional paragraph. */
export const optionalText = optional(z.string().trim().max(TEXT_MAX))

// z.coerce.date() turns '' into an *invalid* Date (rather than failing type
// checking outright), so the empty-string-to-undefined preprocess still
// has to run first — same fix, same reason, one more field type.
export const optionalDate = optional(z.coerce.date())

// The one rule for setting a password (register, accept invite, reset, change); login only checks it's present,
// so passwords set before a rule change still work. Mirrored by frontend/src/lib/password.js.
// - Length in characters (code points), not UTF-16 units: '😀'.length is 2.
// - Not only whitespace, but never trimmed: the stored password is exactly what was typed.
// - bcrypt hashes only the first 72 bytes and silently ignores the rest, so a longer one is refused. Bytes, not
//   characters: 'é' is 2 bytes and '😀' is 4.
export const PASSWORD_MAX_BYTES = 72
export const password = z
  .string()
  .refine((value) => [...value].length >= 8, 'must be at least 8 characters')
  .refine((value) => value.trim() !== '', 'must not be only whitespace')
  .refine((value) => Buffer.byteLength(value, 'utf8') <= PASSWORD_MAX_BYTES, 'must be at most 72 bytes')
