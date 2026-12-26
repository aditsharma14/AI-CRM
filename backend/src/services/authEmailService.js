// @ts-check
// The mail that auth sends and the email-verification flow (docs/adr/0035): verify, resend, and the reset and invite mails.
import crypto from 'node:crypto'

import { logger } from '../config/logger.js'
import User from '../models/User.js'
import { badRequest } from '../utils/http.js'
import { hashToken } from '../utils/tokens.js'
import { appUrl, sendEmail } from './emailService.js'

/** A verification link lives a day; a new one may be asked for once a minute per account. */
export const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000
export const RESEND_COOLDOWN_MS = 60 * 1000

/**
 * Sends one mail without letting a transport failure break the request that asked for it. Returns whether it went.
 * @param {import('./emailService.js').Mail} mail
 * @returns {Promise<boolean>}
 */
export async function trySend(mail) {
  try {
    await sendEmail(mail)
    return true
  } catch (err) {
    // The error can name the SMTP host; the recipient and the body (a token) stay out of the log.
    logger.error({ err: { name: /** @type {Error} */ (err).name }, subject: mail.subject }, 'email not sent')
    return false
  }
}

/**
 * Mints a verification token on the user and mails the link. The caller saves nothing: this writes the token itself.
 * @param {{ _id: unknown, email: string, name: string }} user
 * @returns {Promise<void>}
 */
export async function sendVerification(user) {
  const rawToken = crypto.randomBytes(32).toString('hex')
  const now = new Date()
  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        emailVerificationTokenHash: hashToken(rawToken),
        emailVerificationExpires: new Date(now.getTime() + VERIFICATION_TTL_MS),
        emailVerificationSentAt: now,
      },
      $unset: { emailVerificationAttempts: '' },
    },
  )
  await trySend({
    to: user.email,
    subject: 'Confirm your email for Nimbus CRM',
    text: `Hi ${user.name},\n\nConfirm your email address to sign in:\n${appUrl()}/verify-email?token=${rawToken}\n\nThe link works once and expires in 24 hours. If you did not sign up, ignore this mail.\n`,
  })
}

/** Wrong passwords a link survives. The fifth spends it, so the link cannot be used to guess the password. */
export const MAX_VERIFY_ATTEMPTS = 5
const INVALID_LINK = 'This link is invalid, has expired, or the password is not the one chosen when signing up.'

/**
 * Confirms an address. The link is not enough: it also takes the password the registration was made with, so the owner of
 * an address someone else registered cannot turn that person's password on, and the registrant (who never gets the mail)
 * cannot confirm what they do not own (ADR 0044). Single use: the token is cleared by the update that confirms.
 * @param {string} token
 * @param {string} password
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_VERIFICATION_TOKEN (no link, an old one, or a wrong password: one answer)
 */
export async function verifyEmail(token, password) {
  const tokenHash = hashToken(token)
  const user = await User.findOne({
    emailVerificationTokenHash: tokenHash,
    emailVerificationExpires: { $gt: new Date() },
  }).select('+password +emailVerificationTokenHash +emailVerificationAttempts')
  if (!user) throw badRequest(INVALID_LINK, 'INVALID_VERIFICATION_TOKEN')
  if (!(await user.comparePassword(password))) {
    const after = await User.findOneAndUpdate(
      { _id: user._id, emailVerificationTokenHash: tokenHash },
      { $inc: { emailVerificationAttempts: 1 } },
      { returnDocument: 'after' },
    ).select('+emailVerificationAttempts')
    if ((after?.emailVerificationAttempts ?? 0) >= MAX_VERIFY_ATTEMPTS) {
      await User.updateOne(
        { _id: user._id, emailVerificationTokenHash: tokenHash },
        { $unset: { emailVerificationTokenHash: '', emailVerificationExpires: '' } },
      )
    }
    throw badRequest(INVALID_LINK, 'INVALID_VERIFICATION_TOKEN')
  }
  const confirmed = await User.findOneAndUpdate(
    { _id: user._id, emailVerificationTokenHash: tokenHash },
    {
      $set: { isEmailVerified: true },
      $unset: { emailVerificationTokenHash: '', emailVerificationExpires: '', emailVerificationAttempts: '' },
    },
  )
  if (!confirmed) throw badRequest(INVALID_LINK, 'INVALID_VERIFICATION_TOKEN')
}

/** The least time a resend takes to answer, whatever the address: above the work, so the answer's speed says nothing. */
export const RESEND_ANSWER_FLOOR_MS = 60

/**
 * Asks for a new link. Answers the same, at the same moment, for an unknown address, a confirmed one and one asked too
 * soon, so it reveals nothing; the cooldown is one conditional write, so parallel requests send one mail. The mail gets
 * the time up to the floor and no more: a slow mail server must not show through the answer.
 * @param {string} email
 * @returns {Promise<void>}
 */
export async function resendVerification(email) {
  const floor = new Promise((resolve) => setTimeout(resolve, RESEND_ANSWER_FLOOR_MS))
  const cutoff = new Date(Date.now() - RESEND_COOLDOWN_MS)
  const work = (async () => {
    const user = await User.findOneAndUpdate(
      {
        email,
        isEmailVerified: false,
        // Only a registration that was mailed a link has a time here: an account from before email was switched on is
        // not asked to confirm by this route (scripts/backfill-email-verified.js settles those, ADR 0044).
        emailVerificationSentAt: { $lte: cutoff },
      },
      { $set: { emailVerificationSentAt: new Date() } },
      { returnDocument: 'after' },
    )
    if (user) await sendVerification(user)
  })().catch((err) => logger.error({ err: { name: /** @type {Error} */ (err).name } }, 'verification resend failed'))
  await Promise.all([floor, Promise.race([work, floor])])
}

/**
 * @param {string} email
 * @param {string} rawToken
 * @returns {Promise<boolean>}
 */
export const sendPasswordReset = (email, rawToken) =>
  trySend({
    to: email,
    subject: 'Reset your Nimbus CRM password',
    text: `Reset your password:\n${appUrl()}/reset-password?token=${rawToken}\n\nThe link expires in 15 minutes. If you did not ask for it, ignore this mail.\n`,
  })

/**
 * @param {string} email
 * @param {string} rawToken
 * @param {string} orgName
 * @returns {Promise<boolean>}
 */
export const sendInvite = (email, rawToken, orgName) =>
  trySend({
    to: email,
    subject: `You are invited to ${orgName} on Nimbus CRM`,
    text: `You have been invited to join ${orgName}.\nAccept the invite:\n${appUrl()}/invite/${rawToken}\n\nThe link expires in 7 days.\n`,
  })

/**
 * Sent instead of a verification link when someone registers an address that already has an account, so the answer to
 * the registration is the same either way and only the address's owner learns anything.
 * @param {string} email
 * @returns {Promise<boolean>}
 */
export const sendAccountExists = (email) =>
  trySend({
    to: email,
    subject: 'You already have a Nimbus CRM account',
    text: `Someone tried to sign up with this address, which already has an account.\nSign in, or reset your password:\n${appUrl()}/forgot-password\n\nIf it was not you, ignore this mail: nothing was created.\n`,
  })
