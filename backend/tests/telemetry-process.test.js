// The real thing, in a child process started the way production starts it (`node --import src/telemetry/register.js`),
// with every auto-instrumentation on and a fake OTLP collector: a real HTTP span is emitted when tracing is on, log lines
// carry its trace_id and span_id, nothing sensitive leaves in a span or a metric label, and /metrics is not on the
// public port.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { Lead } from '../src/models/CRM.js'
import { bearer, seedOrg } from './helpers.js'
import { waitFor } from './workerProcess.js'

const BACKEND = fileURLToPath(new URL('..', import.meta.url))
const EMAIL = 'victim.person@example.com'
const PHONE = '15551234567'
const SECRET_NAME = 'Zorblax Quillfeather'

let ctx, collector, child, port, metricsPort, logs, bodies

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port: p } = s.address()
      s.close(() => resolve(p))
    })
  })

/** Every span the collector has received, flattened. */
const spans = () =>
  bodies.flatMap((b) =>
    JSON.parse(b).resourceSpans.flatMap((rs) =>
      rs.scopeSpans.flatMap((ss) =>
        ss.spans.map((s) => ({
          ...s,
          attrs: Object.fromEntries((s.attributes ?? []).map((a) => [a.key, Object.values(a.value)[0]])),
          resource: Object.fromEntries((rs.resource.attributes ?? []).map((a) => [a.key, Object.values(a.value)[0]])),
        })),
      ),
    ),
  )

const hit = (path, init = {}) => fetch(`http://127.0.0.1:${port}${path}`, init)

