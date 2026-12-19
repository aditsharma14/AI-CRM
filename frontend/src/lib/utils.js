// @ts-check
// Formatters (date, currency, initials) and classNames helper.

/**
 * @param {...unknown} parts
 * @returns {string}
 */
export function cn(...parts) {
  return parts.filter(Boolean).join(' ')
}

/**
 * @param {string | number | Date | null | undefined} value
 * @param {Intl.DateTimeFormatOptions} [options]
 * @returns {string}
 */
export function formatDate(value, options = { dateStyle: 'medium' }) {
  if (!value) return '—'
  return new Intl.DateTimeFormat(undefined, options).format(new Date(value))
}

/**
 * @param {string | number | Date | null | undefined} value
 * @returns {string}
 */
export function formatDateTime(value) {
  return formatDate(value, { dateStyle: 'medium', timeStyle: 'short' })
}

/**
 * @param {number | null | undefined} value
 * @param {string} [currency]
 * @returns {string}
 */
export function formatCurrency(value, currency = 'USD') {
  if (value == null) return '—'
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(value)
}

/**
 * @param {string} [name]
 * @returns {string}
 */
export function initials(name = '') {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')
}

export const SAVE_FAILED = "Something went wrong on our side. Your changes weren't saved. Try again."

/**
 * The user-facing message for a failed API call:
 * - 4xx: the server's envelope message ({ error: { message } }), which says what to fix;
 * - 5xx: `serverError`, because the server's own text ("Internal server error") isn't for users;
 * - no response at all: a network message, so a dropped connection isn't blamed on the server.
 * @param {any} err
 * @param {{ serverError?: string }} [options]
 * @returns {string}
 */
export function apiErrorMessage(err, { serverError = 'Something went wrong on our side. Please try again.' } = {}) {
  if (err?.response == null) return "Can't reach the server. Check your connection and try again."
  if (err.response.status >= 500) return serverError
  return err.response.data?.error?.message || serverError
}

/**
 * Splits a 400 VALIDATION_ERROR (`field: message; field: message`, as the backend's validate() writes it) into
 * messages for the `fields` a form shows, and the rest for its alert. Any other error is left whole.
 *   splitFieldErrors(err, ['password']) → { fieldErrors: { password: { message } }, message: 'token: Required' }
 * @param {any} err
 * @param {string[]} fields
 * @param {{ serverError?: string }} [options]
 * @returns {{ fieldErrors: Record<string, { message: string }>, message: string | null }}
 */
export function splitFieldErrors(err, fields, options) {
  if (!err) return { fieldErrors: {}, message: null }
  const envelope = err.response?.data?.error
  if (err.response?.status !== 400 || envelope?.code !== 'VALIDATION_ERROR' || !envelope.message) {
    return { fieldErrors: {}, message: apiErrorMessage(err, options) }
  }
  /** @type {Record<string, { message: string }>} */
  const fieldErrors = {}
  /** @type {string[]} */
  const rest = []
  for (const issue of envelope.message.split('; ')) {
    const [, field, message] = /^([\w.]+): (.+)$/s.exec(issue) ?? []
    if (field && message && fields.includes(field) && !fieldErrors[field]) fieldErrors[field] = { message }
    else rest.push(issue)
  }
  return { fieldErrors, message: rest.length ? rest.join('; ') : null }
}
