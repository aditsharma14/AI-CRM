// @ts-check
// Shared pieces of the form schemas. The backend has the same set in backend/src/utils/validators.js and is the
// authority: parity.test.js runs both on the same inputs, so a rule changed on one side and not the other fails there.
import { z } from 'zod'

export { PASSWORD_HINT, passwordRule } from '../lib/password.js'

/**
 * React Hook Form holds '' for an input the user left empty, never undefined, so a plain `.optional()` would run its
 * format check on ''. This lets '' through as it is, for fields that have a format (email, phone, date, id, enum), and checks
 * anything else against the schema with its own messages. A blank stays '' (not dropped), so clearing the field in an edit
 * really sends the clear: the API reads '' as "clear" in an update and as "not given" in a create (D16).
 * @template {z.ZodType} S
 * @param {S} schema
 * @returns A schema that accepts '' and undefined as they are, and anything else only if `schema` does (its output).
 */
export const optional = (schema) =>
  z
    .unknown()
    .transform((value, ctx) => {
      if (value === '' || value === undefined) return /** @type {z.output<S> | '' | undefined} */ (value)
      const result = schema.safeParse(value)
      if (result.success) return /** @type {z.output<S>} */ (result.data)
      for (const issue of result.error.issues) ctx.addIssue({ ...issue, code: 'custom', message: issue.message })
      return z.NEVER
    })
    .optional()

/**
 * @param {string} message What the field says when it is empty.
 * @returns A required, trimmed string.
 */
export const requiredText = (message) => z.string().trim().min(1, message)

/** Free text that may be blank. A blank stays '' (not omitted), so clearing the field in an edit really clears it. */
export const optionalText = z.string().trim().optional()

// Free text is capped like the backend's validators.js (audit R1-18): a name, title, label or subject is a line, a description
// a paragraph, an email template's body a letter. parity.test.js runs both sides on the same inputs.
export const TITLE_MAX = 200
export const TEXT_MAX = 2000
export const TEMPLATE_BODY_MAX = 10_000
/**
 * @param {string} message What the field says when it is empty.
 * @returns A required, trimmed line of text of at most TITLE_MAX characters.
 */
export const title = (message) => requiredText(message).max(TITLE_MAX, `Must be at most ${TITLE_MAX} characters`)
/** An optional line of text; a blank stays '' like optionalText. */
export const optionalTitle = z.string().trim().max(TITLE_MAX, `Must be at most ${TITLE_MAX} characters`).optional()
/** An optional paragraph. */
export const optionalParagraph = z.string().trim().max(TEXT_MAX, `Must be at most ${TEXT_MAX} characters`).optional()

/** A person's name; 120 is the User model's limit (the backend's NAME_MAX). */
export const NAME_MAX = 120
/**
 * @param {string} message What the field says when it is empty.
 * @returns A required, trimmed name of at most NAME_MAX characters.
 */
export const personName = (message) => requiredText(message).max(NAME_MAX, `Must be at most ${NAME_MAX} characters`)

// Lower case, like the backend's `email`: the address that is sent is the address that is stored.
export const email = z.string().trim().toLowerCase().email()
export const optionalEmail = optional(email)

export const phone = optional(
  z.string().trim().min(6, 'Phone must be 6 to 20 characters').max(20, 'Phone must be 6 to 20 characters'),
)

/** A 24-hex ObjectId, which is what the backend's `objectId` accepts. */
export const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id')
export const optionalObjectId = optional(objectId)

/**
 * @template {readonly [string, ...string[]]} T
 * @param {T} values
 * @returns The enum, accepting '' as omitted.
 */
export const optionalEnum = (values) => optional(z.enum(values))

/**
 * A number typed into a field, which the form holds as a string. Negative is refused. A blank field reads as 0, as it
 * always has.
 * @param {string} message
 * @returns A non-negative number.
 */
export const money = (message) => z.coerce.number().min(0, message)

export const DEAL_VALUE_MAX = 10_000_000_000
/**
 * A deal's value, as the backend's `dealValue`: 0 to 10 billion, at most 2 decimals.
 * @param {string} message What the field says for a negative number.
 * @returns A number in the allowed range.
 */
export const dealValue = (message) =>
  money(message)
    .max(DEAL_VALUE_MAX, 'Value must be at most 10,000,000,000')
    .refine((v) => Number(v.toFixed(2)) === v, 'Value can have at most 2 decimals')

/** The same test as the backend's `z.coerce.date()`: whatever `new Date(value)` can read. */
const isDate = (/** @type {string} */ value) => !Number.isNaN(Date.parse(value))
export const dateInput = z.string().refine(isDate, 'Enter a valid date')
export const optionalDate = optional(dateInput)
/**
 * @param {string} message What the field says when it is empty.
 * @returns A required date or date-time string.
 */
export const requiredDate = (message) => z.string().min(1, message).refine(isDate, 'Enter a valid date')
