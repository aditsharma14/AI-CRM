// The /api limiter's guest bucket and the mail limits count an IPv6 visitor by its /64, as the login throttle does: one host
// rotating through its /64 spends one budget, not a new one per address (audit R2-05; R1-12 did the login throttle only).
import mongoose from 'mongoose'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import LoginAttempt from '../src/models/LoginAttempt.js'
import { MAIL_LIMITS, reserveResend, reserveVerify } from '../src/services/mailThrottleService.js'

const made = []

async function instance({ max = 3 } = {}) {
  vi.resetModules()
  for (const name of mongoose.modelNames()) mongoose.deleteModel(name)
  vi.stubEnv('RATE_LIMIT_MAX', String(max))
  vi.stubEnv('RATE_LIMIT_WINDOW_MS', '60000')
  vi.stubEnv('TRUST_PROXY', '1')
  const app = (await import('../src/app.js')).default
  made.push((await import('../src/middleware/rateLimit.js')).flushRateLimiter)
  return app
}
const hit = (app, ip) => request(app).get('/api/v1/nope').set('X-Forwarded-For', ip)

beforeEach(async () => {
  await mongoose.connection.collection('ratelimitcounters').deleteMany({})
  await LoginAttempt.deleteMany({})
})
afterEach(async () => {
  await Promise.all(made.splice(0).map((flush) => flush()))
  vi.unstubAllEnvs()
  await mongoose.connection.collection('ratelimitcounters').deleteMany({})
})

describe('the /api limiter, guests', () => {
  it('three addresses of one /64 spend one budget of three; the fourth request is refused whatever its address', async () => {
    const app = await instance({ max: 3 })
    expect((await hit(app, '2001:db8:1:2::1')).status).toBe(404)
    expect((await hit(app, '2001:db8:1:2:aaaa::2')).status).toBe(404)
    expect((await hit(app, '2001:db8:1:2:ffff:ffff:ffff:ffff')).status).toBe(404)
    const refused = await hit(app, '2001:db8:1:2::9')
    expect(refused.status).toBe(429)
    expect(refused.body.error.code).toBe('RATE_LIMITED')
  })

  it('another /64, and an IPv4 visitor, have budgets of their own', async () => {
    const app = await instance({ max: 2 })
    for (let i = 0; i < 2; i++) expect((await hit(app, `2001:db8:1:2::${i + 1}`)).status).toBe(404)
    expect((await hit(app, '2001:db8:1:2::7')).status).toBe(429)
    expect((await hit(app, '2001:db8:1:3::1')).status).toBe(404)
    expect((await hit(app, '203.0.113.9')).status).toBe(404)
  })

  it('an IPv4 visitor is still counted by the exact address', async () => {
    const app = await instance({ max: 2 })
    expect((await hit(app, '203.0.113.9')).status).toBe(404)
    expect((await hit(app, '203.0.113.9')).status).toBe(404)
    expect((await hit(app, '203.0.113.9')).status).toBe(429)
    expect((await hit(app, '203.0.113.10')).status).toBe(404)
  })
})

describe('the mail limits', () => {
  it('resend: addresses of one /64 share the per-IP limit', async () => {
    const results = []
    for (let i = 0; i <= MAIL_LIMITS.resendIp; i++) {
      results.push(
        await reserveResend({ email: `person${i}@mail-limit.test`, ip: `2001:db8:5:6::${(i + 1).toString(16)}` }).then(
          () => 'ok',
          (e) => e.code,
        ),
      )
    }
    expect(results.slice(0, MAIL_LIMITS.resendIp).every((r) => r === 'ok')).toBe(true)
    expect(results.at(-1)).toBe('RATE_LIMITED')
  })

  it('verify: addresses of one /64 share the per-IP limit, another /64 does not', async () => {
    for (let i = 0; i < MAIL_LIMITS.verifyIp; i++) await reserveVerify({ ip: `2001:db8:7:8::${(i + 1).toString(16)}` })
    await expect(reserveVerify({ ip: '2001:db8:7:8:1::1' })).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    await expect(reserveVerify({ ip: '2001:db8:7:9::1' })).resolves.toBeUndefined()
  })
})
