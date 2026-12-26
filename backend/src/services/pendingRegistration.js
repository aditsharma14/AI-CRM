// @ts-check
// A registration nobody confirmed (ADR 0044). With email on, registering an address creates an owner and an empty org that
// cannot be signed into until the address is confirmed with the password it was registered with. Anyone can register any
// address, so this is not a claim on it: the address's real owner registering later, or being invited, replaces it.
import Organization from '../models/Organization.js'
import User from '../models/User.js'

/**
 * Pending = unconfirmed, the owner, alone in their org, never signed in, and with a verification mail on record (only a
 * registration made while verification was on has one: an account from before email was switched on is not pending, it is
 * `scripts/backfill-email-verified.js`'s to confirm).
 * @param {string} email
 * @param {import('mongoose').ClientSession | null} [session]
 * @returns {Promise<InstanceType<typeof User> | null>}
 */
export async function findPending(email, session = null) {
  const user = await User.findOne({
    email,
    isEmailVerified: false,
    role: 'owner',
    emailVerificationSentAt: { $exists: true },
  })
    .select('+refreshTokens')
    .session(session)
  if (!user || user.refreshTokens.length > 0) return null
  const others = await User.countDocuments({ orgId: user.orgId, _id: { $ne: user._id } }).session(session)
  return others === 0 ? user : null
}

/**
 * Removes the pending registration for the address, its empty organisation with it.
 * @param {string} email
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<boolean>} Whether there was one.
 */
export async function discardPending(email, session) {
  const user = await findPending(email, session)
  if (!user) return false
  await User.deleteOne({ _id: user._id }, { session })
  await Organization.deleteOne({ _id: user.orgId, ownerId: user._id }, { session })
  return true
}
