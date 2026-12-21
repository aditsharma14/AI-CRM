// @ts-check
// Limits on the endpoints that can cause mail or guess a mailed token (ADR 0035): resending a verification link and using
// one. They share the login throttle's MongoDB counters (so every replica agrees) and its 15-minute fixed window. A
// request over a limit is a 429 for everyone alike, whether or not the address has an account, so the limit leaks nothing.
import { AppError } from '../utils/http.js'
import { throttleIpKey } from '../utils/ipKey.js'
import { accountHash, countAttempt } from './loginThrottleService.js'

/** Requests allowed per 15-minute window. Resend: per address, and per IP across addresses. Verify: per IP only (no account is known until the token matches). */
export const MAIL_LIMITS = { resendAccount: 5, resendIp: 20, verifyIp: 30 }

/**
 * @param {Array<{ key: string, limit: number }>} counters
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED with Retry-After
 */
async function reserve(counters) {
  const results = await Promise.all(counters.map(async (c) => ({ limit: c.limit, ...(await countAttempt(c.key)) })))
  const now = Date.now()
  const waits = results.filter((r) => r.count > r.limit).map((r) => r.expiresAt.getTime() - now)
  if (waits.length === 0) return
  throw new AppError(
    429,
    'RATE_LIMITED',
    'Too many requests. Please wait and try again.',
    Math.max(1, Math.ceil(Math.max(...waits) / 1000)),
  )
}

/**
 * @param {{ email: string, ip: string }} who
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED
 */
export const reserveResend = ({ email, ip }) =>
  reserve([
    { key: `mail-resend-account:${accountHash(email)}`, limit: MAIL_LIMITS.resendAccount },
    { key: `mail-resend-ip:${throttleIpKey(ip)}`, limit: MAIL_LIMITS.resendIp },
  ])

/**
 * @param {{ ip: string }} who
 * @returns {Promise<void>}
 * @throws {AppError} 429 RATE_LIMITED
 */
export const reserveVerify = ({ ip }) =>
  reserve([{ key: `mail-verify-ip:${throttleIpKey(ip)}`, limit: MAIL_LIMITS.verifyIp }])
