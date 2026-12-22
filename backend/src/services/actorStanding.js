// @ts-check
// An admin write must still be allowed to its actor when it commits, not only when the request was read (audit N5-01,
// ADR 0037). `auth` judges the token once, from a cache; a removal or a demotion that commits while a request is in
// flight would otherwise be passed unseen. Touching the actor's own row inside the write's transaction makes the two
// writes conflict on one document, so one of them retries and sees the other.
import User from '../models/User.js'
import { manageableRoles } from '../policies/membership.js'
import { unauthorized } from '../utils/http.js'
import { hasPermission, ROLES } from '../utils/permissions.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('../types/index.js').Role} Role */

/**
 * The roles that may do `resource:action`, narrowed to those that may grant `grant` when it is given.
 * @param {import('../utils/permissions.js').PermissionResource} resource
 * @param {import('../utils/permissions.js').PermissionAction} action
 * @param {string} [grant] A role being handed out (an invite).
 * @returns {Role[]}
 */
export function rolesThatMay(resource, action, grant) {
  return ROLES.filter(
    (r) =>
      hasPermission(r, resource, action) &&
      (grant === undefined || manageableRoles({ id: '', orgId: '', role: r }).includes(/** @type {never} */ (grant))),
  )
}

/**
 * Writes the actor's row (one `updatedAt`) in the caller's transaction, only while they are still a member with a role
 * that may do the thing.
 * @param {AuthUser} actor
 * @param {Role[]} roles
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 401 when they were removed or lost the role.
 */
export async function assertActorStillMay(actor, roles, session) {
  const touched = await User.updateOne(
    { _id: actor.id, orgId: actor.orgId, role: { $in: roles } },
    { $set: { updatedAt: new Date() } },
    { session },
  )
  if (touched.matchedCount !== 1) throw unauthorized('Invalid or expired access token.')
}
