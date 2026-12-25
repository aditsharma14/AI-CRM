// A reset request answers a known and an unknown address in the same time, so the answer's speed does not say who has an
// account (plan 80 D15). Measured over 200 requests each, alternating, with the medians and p95 written to MEASURE_FILE.
import { appendFileSync } from 'node:fs'

import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { createUserWithPassword } from './factories.js'
import { seedOrg } from './helpers.js'

const ROUNDS = Number(process.env.TIMING_ROUNDS ?? 200)
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]

describe('forgot-password timing (D15)', () => {
  it('a known and an unknown address take the same time, within 10% at the median', async () => {
    const ctx = await seedOrg('Timing')
    const { email } = await createUserWithPassword(ctx.org)
    const known = []
    const unknown = []
    for (let i = 0; i < ROUNDS; i++) {
      for (const [list, address] of [
        [known, email],
        [unknown, `nobody${i}@timing.test`],
      ]) {
        const t = performance.now()
        const res = await request(app).post('/api/v1/auth/forgot-password').send({ email: address })
        list.push(performance.now() - t)
        expect(res.status).toBe(200)
      }
    }
    const line = `known p50=${pct(known, 0.5).toFixed(1)}ms p95=${pct(known, 0.95).toFixed(1)}ms | unknown p50=${pct(unknown, 0.5).toFixed(1)}ms p95=${pct(unknown, 0.95).toFixed(1)}ms | n=${ROUNDS} each`
    if (process.env.MEASURE_FILE) appendFileSync(process.env.MEASURE_FILE, line + '\n')
    const [a, b] = [pct(known, 0.5), pct(unknown, 0.5)]
    expect(Math.abs(a - b) / Math.max(a, b), line).toBeLessThan(0.1)
  }, 300_000)
})
