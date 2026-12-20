// @ts-check
// What may leave the process in a span: an allowlist enforced on the way out, because a span can't be edited once it
// has ended (a SpanProcessor sees it read-only). The collector repeats the rule (observability/otel-collector.yml).

const ALLOWED_KEYS = new Set([
  'http.request.method',
  'http.method',
  'http.response.status_code',
  'http.status_code',
  'http.route',
  'http.flavor',
  'url.path',
  'url.scheme',
  'url.full',
  'http.url',
  'http.target',
  'http.scheme',
  'http.host',
  'server.address',
  'server.port',
  'net.peer.name',
  'net.peer.port',
  'network.protocol.name',
  'network.protocol.version',
  'express.type',
  'express.name',
  'db.system',
  'db.system.name',
  'db.name',
  'db.namespace',
  'db.operation',
  'db.operation.name',
  'db.mongodb.collection',
  'db.collection.name',
  'error.type',
  'exception.type',
])
// Our own attributes are all named nimbus.* and set by code that put no text in them (tests/telemetry-leaks).
const OWN_PREFIX = 'nimbus.'
const URL_KEYS = new Set(['url.full', 'http.url', 'http.target', 'url.path'])
const EMAIL = /[^\s@/?=&]+@[^\s@/?=&]+\.[A-Za-z]{2,}/g
// A path segment this long is a token or an id, not a route word.
const LONG_SEGMENT = /^[A-Za-z0-9_.~%-]{20,}$/
// tracing.js::orgLabel: 12 hex characters of a hash. All digits is possible (about one in 300 labels has a run the phone rule would eat).
const ORG_LABEL_KEY = 'nimbus.org'
const ORG_LABEL = /^[0-9a-f]{12}$/
const PHONE = /\+?\d[\d\s().-]{8,}\d/g

/**
 * A URL or path without its query string, fragment, credentials and token-looking segments.
 * @param {string} raw
 * @returns {string}
 */
export function cleanUrl(raw) {
  const noQuery = raw.split(/[?#]/)[0] ?? ''
  const m = /^([a-z][a-z0-9+.-]*:\/\/)(?:[^/@]*@)?(.*)$/i.exec(noQuery)
  const prefix = m?.[1] ?? ''
  const rest = m?.[2] ?? noQuery
  return (
    prefix +
    rest
      .split('/')
      .map((seg) => (LONG_SEGMENT.test(seg) ? ':redacted' : seg))
      .join('/')
  )
}

/**
 * @param {string} value
 * @returns {string}
 */
export function scrubText(value) {
  return value.replace(EMAIL, '[redacted]').replace(PHONE, '[redacted]')
}

/**
 * Keeps allowlisted keys, with their text scrubbed; everything else is dropped.
 * @param {Record<string, unknown> | undefined} attrs
 * @returns {Record<string, unknown>}
 */
export function sanitizeAttributes(attrs) {
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (!ALLOWED_KEYS.has(key) && !key.startsWith(OWN_PREFIX)) continue
    if (key === ORG_LABEL_KEY && typeof value === 'string' && ORG_LABEL.test(value)) out[key] = value
    else if (typeof value === 'string') out[key] = scrubText(URL_KEYS.has(key) ? cleanUrl(value) : value)
    else out[key] = value
  }
  return out
}

/**
 * A read-only view of an ended span with only allowed content: allowed attributes, events reduced to a name and an
 * exception type (the message and stack can hold a query or a record's text), links without attributes, and a status
 * without its message.
 * @param {import('@opentelemetry/sdk-trace-base').ReadableSpan} span
 * @returns {import('@opentelemetry/sdk-trace-base').ReadableSpan}
 */
export function sanitizeSpan(span) {
  return Object.create(span, {
    name: { value: scrubText(cleanUrlInName(span.name)), enumerable: true },
    attributes: { value: sanitizeAttributes(span.attributes), enumerable: true },
    events: {
      value: span.events.map((e) => ({
        name: scrubText(e.name),
        time: e.time,
        attributes: sanitizeAttributes(e.attributes),
      })),
      enumerable: true,
    },
    links: {
      value: span.links.map((l) => ({ context: l.context, attributes: {} })),
      enumerable: true,
    },
    status: { value: { code: span.status.code }, enumerable: true },
  })
}

// A span name like "GET /api/v1/auth/reset/<token>" would carry the path; names are the method and route template.
/**
 * @param {string} name
 * @returns {string}
 */
function cleanUrlInName(name) {
  return name
    .split(' ')
    .map((part) => (part.startsWith('/') ? cleanUrl(part) : part))
    .join(' ')
}

/**
 * Wraps an exporter so only sanitized spans reach it.
 * @param {import('@opentelemetry/sdk-trace-base').SpanExporter} inner
 * @returns {import('@opentelemetry/sdk-trace-base').SpanExporter}
 */
export function sanitizingExporter(inner) {
  return {
    export: (spans, done) => inner.export(spans.map(sanitizeSpan), done),
    shutdown: () => inner.shutdown(),
    forceFlush: () => inner.forceFlush?.() ?? Promise.resolve(),
  }
}
