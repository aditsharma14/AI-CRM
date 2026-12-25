// @ts-check
// Removing a member: the user goes, their records move to a member who stays (ADR 0040), their tokens stop working at once
// (ADR 0036), what they planted is taken back (ADR 0037), and one audit entry says all of it, in one transaction.
import { ActivityLog } from '../models/Logs.js'
import Note from '../models/Note.js'
import User from '../models/User.js'
import { assertNotSelf, manageableRoles, memberMissOrForbidden } from '../policies/membership.js'
import { logAdmin } from './activityLogService.js'
import { describeTaken, takeBackPower } from './memberPowerService.js'
import { describeMoved, lockNewOwner, reassignOwned } from './ownedRecordsService.js'
import { noteRevoked, revoke } from './revocationService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */

/**
 * @param {AuthUser} actor
 * @param {string} userId
 * @param {{ reassignTo?: string }} [options] Who receives the records; the person removing is the default.
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_OWNER, 403, 404 (also for the org owner, who can't be removed)
 */
export async function removeMember(actor, userId, { reassignTo } = {}) {
  assertNotSelf(actor, userId, 'remove yourself')
  const target = reassignTo ?? actor.id
  const user = await User.db.transaction(async (session) => {
    const removed = await User.findOneAndDelete(
      { _id: userId, orgId: actor.orgId, role: { $in: manageableRoles(actor) } },
      { session },
    )
    if (!removed) return null
    const newOwner = await lockNewOwner(actor.orgId, userId, target, session)
    // Their audit entries and notes keep their name, and their tokens stop working now (audit R2-02, ADR 0036).
    await ActivityLog.updateMany(
      { orgId: actor.orgId, userId: removed._id },
      { $set: { userName: removed.name } },
      { session },
    )
    await Note.updateMany(
      { orgId: actor.orgId, authorId: removed._id },
      { $set: { authorName: removed.name } },
      { session },
    )
    await revoke(removed._id, actor.orgId, { session })
    const taken = await takeBackPower(actor.orgId, removed._id, null, session)
    const moved = await reassignOwned(actor.orgId, removed._id, target, session)
    const movedText = describeMoved(moved)
    await logAdmin(
      {
        orgId: actor.orgId,
        userId: actor.id,
        action: 'member_remove',
        entityType: 'member',
        entityId: removed._id,
        message: `Removed ${removed.name} (${removed.role})${movedText ? `; ${movedText} to ${newOwner}` : ''}${describeTaken(taken)}`,
      },
      { session },
    )
    return removed
  })
  if (!user)
    throw await memberMissOrForbidden(User, actor, userId, 'Member not found, or you tried to remove the org owner.')
  noteRevoked(user._id)
}
