// Rate limiter and the per-request logger (one JSON line per request, with a request id).
import { randomUUID } from 'node:crypto'

import { rateLimit } from 'express-rate-limit'
import { pinoHttp } from 'pino-http'

import { env } from '../config/index.js'
import { logger } from '../config/logger.js'
import { httpDuration, httpRequests } from '../telemetry/metrics.js'
import { AppError } from '../utils/http.js'

// The path, not the route pattern: Express resets req.baseUrl when a handler fails, so the pattern
// would read "/:id" for most errors. The query string is dropped because it can carry search terms.
const pathOf = (req) => req.originalUrl.split('?')[0]

// Every line carries reqId; errorHandler logs through req.log, so an error and its request share it.
// The id is also returned as X-Request-Id, so a user can quote it in a bug report.
export const requestLogger = pinoHttp({
  logger,
  genReqId: (req, res) => {
    const id = randomUUID()
    res.setHeader('X-Request-Id', id)
    return id
  },
  // Only these fields: no headers, cookies, query or body ever reach the request log.
  serializers: {
    req: (req) => ({ id: req.id, method: req.method, path: pathOf(req.raw ?? req) }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
  customLogLevel: (req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
  customSuccessMessage: (req, res) => `${req.method} ${pathOf(req)} ${res.statusCode}`,
  customErrorMessage: (req, res) => `${req.method} ${pathOf(req)} ${res.statusCode}`,
})

// RED metrics per route *template* ("/api/v1/leads/:id"), never the URL: ids, search terms and tokens would be an
// unbounded label set. The route is read in res.end, while the handler's router still knows its mount path; a request no
// route matched is "unmatched".
export function httpMetrics(req, res, next) {
  const started = process.hrtime.bigint()
  // Express resets req.baseUrl as a handler fails (the error layers run unmounted), so the mount path is remembered
  // as the router sets it: the longest value seen is the full mount of the matched route.
  let mount = ''
  Object.defineProperty(req, 'baseUrl', {
    configurable: true,
    get: () => current,
    set: (value) => {
      current = value
      if (value.length > mount.length) mount = value
    },
  })
  let current = ''
  const end = res.end
  let route = 'unmatched'
  res.end = function patched(...args) {
    route = req.route ? `${mount}${req.route.path}`.replace(/(.)\/$/, '$1') : 'unmatched'
    return end.apply(this, args)
  }
  res.on('finish', () => {
    const labels = { method: req.method, route, status: String(res.statusCode) }
    httpRequests.inc(labels)
    httpDuration.observe(labels, Number(process.hrtime.bigint() - started) / 1e9)
  })
  next()
}

// Per API process (express-rate-limit's MemoryStore), on purpose: compose runs one api, and a MongoDB store added
// 14-27% to the filtered lead list's p95 (bench/results/s2-1-limiter-*.json). A shared store waits for Redis (S2.5);
// with N api replicas a client gets up to N times the limit. The AI limits are shared (aiBriefService, in MongoDB).
export const apiRateLimiter = rateLimit({
  windowMs: env.rateLimitWindowMs,
  limit: env.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  // Through errorHandler like every other error, instead of the library's plain-text 429.
  handler: (req, res, next) =>
    next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please wait a moment and try again.')),
})
