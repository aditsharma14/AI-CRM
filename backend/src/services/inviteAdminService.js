// @ts-check
// Pending invites: list them and revoke one, so an invite sent to a mistyped address doesn't stay good for seven days.
import Organization from '../models/Organization.js'
import { manageableRoles } from '../policies/membership.js'
import { forbidden, notFound } from '../utils/http.js'
import { logBulk } from './activityLogService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */

/**
 * @typedef {object} PendingInvite
 * @property {string} id
 * @property {string} email
 * @property {import('../types/index.js').Role} role
 * @property {Date} expiresAt
 * @property {Date} createdAt
 */

/**
 * The org's invites that can still be accepted, oldest first. Never the token or its hash: the link was only ever in the
 * invite's own response (or its mail).
 * @param {string} orgId
 * @returns {Promise<PendingInvite[]>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function listInvites(orgId) {
  const org = await Organization.findById(orgId).select('+inviteTokens')
  if (!org) throw notFound('Organization not found.')
  const now = Date.now()
  return org.inviteTokens
    .filter((i) => i.expiresAt.getTime() > now)
    .map((i) => ({
      id: String(i._id),
      email: i.email,
      role: i.role,
      expiresAt: i.expiresAt,
      createdAt: /** @type {Date} */ (i.createdAt),
    }))
    .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime())
}

/**
 * Removes one invite, with its audit entry, in one transaction. One role-scoped atomic write, like removing a member: the
 * actor may only touch invites for roles they may grant (the owner: every role; an admin: manager and member, so an admin
 * can't undo an invite only the owner may send). On a miss, 404 if the org has no such invite, else 403.
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 403, 404
 */
export async function revokeInvite(actor, id) {
  const removed = await Organization.db.transaction(async (session) => {
    const before = await Organization.findOneAndUpdate(
      { _id: actor.orgId, inviteTokens: { $elemMatch: { _id: id, role: { $in: manageableRoles(actor) } } } },
      { $pull: { inviteTokens: { _id: id } } },
      { session, returnDocument: 'before' },
    ).select('+inviteTokens')
    const invite = before?.inviteTokens.find((i) => String(i._id) === String(id))
    if (!invite) return null
    await logBulk(
      {
        orgId: actor.orgId,
        userId: actor.id,
        action: 'invite_revoked',
        message: `Revoked the ${invite.role} invite for ${invite.email}.`,
      },
      { session },
    )
    return invite
  })
  if (removed) return
  const exists = await Organization.exists({ _id: actor.orgId, 'inviteTokens._id': id })
  throw exists ? forbidden('Only the owner can revoke an admin invite.') : notFound('Invite not found.')
}
