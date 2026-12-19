// @ts-check
// Rate limiter and the per-request logger (one JSON line per request, with a request id).
import { randomUUID } from 'node:crypto'

import { pinoHttp } from 'pino-http'

import { logger } from '../config/logger.js'
import { httpDuration, httpRequests } from '../telemetry/metrics.js'

// The path, not the route pattern: Express resets req.baseUrl when a handler fails, so the pattern
// would read "/:id" for most errors. The query string is dropped because it can carry search terms.
/**
 * @param {{ originalUrl?: string, url?: string }} req
 * @returns {string | undefined}
 */
const pathOf = (req) => String(req.originalUrl ?? req.url).split('?')[0]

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
    req: (
      /** @type {{ id: unknown, method: string, raw?: { originalUrl?: string, url?: string }, url?: string }} */ req,
    ) => ({
      id: req.id,
      method: req.method,
      path: pathOf(req.raw ?? req),
    }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
  customLogLevel: (req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
  customSuccessMessage: (req, res) => `${req.method} ${pathOf(req)} ${res.statusCode}`,
  customErrorMessage: (req, res) => `${req.method} ${pathOf(req)} ${res.statusCode}`,
})

// RED metrics per route *template* ("/api/v1/leads/:id"), never the URL: ids, search terms and tokens would be an
// unbounded label set. The route is read in res.end, while the handler's router still knows its mount path; a request no
// route matched is "unmatched".
/**
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export function httpMetrics(req, res, next) {
  const started = process.hrtime.bigint()
  // Express resets req.baseUrl as a handler fails (the error layers run unmounted), so the mount path is remembered
  // as the router sets it: the longest value seen is the full mount of the matched route.
  let mount = ''
  Object.defineProperty(req, 'baseUrl', {
    configurable: true,
    get: () => current,
    set: (/** @type {string} */ value) => {
      current = value
      if (value.length > mount.length) mount = value
    },
  })
  let current = ''
  const end = res.end
  let route = 'unmatched'
  res.end = function patched(/** @type {unknown[]} */ ...args) {
    route = req.route ? `${mount}${req.route.path}`.replace(/(.)\/$/, '$1') : 'unmatched'
    return end.apply(
      this,
      /** @type {Parameters<import('node:http').ServerResponse['end']>} */ (/** @type {unknown} */ (args)),
    )
  }
  res.on('finish', () => {
    const labels = { method: req.method, route, status: String(res.statusCode) }
    httpRequests.inc(labels)
    httpDuration.observe(labels, Number(process.hrtime.bigint() - started) / 1e9)
  })
  next()
}
