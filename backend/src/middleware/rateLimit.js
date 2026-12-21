// @ts-check
// The /api rate limiter: a fixed window per visitor, counted in MongoDB so every API instance spends one budget. The visitor
// is the signed-in user when the access token verifies, else the address (`req.ip`, which honours TRUST_PROXY).
// Limits of 20 and more are counted IN PROCESS and flushed to MongoDB in batches (one atomic $inc per visitor per batch,
// no read on the request path): approximate, with a bounded overshoot of instances x batch (ADR 0028). Smaller limits are
// counted exactly, one atomic upsert per request. If MongoDB cannot be reached the request goes through, with a warning
// and api_rate_limit_fail_open_total: a limiter that is down must not take the API down with it.
import jwt from 'jsonwebtoken'

import { env } from '../config/index.js'
import { logger } from '../config/logger.js'
import RateLimitCounter from '../models/RateLimitCounter.js'
import { rateLimitFailOpen } from '../telemetry/metrics.js'
import { AppError } from '../utils/http.js'
import { throttleIpKey } from '../utils/ipKey.js'

const SLACK_MS = 60_000

/**
 * Who this request is counted against, and whether they are a demo visitor (the token's `demo` claim) who gets the
 * stricter limit while DEMO_MODE is on (ADR 0032).
 * @param {import('express').Request} req
 * @returns {{ key: string, demo: boolean }}
 */
function visitor(req) {
  const header = req.headers.authorization
  if (header?.startsWith('Bearer ')) {
    try {
      const payload = /** @type {{ sub?: string, demo?: boolean }} */ (jwt.verify(header.slice(7), env.jwtAccessSecret))
      if (payload.sub) return { key: `u:${payload.sub}`, demo: payload.demo === true }
    } catch {
      // An invalid or expired token is a guest here; the auth middleware refuses it later.
    }
  }
  // An IPv6 visitor counts by its /64 (audit R2-05): one host can use any address of it.
  return { key: `ip:${throttleIpKey(req.ip ?? '')}`, demo: false }
}

/**
 * Adds `by` to a visitor's counter for a window, in ONE atomic upsert, and returns the shared total.
 * @param {string} id `<visitor>:<window>`, also the document's _id.
 * @param {number} window The window number (now / windowMs, rounded down).
 * @param {number} windowMs
 * @param {number} by
 * @returns {Promise<number>}
 */
async function add(id, window, windowMs, by) {
  // The counter's _id is the string `<visitor>:<window>` (the model declares it so); the driver's Document type says ObjectId.
  const filter = /** @type {import('mongodb').Filter<import('mongodb').Document>} */ (
    /** @type {unknown} */ ({ _id: id })
  )
  const update = {
    $inc: { count: by },
    $setOnInsert: { expiresAt: new Date((window + 1) * windowMs + SLACK_MS) },
  }
  // The driver's collection, not the model: no casting, hooks or document building on every request (the model's work
  // was measured at about 0.8 ms of API CPU per request). w:1 and no journal wait for the same reason.
  const options = {
    upsert: true,
    returnDocument: /** @type {const} */ ('after'),
    projection: { count: 1 },
    writeConcern: { w: 1, journal: false },
  }
  try {
    const doc = await RateLimitCounter.collection.findOneAndUpdate(filter, update, options)
    return doc?.count ?? by
  } catch (err) {
    // Two first requests of a window can both try to insert it: the loser's upsert hits the _id. Once more
    // finds the winner's document and increments it.
    if (/** @type {{ code?: number }} */ (err).code !== 11000) throw err
    const doc = await RateLimitCounter.collection.findOneAndUpdate(filter, update, options)
    return doc?.count ?? by
  }
}

/**
 * What this process knows about one visitor in one window.
 * @typedef {{ window: number, windowMs: number, shared: number, pending: number, inflight: number, flushing: boolean }} Local
 */
/** @type {Map<string, Local>} */
const local = new Map()
const FLUSH_EVERY_MS = 1000
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer

function failOpen(/** @type {unknown} */ err, /** @type {{ warn: Function } | undefined} */ log) {
  rateLimitFailOpen.inc()
  ;(log ?? logger).warn(
    { err, event: 'rate_limit_fail_open' },
    'rate limiter could not reach MongoDB; request let through',
  )
}

/**
 * Sends what this process has counted for a visitor and learns what the others have counted. Never throws.
 * @param {string} id
 * @param {Local} state
 */
async function flush(id, state) {
  if (state.flushing || state.pending === 0) return
  state.flushing = true
  state.inflight = state.pending
  state.pending = 0
  try {
    state.shared = await add(id, state.window, state.windowMs, state.inflight)
  } catch (err) {
    // The batch is dropped: the request path went on admitting meanwhile, and an outage must not pile up memory.
    failOpen(err, undefined)
  } finally {
    state.inflight = 0
    state.flushing = false
  }
}

/** Once a second: flush every visitor with something pending, and forget windows that are over. */
function sweep() {
  for (const [id, state] of local) {
    void flush(id, state)
    if (Math.floor(Date.now() / state.windowMs) > state.window && state.pending === 0 && !state.flushing)
      local.delete(id)
  }
  if (local.size === 0 && timer) {
    clearInterval(timer)
    timer = undefined
  }
}

/** Flushes everything now (shutdown, and tests). */
export async function flushRateLimiter() {
  await Promise.all([...local].map(([id, state]) => flush(id, state)))
}

/**
 * One request's place in its window.
 * @param {string} visitor
 * @param {number} window
 * @param {number} windowMs
 * @param {number} limit
 * @returns {Promise<number>}
 */
async function used(visitor, window, windowMs, limit) {
  const id = `${visitor}:${window}`
  const batch = Math.floor(limit / 10)
  let state = local.get(id)
  if (!state && (batch < 2 || local.size >= env.rateLimitMaxTracked)) return add(id, window, windowMs, 1)
  if (!state) {
    state = { window, windowMs, shared: 0, pending: 0, inflight: 0, flushing: false }
    local.set(id, state)
    timer ??= setInterval(sweep, FLUSH_EVERY_MS).unref()
  }
  state.pending++
  if (state.pending >= batch) void flush(id, state)
  return state.shared + state.inflight + state.pending
}

/** @type {import('express').RequestHandler} */
export async function apiRateLimiter(req, res, next) {
  const who = visitor(req)
  const { rateLimitWindowMs: windowMs } = env
  const limit = env.demoMode && who.demo ? env.demoRateLimitMax : env.rateLimitMax
  const now = Date.now()
  const window = Math.floor(now / windowMs)
  const resetSeconds = Math.max(1, Math.ceil(((window + 1) * windowMs - now) / 1000))
  let place
  try {
    place = await used(who.key, window, windowMs, limit)
  } catch (err) {
    failOpen(err, req.log)
    return next()
  }
  res.set({
    'RateLimit-Limit': String(limit),
    'RateLimit-Remaining': String(Math.max(0, limit - place)),
    'RateLimit-Reset': String(resetSeconds),
  })
  if (place > limit) {
    res.set('Retry-After', String(resetSeconds))
    return next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please wait a moment and try again.'))
  }
  next()
}
