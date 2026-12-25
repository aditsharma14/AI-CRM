// The Prometheus metrics: RED per route template, queue depth and age (read at scrape), lease expiries, chat
// time-to-first-token and refusals, login throttle 429s, stage-counter drift, and the separate internal listener.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

import mongoose from 'mongoose'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import AiJob from '../src/models/AiJob.js'
import { ChatMessage, ChatThread } from '../src/models/Chat.js'
import DealStageTotal from '../src/models/DealStageTotal.js'
import Organization from '../src/models/Organization.js'
import { reapExpired } from '../src/services/aiJobService.js'
import { LOGIN_LIMITS } from '../src/services/loginThrottleService.js'
import { stageGroups } from '../src/services/stageTotalsService.js'
import { registry } from '../src/telemetry/metrics.js'
import { startMetricsServer } from '../src/telemetry/metricsServer.js'
import { startAiStub } from './aiStub.js'
import { bearer, seedOrg } from './helpers.js'

const text = () => registry.metrics()
const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
/** The value of one sample, matching its label text loosely. */
async function sample(name, labels = {}) {
  const lines = (await text()).split('\n').filter((l) => l.startsWith(`${name}{`) || l.startsWith(`${name} `))
  const want = Object.entries(labels).map(([k, v]) => `${k}="${v}"`)
  const line = lines.find((l) => want.every((w) => l.includes(w)))
  return line ? Number(line.split(' ').at(-1)) : 0
}
const sse = (res, cb) => {
  let data = ''
  res.on('data', (c) => (data += c))
  res.on('end', () => cb(null, data))
}

let ctx, stub, saved

beforeAll(async () => {
  ctx = await seedOrg('Metrics')
  stub = await startAiStub()
  saved = { ...env }
})
afterAll(async () => {
  Object.assign(env, saved)
  await new Promise((resolve) => stub.server.close(resolve))
})
beforeEach(() => {
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: 'test-ai-internal-token-0123',
    aiTimeoutMs: 5000,
  })
})

describe('RED per route template', () => {
  it('counts a success, a failed handler and an unknown path under bounded labels', async () => {
    const ok = await sample('http_requests_total', { route: '/api/v1/leads', status: '200' })
    await request(app).get('/api/v1/leads').set(bearer(ctx.tokens.owner)).expect(200)
    await request(app).get('/api/v1/leads/64b7f0c2a1b2c3d4e5f60718').set(bearer(ctx.tokens.owner)).expect(404)
    await request(app).get('/api/v1/no/such/route/64b7f0c2a1b2c3d4e5f60718').expect(404)
    expect(await sample('http_requests_total', { route: '/api/v1/leads', status: '200' })).toBe(ok + 1)
    expect(await sample('http_requests_total', { route: '/api/v1/leads/:id', status: '404' })).toBeGreaterThan(0)
    expect(await sample('http_requests_total', { route: 'unmatched', status: '404' })).toBeGreaterThan(0)
    expect(await text()).not.toContain('64b7f0c2a1b2c3d4e5f60718')
    expect(await sample('http_request_duration_seconds_count', { route: '/api/v1/leads' })).toBeGreaterThan(0)
  })
})

describe('jobs', () => {
  it('reports queue depth and the oldest job age when scraped, and counts a reaped job', async () => {
    await AiJob.deleteMany({})
    const old = new Date(Date.now() - 90_000)
    const mk = (extra) => ({
      orgId: ctx.org._id,
      leadId: new mongoose.Types.ObjectId(),
      key: String(Math.random()),
      ...extra,
    })
    await AiJob.create([mk({ createdAt: old }), mk({ createdAt: new Date() })])
    const port = await freePort()
    const server = startMetricsServer({ port, host: '127.0.0.1', log: { info() {}, warn() {}, error() {} } })
    try {
      await new Promise((resolve) => server.once('listening', resolve))
      const body = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text()
      expect(body).toMatch(/ai_jobs_queued\{queue="brief"\} 2/)
      const age = Number(/ai_job_oldest_queued_age_seconds\{queue="brief"\} ([\d.]+)/.exec(body)[1])
      expect(age).toBeGreaterThanOrEqual(89)
      expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404)
    } finally {
      server.close()
    }
    const before = await sample('ai_job_lease_expiries_total', { kind: 'reaped' })
    await AiJob.deleteMany({})
    await AiJob.create(mk({ state: 'running', attempts: 2, lockedUntil: new Date(Date.now() - 1000) }))
    expect(await reapExpired()).toBe(1)
    expect(await sample('ai_job_lease_expiries_total', { kind: 'reaped' })).toBe(before + 1)
  })
})

