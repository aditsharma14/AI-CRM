// @ts-check
// An invite is only as good as the person who issued it: it is refused when they were removed, or lost the power to grant
// its role (audit R3-01). The pull on removal and demotion normally takes it first; this covers a race and older data.
import User from '../models/User.js'
import { manageableRoles } from '../policies/membership.js'
import { badRequest } from '../utils/http.js'

/**
 * @param {import('mongoose').Types.ObjectId} orgId
 * @param {{ invitedBy?: import('mongoose').Types.ObjectId | null, role: string }} invite
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_INVITE
 */
export async function assertInviterStillMayInvite(orgId, invite) {
  if (!invite.invitedBy) return // issued before the issuer was recorded
  const inviter = await User.findOne({ _id: invite.invitedBy, orgId }).select('role').lean()
  const mayGrant =
    inviter &&
    manageableRoles({ id: String(inviter._id), orgId: String(orgId), role: inviter.role }).includes(
      /** @type {'admin' | 'manager' | 'member'} */ (invite.role),
    )
  if (!mayGrant) throw badRequest('This invite is invalid or has expired.', 'INVALID_INVITE')
}
