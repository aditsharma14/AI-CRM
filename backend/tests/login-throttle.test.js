// Login throttle: three counters kept in MongoDB. Per (account, IP): 5 failures / 15 min. Per account across all IPs: 20.
// Per IP across all accounts: 50. A success clears only the (account, IP) counter. Blocked attempts never reach bcrypt.
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import LoginAttempt from '../src/models/LoginAttempt.js'
import { login as loginService } from '../src/services/authService.js'
import { LOGIN_LIMITS, LOGIN_WINDOW_MS } from '../src/services/loginThrottleService.js'
import { createUserWithPassword } from './factories.js'
import { seedOrg } from './helpers.js'

const api = '/api/v1/auth/login'
let n = 0
const uniqueEmail = (tag) => `${tag}.${++n}.${Date.now()}@throttle.test`
const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
afterAll(() => consoleLog.mockRestore())

let org
beforeAll(async () => {
  ;({ org } = await seedOrg('Throttle'))
})
beforeEach(async () => {
  await LoginAttempt.deleteMany({})
})

const post = (email, password) => request(app).post(api).send({ email, password })

/** The status a service-level login ends with from a given IP: 200, or the AppError's. */
async function statusFrom(ip, email, password) {
  try {
    await loginService({ email, password }, { ip })
    return 200
  } catch (err) {
    return err.status
  }
}

describe('the documented limits', () => {
  it('are 5 per (account, IP), 20 per account and 50 per IP, in a 15-minute window', () => {
    expect(LOGIN_LIMITS).toEqual({ accountIp: 5, account: 20, ip: 50 })
    expect(LOGIN_WINDOW_MS).toBe(15 * 60 * 1000)
  })
})

describe('per (account, IP): 5 failures in 15 minutes', () => {
  it('the sixth wrong attempt is a 429 LOGIN_RATE_LIMITED with Retry-After; the first five are 401', async () => {
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('six') })
    for (let i = 0; i < LOGIN_LIMITS.accountIp; i += 1) expect((await post(email, 'wrong-password')).status).toBe(401)

    const res = await post(email, 'wrong-password')
    expect(res.status).toBe(429)
    expect(res.body).toMatchObject({ success: false, data: null, error: { code: 'LOGIN_RATE_LIMITED' } })
    const retryAfter = Number(res.headers['retry-after'])
    expect(retryAfter).toBeGreaterThan(0)
    expect(retryAfter).toBeLessThanOrEqual(LOGIN_WINDOW_MS / 1000)
  })

  it('refuses even the right password while blocked, and sets no session', async () => {
    const { email, password } = await createUserWithPassword(org, { email: uniqueEmail('right-blocked') })
    for (let i = 0; i < LOGIN_LIMITS.accountIp; i += 1) await post(email, 'wrong-password')

    const res = await post(email, password)
    expect(res.status).toBe(429)
    expect(res.headers['set-cookie']).toBeUndefined()
  })

  it('another account from the same IP is unaffected', async () => {
    const a = await createUserWithPassword(org, { email: uniqueEmail('a') })
    const b = await createUserWithPassword(org, { email: uniqueEmail('b') })
    for (let i = 0; i < LOGIN_LIMITS.accountIp + 1; i += 1) await post(a.email, 'wrong-password')
    expect((await post(b.email, b.password)).status).toBe(200)
  })

  it('Retry-After is the longest wait among the counters that are over their limit', async () => {
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('longest') })
    for (let i = 0; i < LOGIN_LIMITS.accountIp; i += 1) await post(email, 'wrong-password')
    await LoginAttempt.updateMany({ key: /^account-ip:/ }, { $set: { expiresAt: new Date(Date.now() + 60_000) } })
    await LoginAttempt.updateMany(
      { key: /^account:/ },
      { $set: { count: LOGIN_LIMITS.account, expiresAt: new Date(Date.now() + 600_000) } },
    )

    const res = await post(email, 'wrong-password') // over on both: 60 s and 600 s left
    expect(res.status).toBe(429)
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(590)
    expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(600)
  })

  it('a success clears this (account, IP) counter: four failures, a success, four more are still 401s', async () => {
    const { email, password } = await createUserWithPassword(org, { email: uniqueEmail('reset') })
    for (let i = 0; i < 4; i += 1) expect((await post(email, 'wrong-password')).status).toBe(401)
    expect((await post(email, password)).status).toBe(200)
    for (let i = 0; i < 4; i += 1) expect((await post(email, 'wrong-password')).status).toBe(401)
  })

  it('counts an unknown email like a known one, and answers it the same way', async () => {
    const email = uniqueEmail('nobody')
    for (let i = 0; i < LOGIN_LIMITS.accountIp; i += 1) expect((await post(email, 'wrong-password')).status).toBe(401)
    const res = await post(email, 'wrong-password')
    expect(res.status).toBe(429)
    expect(res.body.error.code).toBe('LOGIN_RATE_LIMITED')
  })

  it('exactly five of twelve simultaneous wrong attempts get through: the limit holds under concurrency', async () => {
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('burst') })
    const results = await Promise.all(Array.from({ length: 12 }, () => post(email, 'wrong-password')))
    const statuses = results.map((r) => r.status)
    expect(statuses.filter((s) => s === 401)).toHaveLength(LOGIN_LIMITS.accountIp)
    expect(statuses.filter((s) => s === 429)).toHaveLength(12 - LOGIN_LIMITS.accountIp)
  })

  it('starts a fresh window once the old one has ended', async () => {
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('expired-window') })
    for (let i = 0; i < LOGIN_LIMITS.accountIp; i += 1) await post(email, 'wrong-password')
    expect((await post(email, 'wrong-password')).status).toBe(429)

    await LoginAttempt.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } })

    expect((await post(email, 'wrong-password')).status).toBe(401)
  })
})

