// @ts-check
// Roles, frontend permission map, pipeline stages, status enums.

/** @typedef {'owner' | 'admin' | 'manager' | 'member'} Role */
/** @typedef {Exclude<Role, 'owner'>} ManagedRole */
/** @typedef {{ id: string, role: Role }} SessionUserLike Enough of the session user for the checks below. */

export const ROLES = /** @type {const} */ ({ OWNER: 'owner', ADMIN: 'admin', MANAGER: 'manager', MEMBER: 'member' })

// Mirrors backend/src/utils/permissions.js's matrix — coarse enough to hide
// buttons; the API is the real authority.
/** @type {Record<Role, Record<string, string[]>>} */
const MATRIX = {
  [ROLES.OWNER]: {
    org: ['manage'],
    members: ['manage'],
    pipeline: ['configure'],
    crm: ['read', 'write', 'delete'],
    reports: ['view'],
    ai: ['use'],
    integrations: ['manage'],
  },
  [ROLES.ADMIN]: {
    org: [],
    members: ['manage'],
    pipeline: ['configure'],
    crm: ['read', 'write', 'delete'],
    reports: ['view'],
    ai: ['use'],
    integrations: ['manage'],
  },
  [ROLES.MANAGER]: {
    org: [],
    members: [],
    pipeline: [],
    crm: ['read', 'write', 'delete'],
    reports: ['view'],
    ai: ['use'],
    integrations: [],
  },
  [ROLES.MEMBER]: {
    org: [],
    members: [],
    pipeline: [],
    crm: ['read', 'write'],
    reports: ['view'],
    ai: ['use'],
    integrations: [],
  },
}

/**
 * @param {string | null | undefined} role
 * @param {string} resource
 * @param {string} action
 * @returns {boolean}
 */
export function hasPermission(role, resource, action) {
  if (!role || !Object.hasOwn(MATRIX, role)) return false
  // Boundary cast: the hasOwn check above proves it, but tsc does not narrow a string key that way.
  return Boolean(MATRIX[/** @type {Role} */ (role)][resource]?.includes(action))
}

// Mirrors backend/src/policies/ownership.js: managers and above change any
// record in the org; members only records they own. Again UI-only — the API
// answers 403 regardless.
/** @type {Role[]} */
const ORG_WIDE_ROLES = [ROLES.OWNER, ROLES.ADMIN, ROLES.MANAGER]

/**
 * Whether `user` may change `record`. `ownerField` is 'ownerId' for leads,
 * deals, contacts and companies, 'assigneeId' for activities. Works whether
 * the field came back as a raw id or populated ({ _id, name }).
 * @param {SessionUserLike | null | undefined} user
 * @param {Record<string, unknown> | null | undefined} record
 * @param {string} [ownerField]
 * @returns {boolean}
 */
export function canModifyRecord(user, record, ownerField = 'ownerId') {
  if (!user || !record) return false
  if (ORG_WIDE_ROLES.includes(user.role)) return true
  const owner = record[ownerField]
  const ownerId = owner && typeof owner === 'object' && '_id' in owner ? owner._id : owner
  return ownerId != null && String(ownerId) === String(user.id)
}

/**
 * Whether `user` may give a record to someone else (owner, assignee). A member's own records stay theirs: the API strips the
 * field from a member's write, so the form shows the name as text.
 * @param {SessionUserLike | null | undefined} user
 * @returns {boolean}
 */
export const canAssignOwner = (user) => Boolean(user) && ORG_WIDE_ROLES.includes(/** @type {Role} */ (user?.role))

// Mirrors backend/src/policies/membership.js: only the owner manages (or
// grants) admins, the owner row is never managed, and nobody manages
// themselves. UI-only — orgAdminService answers 403/404 regardless.

/**
 * Roles whose holders `user` may re-role or remove, and so the roles they may assign or invite with.
 * @param {SessionUserLike | null | undefined} user
 * @returns {ManagedRole[]}
 */
export function manageableRoles(user) {
  if (user?.role === ROLES.OWNER) return [ROLES.ADMIN, ROLES.MANAGER, ROLES.MEMBER]
  if (user?.role === ROLES.ADMIN) return [ROLES.MANAGER, ROLES.MEMBER]
  return []
}

/**
 * Whether `user` gets role and remove controls on `member`'s row.
 * @param {SessionUserLike | null | undefined} user
 * @param {{ _id: string, role: Role }} member A row of GET /org/members.
 * @returns {boolean}
 */
export function canManageMember(user, member) {
  if (!user || String(member._id) === String(user.id) || member.role === ROLES.OWNER) return false
  return manageableRoles(user).includes(member.role)
}

// Pipeline stages are per org: read them with usePipelineStages() (hooks.js).
// The defaults a new org starts with live only in backend/src/models/Organization.js.

// An org's currency (Settings → Organization). Mirrors backend/src/utils/currencies.js, which refuses anything else.
export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP']

// The win-probability bands of a lead's score chip: hot from 66%, warm from 33%, otherwise cool.
export const SCORE_HOT = 0.66
export const SCORE_WARM = 0.33

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'converted']
// What a form may set (the backend's leadCreate): `converted` is only ever set by the convert action.
export const WRITABLE_LEAD_STATUSES = LEAD_STATUSES.filter((s) => s !== 'converted')

// Webhook event types (the backend's utils/webhookEvents.js; parity.test.js compares the two lists) and the columns a CSV
// import can fill (the backend's services/importService.js: owner and org are never importable).
export const WEBHOOK_EVENTS = [
  'lead.created',
  'lead.updated',
  'lead.deleted',
  'lead.converted',
  'contact.created',
  'contact.updated',
  'contact.deleted',
  'company.created',
  'company.updated',
  'company.deleted',
  'deal.created',
  'deal.updated',
  'deal.deleted',
  'deal.stage_changed',
  'deal.closed',
  'activity.created',
  'activity.updated',
  'activity.deleted',
  'activity.toggled',
  'note.created',
  'note.updated',
  'note.deleted',
  'pipeline.updated',
]

export const IMPORT_FIELDS = {
  lead: [
    ['name', 'Name'],
    ['email', 'Email'],
    ['phone', 'Phone'],
    ['source', 'Source'],
  ],
  contact: [
    ['name', 'Name'],
    ['email', 'Email'],
    ['phone', 'Phone'],
    ['title', 'Title'],
  ],
  company: [
    ['name', 'Name'],
    ['domain', 'Domain'],
    ['industry', 'Industry'],
    ['size', 'Size'],
  ],
}

/** The react-query key of the pending invites (Settings → Members). */
export const INVITES_KEY = ['org', 'invites']
