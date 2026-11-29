// An unknown email must cost about what a wrong password for a known one does: without a dummy bcrypt compare the
// unknown case answers in a millisecond or two and the response time tells an attacker which emails are registered.
// Tolerant on purpose: it compares medians over 20 runs each and only asks for the same order of magnitude.
import { performance } from 'node:perf_hooks'

import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import LoginAttempt from '../src/models/LoginAttempt.js'
import { DUMMY_PASSWORD_HASH } from '../src/services/authService.js'
import { createUserWithPassword } from './factories.js'
import { seedOrg } from './helpers.js'

const RUNS = 20
const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
afterAll(() => consoleLog.mockRestore())

let org
beforeAll(async () => {
  ;({ org } = await seedOrg('Timing'))
})

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

/** Milliseconds for one wrong-password login, with the throttle cleared so it never short-circuits. */
async function timeLogin(email) {
  await LoginAttempt.deleteMany({})
  const start = performance.now()
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'wrong-password' })
  const ms = performance.now() - start
  expect(res.status).toBe(401)
  return ms
}

describe('login timing', () => {
  it(`an unknown email takes about as long as a known one with a wrong password (median of ${RUNS} runs each)`, async () => {
    const { email } = await createUserWithPassword(org, { email: 'timing.known@timing.test' })
    await timeLogin(email) // warm-up: the first request pays for module and connection setup

    const known = []
    const unknown = []
    for (let i = 0; i < RUNS; i += 1) {
      known.push(await timeLogin(email))
      unknown.push(await timeLogin(`nobody.${i}@timing.test`))
    }

    const ratio = median(unknown) / median(known)
    // Equal cost gives about 1. Without the dummy compare it is about 0.05. Anything from 0.5 to 2 is the same
    // bcrypt-sized cost; the margin absorbs a busy machine.
    expect(ratio).toBeGreaterThan(0.5)
    expect(ratio).toBeLessThan(2)
  }, 60_000)

  it('the dummy hash is a real bcrypt hash at the same cost as stored passwords', async () => {
    const bcrypt = (await import('bcryptjs')).default
    const { user } = await createUserWithPassword(org, { email: 'timing.cost@timing.test' })
    const stored = (await (await import('../src/models/User.js')).default.findById(user._id).select('+password'))
      .password
    expect(bcrypt.getRounds(DUMMY_PASSWORD_HASH)).toBe(bcrypt.getRounds(stored))
  })
})
