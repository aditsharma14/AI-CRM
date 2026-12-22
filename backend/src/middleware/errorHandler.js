// @ts-check
// The only place that writes an error response: maps every error to the envelope's error branch.
import mongoose from 'mongoose'

import { logger } from '../config/logger.js'
import { AppError, notFound, zodIssuesMessage } from '../utils/http.js'

/**
 * Sends `{ success: false, data: null, error: { code, message }, meta: null }`.
 * @param {import('express').Response} res
 * @param {number} status
 * @param {string} code
 * @param {string} message
 * @returns {import("express").Response}
 */
function sendError(res, status, code, message) {
  return res.status(status).json({ success: false, data: null, error: { code, message }, meta: null })
}

/**
 * One Mongoose path error in the API's "field: message" form, without the model name or Mongoose's
 * "Path `x`" wording. `_id` is reported as `id`, the name clients use.
 * @param {string} path
 * @param {{ name?: string, kind?: string, message?: string, properties?: { enumValues: string[] } }} error
 * @returns {string}
 */
function mongooseIssue(path, error) {
  const field = path === '_id' ? 'id' : path
  if (error.name === 'CastError') return `${field}: ${error.kind === 'ObjectId' ? 'invalid id' : 'invalid value'}`
  if (error.kind === 'required') return `${field}: is required`
  if (error.kind === 'enum') return `${field}: must be one of ${(error.properties?.enumValues ?? []).join(', ')}`
  return `${field}: ${String(error.message)
    .replace(/^Path `[^`]+` /, '')
    .replace(/\.$/, '')}`
}

const DB_RETRY_AFTER_SECONDS = 5
const DB_UNAVAILABLE_NAMES = new Set([
  'MongooseServerSelectionError',
  'MongoServerSelectionError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  // The driver's pool errors, raised for requests in flight when its monitor times out on a hung server (audit N5-08).
  'PoolClearedOnNetworkError',
  'PoolClearedError',
  'PoolClosedError',
  'WaitQueueTimeoutError',
])

/**
 * A driver or Mongoose error that means "no database right now" (not a query that was wrong).
 * @param {{ name?: string, message?: string }} err
 * @returns {boolean}
 */
function isDatabaseUnavailable(err) {
  if (DB_UNAVAILABLE_NAMES.has(String(err.name))) return true
  if (err instanceof mongoose.mongo.MongoNetworkError) return true
  return /buffering timed out/.test(String(err.message))
}

/**
 * No route matched: forwarded to errorHandler like any other error.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export function notFoundHandler(req, _res, next) {
  next(notFound(`No route for ${req.method} ${req.originalUrl}`))
}

/**
 * What this handler looks at on whatever was thrown: nothing is assumed beyond these optional fields.
 * @typedef {{ name?: string, type?: string, code?: unknown, path?: string, kind?: string, message?: string,
 *   status?: number, expose?: boolean,
 *   issues?: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>, message: string }>,
 *   errors?: Record<string, { name?: string, kind?: string, message?: string, properties?: { enumValues: string[] } }> }} Thrown
 */

// Express recognises error middleware by its four parameters, so _next must stay.
/**
 * @param {unknown} thrown
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {unknown}
 */
export function errorHandler(thrown, req, res, _next) {
  const err = /** @type {Thrown} */ (thrown)
  // Thrown on purpose (services, guards, validate()): status, code and message are safe to send.
  if (err instanceof AppError) {
    if (err.retryAfterSeconds !== undefined) res.set('Retry-After', String(err.retryAfterSeconds))
    return sendError(res, err.status, err.code, err.message)
  }

  // A Zod .parse() that threw instead of going through validate(); same message format.
  if (err.name === 'ZodError') return sendError(res, 400, 'VALIDATION_ERROR', zodIssuesMessage(err.issues ?? []))

  // express.json(): a body that isn't JSON, or is over the size limit (100 kB).
  if (err.type === 'entity.parse.failed') return sendError(res, 400, 'VALIDATION_ERROR', 'body: malformed JSON.')
  if (err.type === 'entity.too.large') {
    return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'body: the request body is too large.')
  }

  // body-parser refusing a charset or a Content-Encoding it can't decode: the client's mistake (415), not a bug, so a
  // warning without the error object (audit R1-04; found by Schemathesis, it was a 500).
  if (err.type === 'charset.unsupported' || err.type === 'encoding.unsupported') {
    ;(req.log ?? logger).warn({ type: err.type }, 'unsupported charset or content-encoding')
    return sendError(
      res,
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'The request body uses a charset or Content-Encoding that is not supported.',
    )
  }

  // A body that claims a Content-Encoding but isn't valid gzip, deflate or brotli: body-parser marks it a 400 it is safe to say.
  if (err.status === 400 && err.expose === true && /^(Z_|ERR_)/.test(String(err.code))) {
    return sendError(res, 400, 'BAD_REQUEST', 'body: could not be decoded.')
  }

  // Mongoose schema validation: one "field: message" per failing path, sorted, like validate()'s Zod output.
  if (err.name === 'ValidationError') {
    const issues = Object.entries(err.errors ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, error]) => mongooseIssue(path, error))
    return sendError(res, 400, 'VALIDATION_ERROR', issues.join('; '))
  }

  // A value Mongoose couldn't cast for a query (e.g. a malformed id that skipped validation).
  if (err.name === 'CastError') return sendError(res, 400, 'VALIDATION_ERROR', mongooseIssue(err.path ?? '', err))

  // Unique index violation.
  if (err.code === 11000) return sendError(res, 409, 'DUPLICATE_KEY', 'A record with that value already exists.')

  // The database cannot be reached (drilled 2026-12-20): a retryable 503, not a 500 that looks like a bug.
  if (isDatabaseUnavailable(err)) {
    res.set('Retry-After', String(DB_RETRY_AFTER_SECONDS))
    return sendError(
      res,
      503,
      'SERVICE_UNAVAILABLE',
      'The service is temporarily unavailable. Please try again shortly.',
    )
  }

  // Anything else is a bug: log it with the request id, and never send its details.
  const log = req.log ?? logger
  log.error({ err }, 'unhandled error')
  return sendError(res, 500, 'INTERNAL_ERROR', 'Something went wrong. Please try again.')
}
