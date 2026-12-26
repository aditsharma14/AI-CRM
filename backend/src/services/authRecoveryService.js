// @ts-check
// Joining by invite and recovering a password: accept an invite, request a reset, set a new password.
import crypto from 'node:crypto'

import { env } from '../config/index.js'
import { logger } from '../config/logger.js'
import Organization from '../models/Organization.js'
import User from '../models/User.js'
import { badRequest } from '../utils/http.js'
import { hashToken } from '../utils/tokens.js'
import { logAdmin } from './activityLogService.js'
import { sendPasswordReset } from './authEmailService.js'
import { isDemoOrg, issueSession } from './authSession.js'
import { resetWithToken } from './credentialService.js'
import { assertInviterStillMayInvite } from './inviteGuard.js'
import { discardPending, findPending } from './pendingRegistration.js'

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
  // An address with only a pending registration is not taken: the invite went to its mailbox, which settles it (ADR 0044).
  if (existing && !(await findPending(invite.email))) {
    throw badRequest('An account with this email already exists.', 'EMAIL_TAKEN')
  }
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
    if (existing) await discardPending(invite.email, session)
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

/** The least time a reset request takes to answer, known address or not (D15): above what the work measured, so it hides it. */
export const RESET_ANSWER_FLOOR_MS = 60

/**
 * @param {string} email
 * @returns {Promise<{ mail?: Promise<void> }>} The mail being sent, when there is one, in an object: an async function would otherwise
 *   wait for a promise it returns, and the caller gives the mail no more time than the floor.
 */
async function startReset(email) {
  // A known and an unknown address do the same work, in the same order, so the answer's speed does not say who has an
  // account (D15): one read, then one write that matches nothing for an address nobody has, and the mail is sent after the
  // answer's work is done and waited for no longer than the floor (an SMTP round trip would otherwise be the difference). Measured in
  // tests/forgot-password-timing.test.js.
  const user = await User.findOne({ email }, { orgId: 1 }).lean()
  const rawToken = crypto.randomBytes(32).toString('hex')
  // A demo account's password stays what the README says: no token, nothing logged, and the answer looks the same.
  const demo = env.demoMode && user ? await isDemoOrg(user.orgId) : false
  const set = demo
    ? { $set: { updatedAt: new Date() } }
    : {
        $set: {
          passwordResetTokenHash: hashToken(rawToken),
          passwordResetExpires: new Date(Date.now() + 15 * 60 * 1000),
        },
      }
  const written = await User.updateOne({ email }, set, { timestamps: false })
  if (!user || demo || written.matchedCount !== 1) return {}

  // With email on the link goes by mail (a failed send is logged, the answer stays the same). With it off, development
  // prints it; production never does: logs are kept and shipped, and this line holds a live token.
  if (env.emailEnabled) {
    return {
      mail: sendPasswordReset(email, rawToken)
        .then(() => undefined)
        .catch((err) => logger.error({ err }, 'password reset mail failed')),
    }
  } else if (env.nodeEnv !== 'production') {
    console.log(`[authService] Password reset link for ${email}: /reset-password?token=${rawToken}`)
  }
  return {}
}

/**
 * @param {string} email
 * @returns {Promise<void>} Resolves the same whether or not the email exists, and no sooner than RESET_ANSWER_FLOOR_MS.
 */
export async function forgotPassword(email) {
  const floor = new Promise((resolve) => setTimeout(resolve, RESET_ANSWER_FLOOR_MS))
  const { mail } = await startReset(email)
  // The mail gets the time up to the floor (a local transport is done long before it), and never more: the answer is then
  // the same moment for every address, and a slow transport keeps going after it.
  await Promise.all([floor, mail ? Promise.race([mail, floor]) : undefined])
}

/**
 * @param {import('../schemas/auth.js').ResetPasswordInput} input
 * @returns {Promise<{ emailVerified: boolean, message: string }>} A reset confirms the address (the link proved the
 *   mailbox, ADR 0044), so there is nothing left to confirm.
 * @throws {import('../utils/http.js').AppError} 400 INVALID_RESET_TOKEN
 */
export async function resetPassword({ token, password }) {
  await resetWithToken(token, password)
  return { emailVerified: true, message: 'Password changed. Sign in with your new password.' }
}