describe('per account across all IPs: 20 failures in 15 minutes', () => {
  it('blocks the account from a fresh IP once twenty failures have come from anywhere', async () => {
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('spread') })
    for (let i = 0; i < LOGIN_LIMITS.account; i += 1)
      expect(await statusFrom(`10.0.1.${i}`, email, 'wrong-password')).toBe(401)

    expect(await statusFrom('10.0.2.1', email, 'wrong-password')).toBe(429)
  })

  it('a success does not clear it: it counts the failures that came before and after', async () => {
    const { email, password } = await createUserWithPassword(org, { email: uniqueEmail('success-keeps') })
    for (let i = 0; i < LOGIN_LIMITS.account - 1; i += 1) await statusFrom(`10.0.3.${i}`, email, 'wrong-password')
    expect(await statusFrom('10.0.4.1', email, password)).toBe(200)

    expect(await statusFrom('10.0.4.2', email, 'wrong-password')).toBe(401) // the 20th failure
    expect(await statusFrom('10.0.4.3', email, 'wrong-password')).toBe(429)
  })
})

describe('per IP across all accounts: 50 failures in 15 minutes', () => {
  it('blocks the IP for every account, and only that IP', async () => {
    const known = await createUserWithPassword(org, { email: uniqueEmail('ip-known') })
    for (let i = 0; i < LOGIN_LIMITS.ip; i += 1) {
      expect(await statusFrom('10.9.9.9', uniqueEmail('guess'), 'wrong-password')).toBe(401)
    }

    expect(await statusFrom('10.9.9.9', known.email, known.password)).toBe(429)
    expect(await statusFrom('10.9.9.10', known.email, known.password)).toBe(200)
  })
})

describe('successes are not failures', () => {
  it('3 successes between 49 failures and the 50th leave the IP at 50: the 50th is a 401, the 51st a 429', async () => {
    const users = await Promise.all(
      [1, 2, 3].map((i) => createUserWithPassword(org, { email: uniqueEmail(`success-${i}`) })),
    )
    for (let i = 0; i < LOGIN_LIMITS.ip - 1; i += 1) {
      await statusFrom('10.8.8.8', uniqueEmail('guess'), 'wrong-password')
    }
    for (const u of users) expect(await statusFrom('10.8.8.8', u.email, u.password)).toBe(200)

    expect(await statusFrom('10.8.8.8', uniqueEmail('guess'), 'wrong-password')).toBe(401)
    expect(await statusFrom('10.8.8.8', uniqueEmail('guess'), 'wrong-password')).toBe(429)
  })
})

