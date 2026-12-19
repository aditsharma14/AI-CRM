// @ts-check
// The email port: one `sendEmail`, two transports. `console` for development (the link is printed, never in production),
// `smtp` through nodemailer for Mailpit locally and a real provider in production (docs/adr/0035).
import nodemailer from 'nodemailer'

import { loadEmailSettings } from '../config/email.js'
import { env } from '../config/index.js'
import { logger } from '../config/logger.js'

/**
 * @typedef {object} Mail
 * @property {string} to
 * @property {string} subject
 * @property {string} text Plain text; may hold a one-time link, so it is never logged in production.
 */

/** @type {import('nodemailer').Transporter | undefined} */
let smtp

/**
 * The settings as the environment holds them now (cheap: a few reads).
 * @returns {import('../config/email.js').EmailSettings}
 */
export function emailSettings() {
  return loadEmailSettings(process.env, env)
}

/**
 * The origin links in mail point at.
 * @returns {string}
 */
export const appUrl = () => emailSettings().appUrl

/** Forget the SMTP connection (tests; a settings change). */
export function resetEmailTransport() {
  smtp?.close()
  smtp = undefined
}

/**
 * Sends one mail. Throws when the transport fails: the caller decides whether that matters.
 * @param {Mail} mail
 * @returns {Promise<void>}
 */
export async function sendEmail(mail) {
  const settings = emailSettings()
  if (settings.transport === 'smtp') {
    smtp ??= nodemailer.createTransport({
      host: settings.smtpHost,
      port: settings.smtpPort,
      secure: settings.smtpSecure,
      ...(settings.smtpUser ? { auth: { user: settings.smtpUser, pass: settings.smtpPass } } : {}),
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10_000,
    })
    await smtp.sendMail({ from: settings.from, to: mail.to, subject: mail.subject, text: mail.text })
    logger.info({ event: 'email_sent', transport: 'smtp', subject: mail.subject }, 'email sent')
    return
  }
  // Console: who and what, never the body in production (it holds a live token).
  logger.info({ event: 'email_sent', transport: 'console', subject: mail.subject }, 'email (console transport)')
  if (env.nodeEnv !== 'production')
    console.log(`[email] To: ${mail.to}\n[email] Subject: ${mail.subject}\n${mail.text}`)
}

/**
 * Whether a new account must confirm its address before it can sign in: email on, and not switched off with
 * EMAIL_REQUIRE_VERIFICATION=false (reset and invite mail without gating sign-up; the end-to-end suite uses it).
 * @returns {boolean}
 */
export const verificationRequired = () => env.emailEnabled && emailSettings().requireVerification
