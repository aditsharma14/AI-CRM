// Password hashing under load and across the change of library. A burst of logins must not freeze the event loop (the
// API's other requests, its health check, wait behind it); hashes made by the earlier library must still sign in; and
// an over-long password is a wrong password, not a server error.
import { monitorEventLoopDelay } from 'node:perf_hooks'

import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import User from '../src/models/User.js'
import { createUserWithPassword } from './factories.js'
import { seedOrg } from './helpers.js'

const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
afterAll(() => consoleLog.mockRestore())

let org
beforeAll(async () => {
  ;({ org } = await seedOrg('Hashing'))
})

const post = (email, password) => request(app).post('/api/v1/auth/login').send({ email, password })

// Made with bcryptjs 3 (cost 10) before the move to a native bcrypt, for the password below.
const LEGACY_PASSWORD = 'legacy-password-1'
const LEGACY_2B = '$2b$10$R2QiY7C91J4rZQz3.ZIpjOtRhhRE9hWl0Ab57T6yBfdOOEr6WbtJO'
const LEGACY_2A = '$2a$10$R2QiY7C91J4rZQz3.ZIpjOtRhhRE9hWl0Ab57T6yBfdOOEr6WbtJO'

describe('the event loop during a burst of logins', () => {
  it('stays responsive: 20 simultaneous logins never hold it for more than 250 ms', async () => {
    const users = []
    for (let i = 0; i < 20; i += 1) users.push(await createUserWithPassword(org, { email: `burst.${i}@hashing.test` }))

    const loop = monitorEventLoopDelay({ resolution: 1 })
    loop.enable()
    const results = await Promise.all(users.map((u) => post(u.email, u.password)))
    loop.disable()

    expect(results.map((r) => r.status)).toEqual(Array(20).fill(200))
    // bcryptjs holds the loop for seconds here (about 4 s at 50 logins, scripts/bench/login.mjs); a native hasher
    // leaves it for a few milliseconds. 250 ms is generous for a busy machine.
    expect(loop.max / 1e6).toBeLessThan(250)
  }, 60_000)
})

describe('passwords stored before the change', () => {
  it.each([
    ['$2b$', LEGACY_2B],
    ['$2a$', LEGACY_2A],
  ])('a %s hash still signs in, and a wrong password still does not', async (_prefix, stored) => {
    const { email, user } = await createUserWithPassword(org, { email: `legacy.${_prefix.slice(1, 3)}@hashing.test` })
    await User.collection.updateOne({ _id: user._id }, { $set: { password: stored } })

    expect((await post(email, LEGACY_PASSWORD)).status).toBe(200)
    expect((await post(email, 'not-the-password')).status).toBe(401)
  })

  it('a new password is stored as a bcrypt hash at cost 10', async () => {
    const { user } = await createUserWithPassword(org, { email: 'new.hash@hashing.test' })
    const stored = (await User.findById(user._id).select('+password')).password
    expect(stored).toMatch(/^\$2[aby]\$10\$/)
  })
})

describe('an over-long password', () => {
  it('is a wrong password (401), never a 500', async () => {
    const { email } = await createUserWithPassword(org, { email: 'long.password@hashing.test' })
    const res = await post(email, 'x'.repeat(5000))
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS')
  })
})
