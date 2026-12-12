// The /api limiter keeps its counts in MongoDB, so every API instance spends one budget: two instances share it, a window
// rolls over, a refused request says when to come back, a user has a bucket of their own, one query per request, and a
// MongoDB failure lets the request through (with a warning and a metric) instead of taking the API down.
import mongoose from 'mongoose'
import request from 'supertest'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { seedOrg } from './helpers.js'

const IP = { 'X-Forwarded-For': '203.0.113.7' }
let ctx

/** A fresh app instance: its own module graph, the shared connection, this limit and window. */
async function instance({ max = 3, windowMs = 60_000 } = {}) {
  vi.resetModules()
  for (const name of mongoose.modelNames()) mongoose.deleteModel(name)
  vi.stubEnv('RATE_LIMIT_MAX', String(max))
  vi.stubEnv('RATE_LIMIT_WINDOW_MS', String(windowMs))
  vi.stubEnv('TRUST_PROXY', '1')
  return (await import('../src/app.js')).default
}
const hit = (app, headers = IP) => request(app).get('/api/v1/nope').set(headers)

beforeAll(async () => {
  ctx = await seedOrg('Limiter')
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await mongoose.connection.collection('ratelimitcounters').deleteMany({})
})

describe('one budget for every instance', () => {
  it('two app instances share one budget', async () => {
    const a = await instance()
    const b = await instance()
    expect((await hit(a)).status).toBe(404)
    expect((await hit(b)).status).toBe(404)
    expect((await hit(a)).status).toBe(404)
    expect((await hit(b)).status).toBe(429) // the 4th, on the other instance
    expect((await hit(a)).status).toBe(429)
  })

  it('a window rolls over: the budget is back in the next window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-12T10:00:00.000Z'))
    const app = await instance({ max: 2, windowMs: 60_000 })
    await hit(app)
    await hit(app)
    expect((await hit(app)).status).toBe(429)
    vi.setSystemTime(new Date('2026-12-12T10:01:00.000Z'))
    expect((await hit(app)).status).toBe(404)
  })

  it('a refused request says when to come back: Retry-After and RateLimit-Reset, in the envelope', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-12T10:00:45.000Z'))
    const app = await instance({ max: 1 })
    const ok = await hit(app)
    expect(ok.headers['ratelimit-limit']).toBe('1')
    expect(ok.headers['ratelimit-remaining']).toBe('0')
    const res = await hit(app)
    expect(res.status).toBe(429)
    expect(res.headers['retry-after']).toBe('15')
    expect(res.headers['ratelimit-reset']).toBe('15')
    expect(res.body).toEqual({
      success: false,
      data: null,
      error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a moment and try again.' },
      meta: null,
    })
  })

  it('a signed-in user has a bucket of their own; guests and bad tokens share the address', async () => {
    const app = await instance({ max: 2 })
    const owner = { ...IP, Authorization: `Bearer ${ctx.tokens.owner}` }
    const member = { ...IP, Authorization: `Bearer ${ctx.tokens.member}` }
    await hit(app, owner)
    await hit(app, owner)
    expect((await hit(app, owner)).status).toBe(429)
    expect((await hit(app, member)).status).toBe(404) // same address, another user
    const guest = await hit(app)
    const forged = await hit(app, { ...IP, Authorization: 'Bearer not-a-token' })
    expect([guest.status, forged.status]).toEqual([404, 404])
    expect((await hit(app)).status).toBe(429) // the address bucket (2) is spent by the guest and the forged token
  })

  it('a request costs one database round trip: a single atomic upsert, no read first', async () => {
    const app = await instance({ max: 10 })
    await hit(app) // the first use of the model creates its collection and indexes
    const seen = []
    const client = mongoose.connection.getClient()
    const on = (e) => e.command[e.commandName] === 'ratelimitcounters' && seen.push(e.commandName)
    client.on('commandStarted', on)
    try {
      await hit(app)
    } finally {
      client.off('commandStarted', on)
    }
    expect(seen).toEqual(['findAndModify'])
  })
})

describe('when MongoDB fails', () => {
  it('lets the request through, logs a warning and counts it', async () => {
    const app = await instance({ max: 1 })
    const { rateLimitFailOpen } = await import('../src/telemetry/metrics.js')
    const { default: Counter } = await import('../src/models/RateLimitCounter.js')
    const before = (await rateLimitFailOpen.get()).values[0]?.value ?? 0
    vi.spyOn(Counter.collection, 'findOneAndUpdate').mockImplementation(() => {
      throw new Error('mongo is down')
    })
    expect((await hit(app)).status).toBe(404)
    expect((await hit(app)).status).toBe(404) // over the limit of 1, but nothing is counting
    const after = (await rateLimitFailOpen.get()).values[0].value
    expect(after - before).toBe(2)
  })
})
