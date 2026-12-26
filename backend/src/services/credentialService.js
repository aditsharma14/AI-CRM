// @ts-check
// Changing or resetting a password cuts off everything signed before it (plan 80 D12 to D14, ADR 0041). One conditional
// update in one transaction: the new hash, the raised `tokenVersion`, every refresh token and reset link gone, the
// revocation row that makes this and every other replica refuse the older access tokens, and the audit entry. A token
// signed after it carries the new version, so a sign-in in the same second works. Never a secret in the entry.
import User, { hashPassword } from '../models/User.js'
import { badRequest, conflict, notFound } from '../utils/http.js'
import { hashToken } from '../utils/tokens.js'
import { logAdmin } from './activityLogService.js'
import { clearAccountThrottle } from './loginThrottleService.js'
import { noteRevoked, revoke } from './revocationService.js'

/**
 * @param {import('mongoose').QueryFilter<import('../models/User.js').UserRecord>} filter The user, as the caller read them.
 * @param {string} hashed The new password's hash.
 * @param {'password_change' | 'password_reset'} action
 * @returns {Promise<InstanceType<typeof User> | null>} The user after the change, or null when nobody matched any more.
 */
async function commit(filter, hashed, action) {
  const user = await User.db.transaction(async (session) => {
    const changed = await User.findOneAndUpdate(
      filter,
      {
        // Sign in again on every device. A reset also confirms the address: the link proved the mailbox and the password is
        // the one its holder just chose (ADR 0044).
        $set:
          action === 'password_reset'
            ? { password: hashed, refreshTokens: [], isEmailVerified: true }
            : { password: hashed, refreshTokens: [] },
        // A link asked for before is dead too, a confirmation link with it.
        $unset: {
          passwordResetTokenHash: '',
          passwordResetExpires: '',
          ...(action === 'password_reset' && {
            emailVerificationTokenHash: '',
            emailVerificationExpires: '',
            emailVerificationAttempts: '',
          }),
        },
        $inc: { tokenVersion: 1 },
      },
      { returnDocument: 'after', session },
    )
    if (!changed) return null
    await revoke(changed._id, changed.orgId, { session, minVersion: changed.tokenVersion })
    await logAdmin(
      {
        orgId: changed.orgId,
        userId: changed._id,
        action,
        entityType: 'member',
        entityId: changed._id,
        message: action === 'password_change' ? 'Changed their password' : 'Reset their password with an emailed link',
      },
      { session },
    )
    return changed
  })
  if (user) noteRevoked(user._id, { minVersion: user.tokenVersion })
  return user
}

/**
 * The signed-in user changes their own password. Every token signed before it stops working, this one included.
 * @param {string} userId
 * @param {import('../schemas/org.js').PasswordChangeInput} input
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_PASSWORD, 404, 409 CONFLICT (another change won)
 */
export async function changePassword(userId, { currentPassword, newPassword }) {
  const user = await User.findById(userId).select('+password')
  if (!user) throw notFound('Account not found.')
  if (!(await user.comparePassword(currentPassword))) {
    throw badRequest('Current password is incorrect.', 'INVALID_PASSWORD')
  }
  // Matched on the hash that was checked: of two changes at once, the second finds a different hash and is refused.
  const done = await commit(
    { _id: user._id, password: user.password },
    await hashPassword(newPassword),
    'password_change',
  )
  if (!done) throw conflict('Your password was changed by another request. Sign in again.')
}

/**
 * Sets a new password from an emailed link. The link is spent by the same update that sets the password, so of any number
 * of parallel requests exactly one matches (audit R1-08).
 * @param {string} token The raw token from the link.
 * @param {string} password
 * @returns {Promise<InstanceType<typeof User>>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_RESET_TOKEN
 */
export async function resetWithToken(token, password) {
  const hashed = await hashPassword(password)
  const user = await commit(
    { passwordResetTokenHash: hashToken(token), passwordResetExpires: { $gt: new Date() } },
    hashed,
    'password_reset',
  )
  if (!user) throw badRequest('This reset link is invalid or has expired.', 'INVALID_RESET_TOKEN')
  // Proof of the mailbox: this person must be able to sign in with the new password (ADR 0042).
  await clearAccountThrottle(user.email)
  return user
}