beforeAll(async () => {
  ctx = await seedOrg('Telemetry')
  await Lead.create({ orgId: ctx.org._id, name: SECRET_NAME, status: 'new', ownerId: ctx.users.owner._id })
  bodies = []
  collector = createServer((req, res) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => {
      if (req.url === '/v1/traces') bodies.push(b)
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    })
  })
  await new Promise((r) => collector.listen(0, '127.0.0.1', r))
  ;[port, metricsPort] = [await freePort(), await freePort()]
  const { host, port: mongoPort, name } = mongoose.connection
  logs = ''
  child = spawn(process.execPath, ['--import', './src/telemetry/register.js', 'src/server.js'], {
    cwd: BACKEND,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      MONGO_URI: `mongodb://${host}:${mongoPort}/${name}?directConnection=true`,
      PORT: String(port),
      METRICS_PORT: String(metricsPort),
      LOG_LEVEL: 'info',
      OTEL_ENABLED: 'true',
      OTEL_TRACES_SAMPLER_ARG: '1',
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collector.address().port}`,
      OTEL_BSP_SCHEDULE_DELAY: '100',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (c) => (logs += c))
  child.stderr.on('data', (c) => (logs += c))
  await waitFor(async () => (await hit('/health').catch(() => null))?.ok)
  // Traffic that carries things that must never reach a trace: an email and a phone in the query, a bearer token, a
  // login body with an email, a cookie, and a search for a record's name (it becomes a MongoDB filter).
  const authed = { ...bearer(ctx.tokens.owner), cookie: 'refresh=cookie-secret-value' }
  await hit(`/api/v1/leads?q=${encodeURIComponent(SECRET_NAME)}`, { headers: authed })
  await hit(`/api/v1/leads?q=${EMAIL}%20%2B${PHONE}&limit=5`, { headers: authed })
  await hit(`/api/v1/leads?q=${EMAIL}&phone=%2B${PHONE}&token=x`, { headers: authed }) // unknown params: a 400
  await hit('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: 'password-secret-123' }),
  })
  await hit(`/api/v1/leads/64b7f0c2a1b2c3d4e5f60718?token=reset-token-secret`, { headers: bearer(ctx.tokens.owner) })
  await hit('/api/v1/definitely-not-a-route/abcdefghijklmnopqrstuvwxyz0123456789')
  await waitFor(async () => spans().filter((s) => s.kind === 2).length >= 4)
  await new Promise((r) => setTimeout(r, 600)) // the mongo and express child spans end with their request
})

afterAll(async () => {
  child?.kill()
  await new Promise((r) => collector?.close(r))
})

describe('tracing on, started with --import', () => {
  it('emits a real HTTP server span with the route template', () => {
    const list = spans().find((s) => s.kind === 2 && s.attrs['http.route'] === '/api/v1/leads')
    expect(list, 'an HTTP server span for GET /api/v1/leads').toBeDefined()
    expect(list.resource['service.name']).toBe('nimbus-api')
    expect(list.attrs['nimbus.org']).toMatch(/^[0-9a-f]{12}$/)
  })
  it('emits express and mongodb child spans of the request, in one trace', () => {
    const all = spans()
    const list = all.find((s) => s.kind === 2 && s.attrs['http.route'] === '/api/v1/leads')
    const inTrace = all.filter((s) => s.traceId === list.traceId)
    expect(inTrace.some((s) => s.attrs['db.system'] === 'mongodb' || s.attrs['db.system.name'] === 'mongodb')).toBe(
      true,
    )
    expect(inTrace.length).toBeGreaterThan(2)
  })
  it('puts trace_id and span_id of the request on its log line', () => {
    const lines = logs
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l))
    const line = lines.find((l) => l.req?.path === '/api/v1/leads' && l.trace_id)
    expect(line, 'a request log line with trace_id').toBeDefined()
    expect(spans().some((s) => s.traceId === line.trace_id)).toBe(true)
    expect(line.span_id).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('no sensitive data in telemetry (all auto-instrumentations on)', () => {
  const FORBIDDEN = [
    EMAIL,
    'victim.person',
    PHONE,
    SECRET_NAME,
    'Zorblax',
    'cookie-secret-value',
    'password-secret-123',
    'reset-token-secret',
  ]

  it('no span carries an email, phone, token, cookie, password or record text', () => {
    expect(spans().length).toBeGreaterThan(5)
    const text = bodies.join('\n')
    for (const bad of FORBIDDEN) expect(text, bad).not.toContain(bad)
    // the bearer token, and the token-looking path segment
    expect(text).not.toContain(ctx.tokens.owner)
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789')
  })
  it('every span attribute key is allowlisted or nimbus.*, and no URL has a query string', () => {
    const allowed =
      /^(http\.|url\.|server\.|net\.|network\.|express\.|db\.(system|name|namespace|operation|mongodb\.collection|collection)|error\.type|exception\.type|nimbus\.)/
    for (const s of spans()) {
      for (const [k, v] of Object.entries(s.attrs)) {
        expect(k, `${s.name}: ${k}`).toMatch(allowed)
        expect(k).not.toBe('db.statement')
        if (/url|target/.test(k)) expect(String(v), k).not.toMatch(/[?#]/)
      }
      for (const k of Object.keys(s.resource)) expect(k).toMatch(/^(service\.name|telemetry\.sdk\.)/)
      for (const e of s.events ?? [])
        expect(e.attributes ?? []).toEqual(e.attributes?.filter((a) => a.key === 'exception.type') ?? [])
    }
  })
  it('metric labels are route templates and statuses only', async () => {
    const res = await fetch(`http://127.0.0.1:${metricsPort}/metrics`)
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(text).toMatch(/http_requests_total\{[^}]*route="\/api\/v1\/leads"[^}]*status="200"/)
    for (const bad of [...FORBIDDEN, '64b7f0c2a1b2c3d4e5f60718', 'abcdefghijklmnopqrstuvwxyz0123456789']) {
      expect(text, bad).not.toContain(bad)
    }
    const labelSets = [...text.matchAll(/http_requests_total\{([^}]*)\}/g)].map((m) => m[1])
    expect(labelSets.some((l) => /route="unmatched"/.test(l))).toBe(true)
  })
})

describe('/metrics is internal', () => {
  it('the public port does not serve metrics, under any prefix', async () => {
    for (const path of ['/metrics', '/api/metrics', '/api/v1/metrics']) {
      const res = await hit(path)
      expect(res.status, path).toBe(404)
      expect(await res.text()).not.toContain('http_requests_total')
    }
  })
  it('the metrics listener serves nothing else', async () => {
    expect((await fetch(`http://127.0.0.1:${metricsPort}/api/v1/leads`)).status).toBe(404)
  })
})
