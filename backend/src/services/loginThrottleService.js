// @ts-check
// Login throttle: three failure counters in MongoDB (so every API replica shares them) in a fixed 15-minute window.
// A login reserves one attempt on all three before bcrypt runs, so a burst of parallel guesses can't all pass a
// check-then-count gap; a success hands its attempt back. Blocked requests cost no bcrypt.
import crypto from 'node:crypto'

import { env } from '../config/index.js'
import LoginAttempt from '../models/LoginAttempt.js'
import { loginThrottled } from '../telemetry/metrics.js'
import { AppError } from '../utils/http.js'
import { throttleIpKey } from '../utils/ipKey.js'

/**
 * Failures allowed per window before a 429. Per (account, IP): a person who forgot a password, from one place.
 * Per account across all IPs: limits guessing spread over many addresses. Per IP across all accounts: high enough that
 * an office or campus behind one NAT stays usable.
 */
export const LOGIN_LIMITS = { accountIp: 5, account: 20, ip: 50 }

export const LOGIN_WINDOW_MS = 15 * 60 * 1000

/** @typedef {{ email: string, ip: string }} Subject */
/** @typedef {{ key: string, limit: number }} Counter */

/**
 * A keyed hash of the address, so no counter document holds the address itself.
 * @param {string} email
 * @returns {string}
 */
export function accountHash(email) {
  return crypto.createHmac('sha256', env.loginThrottleKey).update(email.trim().toLowerCase()).digest('hex').slice(0, 32)
}

/**
 * The three counters one login attempt touches. The account part is a keyed hash, so the collection never holds an
 * email address (and a dump of it can't be matched against a list of emails without the server's LOGIN_THROTTLE_KEY).
 * @param {Subject} subject
 * @returns {{ accountIp: Counter, account: Counter, ip: Counter }}
 */
function countersFor({ email, ip: address }) {
  const hash = accountHash(email)
  // An IPv6 visitor is counted by its /64, IPv4 by address (utils/ipKey.js).
  const ip = throttleIpKey(address)
  return {
    accountIp: { key: `account-ip:${hash}:${ip}`, limit: LOGIN_LIMITS.accountIp },
    account: { key: `account:${hash}`, limit: LOGIN_LIMITS.account },
    ip: { key: `ip:${ip}`, limit: LOGIN_LIMITS.ip },
  }
}

/**
 * One atomic step: count this attempt, starting a new window if there is none or the last one ended. Uses the
 * database's clock ($$NOW) so replicas with different clocks agree. Two first attempts racing to create the document
 * can collide on the unique key once; the retry then finds it.
 * @param {string} key
 * @returns {Promise<{ count: number, expiresAt: Date }>}
 */
export async function countAttempt(key) {
  const live = { $gt: ['$expiresAt', '$$NOW'] }
  const update = [
    {
      $set: {
        count: { $cond: [live, { $add: ['$count', 1] }, 1] },
        expiresAt: { $cond: [live, '$expiresAt', { $add: ['$$NOW', LOGIN_WINDOW_MS] }] },
      },
    },
  ]
  for (let attempt = 0; ; attempt += 1) {
    try {
      const doc = await LoginAttempt.collection.findOneAndUpdate({ key }, update, {
        upsert: true,
        returnDocument: 'after',
      })
      return /** @type {{ count: number, expiresAt: Date }} */ (/** @type {unknown} */ (doc))
    } catch (err) {
      if (attempt === 0 && /** @type {{ code?: number }} */ (err).code === 11000) continue
      throw err
    }
  }
}

/**
 * Counts this login attempt against all three limits and refuses it if any is over.
 * @param {Subject} subject
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 429 LOGIN_RATE_LIMITED, with the seconds until the longest window ends
 */
export async function reserveLoginAttempt(subject) {
  const counters = Object.values(countersFor(subject))
  const results = await Promise.all(counters.map(async (c) => ({ limit: c.limit, ...(await countAttempt(c.key)) })))
  const now = Date.now()
  const waits = results.filter((r) => r.count > r.limit).map((r) => r.expiresAt.getTime() - now)
  if (waits.length === 0) return
  loginThrottled.inc()
  throw new AppError(
    429,
    'LOGIN_RATE_LIMITED',
    'Too many failed sign-in attempts. Please wait and try again.',
    Math.max(1, Math.ceil(Math.max(...waits) / 1000)),
  )
}

/**
 * A correct password: clears the (account, IP) counter, and gives back this attempt on the other two (they count
 * failures, and a success is not one). The account-wide and IP-wide counters are never cleared.
 * @param {Subject} subject
 * @returns {Promise<void>}
 */
export async function recordLoginSuccess(subject) {
  const { accountIp, account, ip } = countersFor(subject)
  await Promise.all([
    LoginAttempt.deleteOne({ key: accountIp.key }),
    LoginAttempt.updateOne({ key: account.key, count: { $gt: 0 } }, { $inc: { count: -1 } }),
    LoginAttempt.updateOne({ key: ip.key, count: { $gt: 0 } }, { $inc: { count: -1 } }),
  ])
}

/**
 * A successful password reset (proof of the mailbox): the guesses made against the old password are worth nothing against
 * the new one, so this account's own counters go: the account-wide one and every (account, IP) one. An IP's counter stays,
 * and so does every other account's, so nobody else gets another guess (ADR 0042).
 * @param {string} email
 * @returns {Promise<void>}
 */
export async function clearAccountThrottle(email) {
  const hash = accountHash(email)
  await Promise.all([
    LoginAttempt.deleteOne({ key: `account:${hash}` }),
    // `hash` is hex, so it needs no escaping in a pattern; the key index serves the anchored prefix.
    LoginAttempt.deleteMany({ key: { $regex: `^account-ip:${hash}:` } }),
  ])
}
