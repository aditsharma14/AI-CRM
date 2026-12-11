// @ts-check
// The few tracing helpers services use. Only @opentelemetry/api: with no SDK started (the default, and always under
// test) every call here is a no-op, so no service needs to know whether tracing is on.
import { createHash } from 'node:crypto'

import { context, propagation, SpanStatusCode, trace } from '@opentelemetry/api'

// Fetched per use, not once at import: this module loads before the SDK starts (and in tests, before a test starts it).
const getTracer = () => trace.getTracer('nimbus-backend')

/**
 * The current trace as a W3C `traceparent` header value, or null when tracing is off or there is no active span.
 * @returns {string | null}
 */
export function currentTraceparent() {
  /** @type {Record<string, string>} */
  const carrier = {}
  propagation.inject(context.active(), carrier)
  return carrier.traceparent ?? null
}

/**
 * @param {string | null | undefined} traceparent
 * @returns {import('@opentelemetry/api').Context}
 */
export function contextFromTraceparent(traceparent) {
  if (!traceparent) return context.active()
  return propagation.extract(context.active(), { traceparent })
}

/**
 * Runs `fn` inside a new span (child of `parent`, else of the active one). Attributes must be allowlisted keys or
 * `nimbus.*` (sanitize.js drops anything else); never put a prompt, answer, record text or id in one.
 * @template T
 * @param {string} name
 * @param {Record<string, string | number | boolean>} attributes
 * @param {(span: import('@opentelemetry/api').Span) => Promise<T> | T} fn
 * @param {import('@opentelemetry/api').Context} [parent]
 * @returns {Promise<T>}
 */
export function withSpan(name, attributes, fn, parent = context.active()) {
  return getTracer().startActiveSpan(name, { attributes }, parent, async (span) => {
    try {
      return await fn(span)
    } catch (err) {
      span.setStatus({ code: SpanStatusCode.ERROR })
      span.setAttribute('error.type', err instanceof Error ? err.name : 'Error')
      throw err
    } finally {
      span.end()
    }
  })
}

/**
 * A span the caller ends itself, for work that outlives a function (a stream). Child of the active span.
 * @param {string} name
 * @param {Record<string, string | number | boolean>} [attributes]
 * @returns {import('@opentelemetry/api').Span}
 */
export function startSpan(name, attributes = {}) {
  return getTracer().startSpan(name, { attributes })
}

/**
 * Org as a span attribute: a short hash, so traces of one tenant group together without carrying the id.
 * @param {unknown} orgId
 * @returns {string}
 */
export function orgLabel(orgId) {
  return createHash('sha256')
    .update(`nimbus-org:${String(orgId)}`)
    .digest('hex')
    .slice(0, 12)
}

/**
 * Marks the active span with the caller's org (hashed).
 * @param {unknown} orgId
 * @returns {void}
 */
export function tagOrg(orgId) {
  trace.getActiveSpan()?.setAttribute('nimbus.org', orgLabel(orgId))
}

/**
 * Ids of the active span for log lines; empty when there is none.
 * @returns {{ trace_id?: string, span_id?: string }}
 */
export function logContext() {
  const span = trace.getActiveSpan()
  if (!span) return {}
  const { traceId, spanId } = span.spanContext()
  return { trace_id: traceId, span_id: spanId }
}