describe('the keyed hash', () => {
  const storedKeys = async (email) => {
    await LoginAttempt.deleteMany({})
    await post(email, 'wrong-password')
    return (await LoginAttempt.find().lean()).map((d) => d.key).sort()
  }

  it('is keyed by LOGIN_THROTTLE_KEY: another key gives other counters, the same key the same ones', async () => {
    const email = uniqueEmail('keyed')
    const saved = env.loginThrottleKey
    try {
      env.loginThrottleKey = 'throttle-key-one-0123456789abcdef'
      const one = await storedKeys(email)
      expect(await storedKeys(email)).toEqual(one)
      env.loginThrottleKey = 'throttle-key-two-0123456789abcdef'
      const two = await storedKeys(email)
      expect(two.find((k) => k.startsWith('account:'))).not.toBe(one.find((k) => k.startsWith('account:')))
    } finally {
      env.loginThrottleKey = saved
    }
  })

  it('does not depend on the JWT signing secret', async () => {
    const email = uniqueEmail('separate')
    const before = await storedKeys(email)
    const saved = env.jwtAccessSecret
    try {
      env.jwtAccessSecret = 'a-completely-different-signing-secret'
      expect(await storedKeys(email)).toEqual(before)
    } finally {
      env.jwtAccessSecret = saved
    }
  })
})

describe('what is stored', () => {
  it('keeps no email address in the counters', async () => {
    const email = uniqueEmail('privacy')
    await post(email, 'wrong-password')
    const keys = (await LoginAttempt.find().lean()).map((d) => d.key)
    expect(keys.length).toBe(3)
    expect(keys.join(' ')).not.toContain('@')
    expect(keys.join(' ')).not.toContain('privacy')
  })

  it('expires each counter at the end of its window', async () => {
    const before = Date.now()
    await post(uniqueEmail('ttl'), 'wrong-password')
    const docs = await LoginAttempt.find().lean()
    expect(docs).toHaveLength(3) // one per scope
    for (const doc of docs) {
      expect(doc.expiresAt.getTime()).toBeGreaterThanOrEqual(before + LOGIN_WINDOW_MS - 1000)
      expect(doc.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + LOGIN_WINDOW_MS + 1000)
    }
  })
})

describe('the answer for an unknown email and a wrong password', () => {
  it('is the same status, code and message', async () => {
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('same-known') })
    const wrongPassword = await post(email, 'wrong-password')
    const unknown = await post(uniqueEmail('same-unknown'), 'wrong-password')
    expect(wrongPassword.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(unknown.body).toEqual(wrongPassword.body)
    expect(unknown.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' })
  })
})

describe('IPv6 visitors are counted by /64 (audit R1-12)', () => {
  const inSubnet = (i) => `2001:db8:77:${(1).toString(16)}::${(i + 1).toString(16)}` // one /64, a new address each time

  it('50 failures spread over one /64 and many accounts block the whole /64, as 50 from one IPv4 address would', async () => {
    for (let i = 0; i < LOGIN_LIMITS.ip; i += 1) {
      expect(await statusFrom(inSubnet(i), uniqueEmail('v6spray'), 'wrong-password')).toBe(401)
    }
    expect(await statusFrom(inSubnet(999), uniqueEmail('v6spray'), 'wrong-password')).toBe(429)
  })

  it('another /64 is not blocked by it', async () => {
    for (let i = 0; i < LOGIN_LIMITS.ip + 1; i += 1) await statusFrom(inSubnet(i), uniqueEmail('v6a'), 'wrong-password')
    expect(await statusFrom('2001:db8:78:1::1', uniqueEmail('v6b'), 'wrong-password')).toBe(401)
  })

  it('the per (account, IP) counter follows the /64 too: six wrong tries from six addresses of one /64 are blocked', async () => {
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('v6acct') })
    for (let i = 0; i < LOGIN_LIMITS.accountIp; i += 1) {
      expect(await statusFrom(`2001:db8:79:1::${i + 1}`, email, 'wrong-password')).toBe(401)
    }
    expect(await statusFrom('2001:db8:79:1::ff', email, 'wrong-password')).toBe(429)
  })

  it('IPv4 is unchanged: 50 failures from one address block it, another address is free', async () => {
    for (let i = 0; i < LOGIN_LIMITS.ip; i += 1) await statusFrom('198.51.100.9', uniqueEmail('v4'), 'wrong-password')
    expect(await statusFrom('198.51.100.9', uniqueEmail('v4'), 'wrong-password')).toBe(429)
    expect(await statusFrom('198.51.100.10', uniqueEmail('v4'), 'wrong-password')).toBe(401)
  })
})
