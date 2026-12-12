// The /api rate limiter: a fixed window per visitor, counted in MongoDB with ONE atomic upsert per request (no read first),
// so every API instance spends the same budget. The visitor is the signed-in user when the access token verifies, else the
// address (`req.ip`, which honours TRUST_PROXY). If MongoDB cannot be reached the request goes through, with a warning and
// api_rate_limit_fail_open_total: a limiter that is down must not take the API down with it (ADR 0028).
import jwt from 'jsonwebtoken'

import { env } from '../config/index.js'
import RateLimitCounter from '../models/RateLimitCounter.js'
import { rateLimitFailOpen } from '../telemetry/metrics.js'
import { AppError } from '../utils/http.js'

const SLACK_MS = 60_000

/**
 * Who this request is counted against.
 * @param {import('express').Request} req
 * @returns {string}
 */
function visitorKey(req) {
  const header = req.headers.authorization
  if (header?.startsWith('Bearer ')) {
    try {
      const payload = /** @type {{ sub?: string }} */ (jwt.verify(header.slice(7), env.jwtAccessSecret))
      if (payload.sub) return `u:${payload.sub}`
    } catch {
      // An invalid or expired token is a guest here; the auth middleware refuses it later.
    }
  }
  return `ip:${req.ip}`
}

/**
 * @param {string} key
 * @param {number} window The window number (now / windowMs, rounded down).
 * @param {number} windowMs
 * @returns {Promise<number>} This request's place in its window.
 */
async function count(key, window, windowMs) {
  const filter = { key: `${key}:${window}` }
  const update = {
    $inc: { count: 1 },
    $setOnInsert: { expiresAt: new Date((window + 1) * windowMs + SLACK_MS) },
  }
  // The driver's collection, not the model: no casting, hooks or document building on every request (the model's work
  // was measured at about 0.8 ms of API CPU per request, bench/k6.md). w:1 and no journal wait for the same reason.
  const options = {
    upsert: true,
    returnDocument: /** @type {const} */ ('after'),
    projection: { count: 1 },
    writeConcern: { w: 1, journal: false },
  }
  try {
    const doc = await RateLimitCounter.collection.findOneAndUpdate(filter, update, options)
    return doc?.count ?? 1
  } catch (err) {
    // Two first requests of a window can both try to insert it: the loser's upsert hits the unique key. Once more
    // finds the winner's document and increments it.
    if (/** @type {{ code?: number }} */ (err).code !== 11000) throw err
    const doc = await RateLimitCounter.collection.findOneAndUpdate(filter, update, options)
    return doc?.count ?? 1
  }
}

/** @type {import('express').RequestHandler} */
export async function apiRateLimiter(req, res, next) {
  const { rateLimitWindowMs: windowMs, rateLimitMax: limit } = env
  const now = Date.now()
  const window = Math.floor(now / windowMs)
  const resetSeconds = Math.max(1, Math.ceil(((window + 1) * windowMs - now) / 1000))
  let used
  try {
    used = await count(visitorKey(req), window, windowMs)
  } catch (err) {
    rateLimitFailOpen.inc()
    req.log?.warn({ err, event: 'rate_limit_fail_open' }, 'rate limiter could not reach MongoDB; request let through')
    return next()
  }
  res.set({
    'RateLimit-Limit': String(limit),
    'RateLimit-Remaining': String(Math.max(0, limit - used)),
    'RateLimit-Reset': String(resetSeconds),
  })
  if (used > limit) {
    res.set('Retry-After', String(resetSeconds))
    return next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please wait a moment and try again.'))
  }
  next()
}
