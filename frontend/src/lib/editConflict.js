// @ts-check
// Edit dialogs send only what the user changed, with the `updatedAt` they were looking at; a 409 STALE_SAVE then means a
// colleague saved first (backend: crudService.update). These are the pure parts of that rule.

/**
 * The form values the user actually edited: marked dirty by React Hook Form AND different from the saved record (a field
 * the record never had starts as '' in the form and would otherwise count). An untouched field is never sent, so a
 * colleague's change to it survives.
 * @param {Record<string, unknown>} values
 * @param {Record<string, unknown>} dirtyFields
 * @param {Record<string, unknown>} original The record as the dialog opened it.
 * @returns {Record<string, unknown>}
 */
export function changedFields(values, dirtyFields, original) {
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => dirtyFields[key] && plain(values[key]) !== plain(original[key])),
  )
}

/**
 * @param {unknown} error An axios error.
 * @returns {boolean} True for the API's 409 STALE_SAVE.
 */
export function isConflict(error) {
  const res = /** @type {{ response?: { status?: number, data?: { error?: { code?: string } } } }} */ (error)?.response
  return res?.status === 409 && res.data?.error?.code === 'STALE_SAVE'
}

/**
 * How a stored value reads next to the typed one: a populated reference is its id, empty is empty.
 * @param {unknown} value
 * @returns {string}
 */
export function plain(value) {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(plain).sort().join(',')
  if (typeof value === 'object') return String(/** @type {{ _id?: unknown }} */ (value)._id ?? JSON.stringify(value))
  return String(value)
}

/**
 * What a colleague's version differs in, for the fields the user changed.
 * @param {Record<string, unknown>} mine The changed fields as typed.
 * @param {Record<string, unknown>} latest The record as it is now.
 * @returns {{ field: string, mine: string, theirs: string }[]}
 */
export function differences(mine, latest) {
  return Object.keys(mine)
    .filter((field) => plain(mine[field]) !== plain(latest[field]))
    .map((field) => ({ field, mine: plain(mine[field]), theirs: shown(latest[field]) }))
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function shown(value) {
  if (Array.isArray(value)) return value.map(shown).join(', ')
  const named = /** @type {{ name?: string } | null} */ (value)?.name
  return typeof value === 'object' && named ? named : plain(value)
}

/** What each form field is called on screen, so the comparison never shows a name like `companyId`. */
export const FIELD_LABELS = {
  name: 'Name',
  email: 'Email',
  phone: 'Phone',
  source: 'Source',
  status: 'Status',
  title: 'Title',
  value: 'Value',
  currency: 'Currency',
  stageKey: 'Stage',
  probability: 'Probability',
  companyId: 'Company',
  ownerId: 'Owner',
  description: 'Description',
  dueDate: 'Due date',
  startAt: 'Starts',
  endAt: 'Ends',
  priority: 'Priority',
  domain: 'Domain',
  industry: 'Industry',
  size: 'Size',
  body: 'Note',
}

const DATE_FIELDS = new Set(['dueDate', 'startAt', 'endAt'])

/**
 * A value as a person reads it: dates in the local format, empty as "(empty)".
 * @param {string} field
 * @param {string} text The value as `plain` gives it.
 * @returns {string}
 */
export function readable(field, text) {
  if (text === '') return '(empty)'
  if (DATE_FIELDS.has(field) && !Number.isNaN(Date.parse(text))) {
    const date = new Date(text)
    return /T\d/.test(text) ? date.toLocaleString() : date.toLocaleDateString()
  }
  return text
}
