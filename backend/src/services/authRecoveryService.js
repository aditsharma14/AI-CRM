// @ts-check
// Joining by invite and recovering a password: accept an invite, request a reset, set a new password.
import crypto from 'node:crypto'

import { env } from '../config/index.js'
import Organization from '../models/Organization.js'
import User, { hashPassword } from '../models/User.js'
import { badRequest } from '../utils/http.js'
import { hashToken } from '../utils/tokens.js'
import { logAdmin } from './activityLogService.js'
import { sendPasswordReset } from './authEmailService.js'
import { isDemoOrg, issueSession } from './authSession.js'
import { verificationRequired } from './emailService.js'
import { assertInviterStillMayInvite } from './inviteGuard.js'

/** @typedef {import('./authSession.js').Session} Session */
/** @typedef {import('./authSession.js').UserDoc} UserDoc */

/**
 * @param {import('../schemas/auth.js').AcceptInviteInput} input
 * @returns {Promise<Session>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_INVITE | EMAIL_TAKEN
 */
export async function acceptInvite({ token, name, password }) {
  const hash = hashToken(token)
  const org = await Organization.findOne({ 'inviteTokens.tokenHash': hash }).select('+inviteTokens')
  const invite = org?.inviteTokens.find((t) => t.tokenHash === hash)
  if (!org || !invite || invite.expiresAt < new Date()) {
    throw badRequest('This invite is invalid or has expired.', 'INVALID_INVITE')
  }

  const existing = await User.findOne({ email: invite.email })
  if (existing) throw badRequest('An account with this email already exists.', 'EMAIL_TAKEN')
  await assertInviterStillMayInvite(org._id, invite)

  // Consuming the invite, creating the user and the first session commit together. The invite is
  // consumed by a conditional $pull, so of two parallel accepts only one can match it; the other
  // (retried after the write conflict) finds it gone.
  return Organization.db.transaction(async (session) => {
    const consumed = await Organization.updateOne(
      { _id: org._id, 'inviteTokens.tokenHash': hash },
      { $pull: { inviteTokens: { tokenHash: hash } } },
      { session },
    )
    if (consumed.modifiedCount !== 1) throw badRequest('This invite is invalid or has expired.', 'INVALID_INVITE')
    // Boundary cast, as in registerOrg.
    const user = /** @type {UserDoc} */ (
      (
        await User.create(
          [{ orgId: org._id, name, email: invite.email, password, role: invite.role, isEmailVerified: true }],
          { session },
        )
      )[0]
    )
    // The join is on the trail as well as the invite (audit R3-10): who came in, with which role, by whose invite.
    await logAdmin(
      {
        orgId: org._id,
        userId: user._id,
        action: 'member_join',
        entityType: 'member',
        entityId: user._id,
        message: `${user.name} joined as ${invite.role}`,
      },
      { session },
    )
    return issueSession(user, { session })
  })
}

/**
 * @param {string} email
 * @returns {Promise<void>} Resolves the same whether or not the email exists.
 */
export async function forgotPassword(email) {
  const user = await User.findOne({ email })
  if (!user) return // never reveal whether an email is registered
  // A demo account's password stays what the README says: no token, nothing logged, and the answer looks the same.
  if (env.demoMode && (await isDemoOrg(user.orgId))) return

  const rawToken = crypto.randomBytes(32).toString('hex')
  user.passwordResetTokenHash = hashToken(rawToken)
  user.passwordResetExpires = new Date(Date.now() + 15 * 60 * 1000)
  await user.save()

  // With email on the link goes by mail (a failed send is logged, the answer stays the same). With it off, development
  // prints it; production never does: logs are kept and shipped, and this line holds a live token.
  if (env.emailEnabled) {
    await sendPasswordReset(email, rawToken)
  } else if (env.nodeEnv !== 'production') {
    console.log(`[authService] Password reset link for ${email}: /reset-password?token=${rawToken}`)
  }
}

/**
 * @param {import('../schemas/auth.js').ResetPasswordInput} input
 * @returns {Promise<{ emailVerified: boolean, message: string }>} Whoever holds the token owns the mailbox, so it is
 *   safe to tell them when the address is still unconfirmed (they can't sign in until it is) and what to do (audit R1-21).
 * @throws {import('../utils/http.js').AppError} 400 INVALID_RESET_TOKEN
 */
export async function resetPassword({ token, password }) {
  // Hashed before the write so that the write is one step: the token is consumed by the same conditional update that sets
  // the password, so of any number of parallel requests with one token exactly one matches (audit R1-08).
  const hashed = await hashPassword(password)
  const user = await User.findOneAndUpdate(
    { passwordResetTokenHash: hashToken(token), passwordResetExpires: { $gt: new Date() } },
    {
      $set: { password: hashed, refreshTokens: [] }, // force re-login on every device
      $unset: { passwordResetTokenHash: '', passwordResetExpires: '' },
    },
    { returnDocument: 'after' },
  )
  if (!user) throw badRequest('This reset link is invalid or has expired.', 'INVALID_RESET_TOKEN')
  const emailVerified = !verificationRequired() || user.isEmailVerified
  return {
    emailVerified,
    message: emailVerified
      ? 'Password changed. Sign in with your new password.'
      : 'Password changed. Your email address is not confirmed yet, so you cannot sign in until it is: sign in once, then ask for a new link.',
  }
}