describe('chat', () => {
  it('records time to first token, and counts answered and refused answers', async () => {
    await Promise.all([ChatThread.deleteMany({}), ChatMessage.deleteMany({})])
    const ask = () =>
      request(app)
        .post('/api/v1/ai/chat')
        .set(bearer(ctx.tokens.owner))
        .buffer(true)
        .parse(sse)
        .send({ message: 'What is going on with Acme?' })
    const ttft = await sample('chat_first_token_seconds_count')
    const answered = await sample('chat_answers_total', { status: 'complete', refused: 'false' })
    await ask()
    expect(await sample('chat_first_token_seconds_count')).toBe(ttft + 1)
    expect(await sample('chat_answers_total', { status: 'complete', refused: 'false' })).toBe(answered + 1)
    const refused = await sample('chat_answers_total', { status: 'complete', refused: 'true' })
    stub.state.chatFrames = () => [
      ['token', { text: 'I cannot find that in your records.' }],
      ['done', { answered: false, text: '', dropped: 0 }],
    ]
    await ask()
    stub.state.chatFrames = null
    expect(await sample('chat_answers_total', { status: 'complete', refused: 'true' })).toBe(refused + 1)
  })
})

describe('security and data signals', () => {
  it('counts login throttle 429s', async () => {
    const before = await sample('login_throttled_total')
    const email = 'nobody-metrics@example.com'
    for (let i = 0; i <= LOGIN_LIMITS.accountIp; i++) {
      await request(app).post('/api/v1/auth/login').send({ email, password: 'wrong-password-1' })
    }
    expect(await sample('login_throttled_total')).toBeGreaterThan(before)
  })
  it('counts a negative stage counter seen on read as drift', async () => {
    await Organization.updateOne({ _id: ctx.org._id }, { $set: { stageTotalsReady: true, dealMoneyReady: true } })
    await DealStageTotal.create({ orgId: ctx.org._id, stageKey: 'lead', currency: 'USD', count: -1, valueMinor: -500 })
    const before = await sample('deal_stage_counter_drift_total')
    await stageGroups(ctx.org._id)
    expect(await sample('deal_stage_counter_drift_total')).toBe(before + 1)
    await DealStageTotal.deleteMany({ orgId: ctx.org._id })
  })
})

describe('the public side never serves /metrics', () => {
  const conf = readFileSync(new URL('../../frontend/nginx.conf', import.meta.url), 'utf8')
  it('nginx answers /metrics itself with a 404 and never proxies a metrics port', () => {
    expect(conf).toMatch(/location\s+=?\s*\/metrics\s*\{\s*return 404;/)
    expect(conf).not.toMatch(/proxy_pass[^;]*:(9464|9465|9466)/)
  })
  it('the api app has no /metrics route, at the root or under /api', async () => {
    for (const path of ['/metrics', '/api/metrics', '/api/v1/metrics']) {
      const res = await request(app).get(path)
      expect(res.status, path).toBe(404)
      expect(res.text).not.toContain('http_requests_total')
    }
  })
  it('compose publishes no metrics port', () => {
    const compose = readFileSync(new URL('../../docker-compose.yml', import.meta.url), 'utf8')
    expect(compose).not.toMatch(/^\s*-\s*['"]?([\d.]+:)?(\d+:)?(9464|9465|9466)['"]?\s*$/m)
  })
})
