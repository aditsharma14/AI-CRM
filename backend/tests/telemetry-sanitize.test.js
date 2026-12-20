// What a span may carry when it leaves the process: the allowlist, URL cleaning, and that the exporter wrapper applies
// them to an ended (read-only) span.
import { SpanStatusCode } from '@opentelemetry/api'
import { describe, expect, it } from 'vitest'

import { cleanUrl, sanitizeAttributes, sanitizeSpan, sanitizingExporter } from '../src/telemetry/sanitize.js'

const span = (over = {}) => ({
  name: 'GET /api/v1/leads',
  attributes: {},
  events: [],
  links: [],
  status: { code: SpanStatusCode.UNSET },
  ...over,
})

describe('cleanUrl', () => {
  it('drops the query string, the fragment and credentials', () => {
    expect(cleanUrl('/api/v1/leads?q=ann@example.com#x')).toBe('/api/v1/leads')
    expect(cleanUrl('http://user:pw@host:5000/api/v1/leads?q=1')).toBe('http://host:5000/api/v1/leads')
  })
  it('replaces a token-or-id-looking path segment', () => {
    expect(cleanUrl('/api/v1/auth/reset/abcdefghijklmnopqrstuvwxyz0123456789')).toBe('/api/v1/auth/reset/:redacted')
    expect(cleanUrl('/api/v1/leads/64b7f0c2a1b2c3d4e5f60718')).toBe('/api/v1/leads/:redacted')
  })
})

describe('sanitizeAttributes', () => {
  it('keeps allowlisted and nimbus.* keys, drops the rest', () => {
    const out = sanitizeAttributes({
      'http.route': '/api/v1/leads',
      'db.statement': '{"email":"a@b.co"}',
      'db.query.text': 'x',
      'http.user_agent': 'curl',
      'http.request.header.cookie': 'sid=1',
      'nimbus.org': 'abc',
    })
    expect(Object.keys(out).sort()).toEqual(['http.route', 'nimbus.org'])
  })
  // A 12-character hex label is sometimes all digits, which the phone rule reads as a phone number: it flaked
  // telemetry-process.test.js about once in 300 runs (audit R1-09).
  it.each(['123456789012', '000000000000', '98765432101a', 'a12345678901'])('keeps the org label %s whole', (label) => {
    expect(sanitizeAttributes({ 'nimbus.org': label })).toEqual({ 'nimbus.org': label })
  })
  it('still scrubs a nimbus.org value that is not an org label', () => {
    expect(sanitizeAttributes({ 'nimbus.org': 'call +1 555 123 4567' })).toEqual({ 'nimbus.org': 'call [redacted]' })
  })
  it('strips queries from url attributes and emails or phone numbers from any kept text', () => {
    const out = sanitizeAttributes({
      'http.target': '/api/v1/leads?q=ann@example.com',
      'url.full': 'http://x/api/v1/leads?q=%2B15551234567',
      'nimbus.note': 'call +1 555 123 4567 or ann@example.com',
    })
    expect(JSON.stringify(out)).not.toMatch(/ann@|555|q=/)
  })
})

describe('sanitizeSpan and the exporter wrapper', () => {
  it('reduces events to a name and an exception type, drops link attributes and the status message', () => {
    const s = sanitizeSpan(
      span({
        attributes: { 'http.route': '/x', secret: 'hunter2' },
        events: [
          {
            name: 'exception',
            time: [0, 0],
            attributes: {
              'exception.type': 'Error',
              'exception.message': 'q=ann@example.com',
              'exception.stacktrace': 's',
            },
          },
        ],
        links: [{ context: {}, attributes: { who: 'ann' } }],
        status: { code: SpanStatusCode.ERROR, message: 'failed for ann@example.com' },
      }),
    )
    expect(s.attributes).toEqual({ 'http.route': '/x' })
    expect(s.events[0].attributes).toEqual({ 'exception.type': 'Error' })
    expect(s.links[0].attributes).toEqual({})
    expect(s.status).toEqual({ code: SpanStatusCode.ERROR })
  })
  it('cleans a path in the span name', () => {
    expect(sanitizeSpan(span({ name: 'GET /api/v1/auth/reset/abcdefghijklmnopqrstuvwxyz012345' })).name).toBe(
      'GET /api/v1/auth/reset/:redacted',
    )
  })
  it('hands the inner exporter only sanitized spans, and passes shutdown and flush through', async () => {
    const seen = []
    let shut = false
    const wrapped = sanitizingExporter({
      export: (spans, done) => (seen.push(...spans), done({ code: 0 })),
      shutdown: async () => void (shut = true),
    })
    wrapped.export([span({ attributes: { 'db.statement': 'x', 'http.route': '/y' } })], () => {})
    expect(seen[0].attributes).toEqual({ 'http.route': '/y' })
    await wrapped.forceFlush()
    await wrapped.shutdown()
    expect(shut).toBe(true)
  })
})
