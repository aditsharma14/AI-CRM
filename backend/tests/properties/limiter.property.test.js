// Property test (fast-check) for the shared limiter's documented bound (ADR 0028): with N API instances sharing one
// counter, a visitor is never refused before the limit, and never admitted more than the limit plus a bounded overshoot,
// whichever instance each request lands on.
import express from 'express'
import fc from 'fast-check'
import mongoose from 'mongoose'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** A fresh instance: its own module graph (its own in-process counts), the shared connection, this limit. */
let run = 0

async function instance(limit) {
  vi.resetModules()
  for (const name of mongoose.modelNames()) mongoose.deleteModel(name)
  vi.stubEnv('RATE_LIMIT_MAX', String(limit))
  vi.stubEnv('RATE_LIMIT_WINDOW_MS', '600000')
  vi.stubEnv('TRUST_PROXY', '1')
  const { apiRateLimiter } = await import('../../src/middleware/rateLimit.js')
  const { errorHandler } = await import('../../src/middleware/errorHandler.js')
  const app = express()
  app.set('trust proxy', 1)
  app.use(apiRateLimiter)
  app.get('/x', (_req, res) => res.json({ ok: true }))
  app.use(errorHandler)
  return app
}

afterEach(async () => {
  vi.unstubAllEnvs()
  await mongoose.connection.collection('ratelimitcounters').deleteMany({})
})

describe('limiter overshoot', () => {
  it('never refuses before the limit and overshoots by at most instances x (limit/10 + in flight)', async () => {
    await fc.assert(
      fc
        .asyncProperty(
          fc.integer({ min: 20, max: 100 }),
          fc.integer({ min: 1, max: 3 }),
          fc.integer({ min: 1, max: 250 }),
          fc.integer({ min: 0, max: 2 ** 31 - 1 }),
          async (limit, instances, requests, seed) => {
            // A fresh visitor per iteration: an earlier iteration's instances still hold unflushed counts and flush them
            // (to the key they counted) up to a second later, which must not land on this iteration's counter.
            // A /64 of its own: the limiter counts an IPv6 visitor by its /64 (audit R2-05), so addresses of one /64 would share a counter.
            const address = `2001:db8:${(run += 1).toString(16)}::1`
            const apps = []
            for (let i = 0; i < instances; i++) apps.push(await instance(limit))
            let state = seed || 1
            const next = () => (state = (state * 1103515245 + 12345) & 0x7fffffff)
            let admitted = 0
            for (let r = 0; r < requests; r++) {
              const res = await request(apps[next() % instances])
                .get('/x')
                .set('X-Forwarded-For', address)
              if (res.status === 200) admitted++
              else expect(res.status).toBe(429)
            }
            expect(admitted).toBeGreaterThanOrEqual(Math.min(requests, limit))
            const batch = Math.floor(limit / 10)
            expect(admitted).toBeLessThanOrEqual(limit + instances * (batch + 3))
          },
        )
        .afterEach(() => vi.unstubAllEnvs()),
      { numRuns: 12 },
    )
  }, 120_000)
})
