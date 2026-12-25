// A successful password reset lets the person sign in again, even when the account was blocked by guesses (plan 80 review of
// stage 3, ADR 0042), and gives nobody else more guesses: only this account's own counters go, never an IP's, never another account's.
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import LoginAttempt from '../src/models/LoginAttempt.js'
import { login as loginService } from '../src/services/authService.js'
import { LOGIN_LIMITS } from '../src/services/loginThrottleService.js'
import { createUserWithPassword, issueResetToken } from './factories.js'
import { seedOrg } from './helpers.js'

let n = 0
const email = (tag) => `${tag}.${++n}.${Date.now()}@reset-throttle.test`
let org
beforeEach(async () => {
  await LoginAttempt.deleteMany({})
  ;({ org } = await seedOrg('Reset throttle'))
})

async function statusFrom(ip, address, password) {
  try {
    await loginService({ email: address, password }, { ip })
    return 200
  } catch (err) {
    return err.status
  }
}
const reset = async (user, password) =>
  request(app)
    .post('/api/v1/auth/reset-password')
    .send({ token: await issueResetToken(user._id), password })

describe('after a successful reset', () => {
  it('5 wrong passwords, then the reset, then the new password signs in (it was a 429)', async () => {
    const { user, email: address } = await createUserWithPassword(org, { email: email('five') })
    for (let i = 0; i < LOGIN_LIMITS.accountIp; i++) expect(await statusFrom('9.9.9.9', address, 'wrong-one')).toBe(401)
    expect(await statusFrom('9.9.9.9', address, 'wrong-one')).toBe(429)
    expect((await reset(user, 'the-new-password-1')).status).toBe(200)
    expect(await statusFrom('9.9.9.9', address, 'the-new-password-1')).toBe(200)
  })

  it('with the account-wide limit reached from many addresses, the person still signs in, from any address', async () => {
    const { user, email: address } = await createUserWithPassword(org, { email: email('wide') })
    for (let i = 0; i < LOGIN_LIMITS.account; i++) await statusFrom(`10.0.0.${i + 1}`, address, 'wrong-one')
    expect(await statusFrom('10.0.1.1', address, 'wrong-one')).toBe(429)
    expect((await reset(user, 'the-new-password-1')).status).toBe(200)
    expect(await statusFrom('10.0.1.1', address, 'the-new-password-1')).toBe(200)
    expect(await statusFrom('10.0.1.2', address, 'the-new-password-1')).toBe(200)
  })

  it('gives nobody else more guesses: an address at its own limit stays blocked for other accounts, and another account keeps its count', async () => {
    const victim = await createUserWithPassword(org, { email: email('victim') })
    const other = await createUserWithPassword(org, { email: email('other') })
    // One address guesses at 50 different accounts' worth of attempts: it is at the per-IP limit.
    for (let i = 0; i < LOGIN_LIMITS.ip; i++) await statusFrom('7.7.7.7', email('spray'), 'wrong-one')
    expect(await statusFrom('7.7.7.7', other.email, 'wrong-one')).toBe(429)
    for (let i = 0; i < 3; i++) await statusFrom('8.8.8.8', other.email, 'wrong-one')
    const before = (await LoginAttempt.findOne({ key: /^account:/, count: 3 }))?.count
    expect((await reset(victim.user, 'the-new-password-1')).status).toBe(200)
    expect(await statusFrom('7.7.7.7', other.email, 'wrong-one'), 'the sprayer is still blocked').toBe(429)
    expect(await statusFrom('7.7.7.7', victim.email, 'the-new-password-1'), 'the IP limit is not the account').toBe(429)
    expect((await LoginAttempt.findOne({ key: /^account:/, count: 3 }))?.count, "another account's count").toBe(before)
  })

  it('a reset that fails (a spent link) clears nothing', async () => {
    const { user, email: address } = await createUserWithPassword(org, { email: email('spent') })
    for (let i = 0; i < LOGIN_LIMITS.accountIp; i++) await statusFrom('9.9.9.9', address, 'wrong-one')
    const res = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: 'f'.repeat(64), password: 'the-new-password-1' })
    expect(res.status).toBe(400)
    expect(await statusFrom('9.9.9.9', address, 'wrong-one')).toBe(429)
    expect(user).toBeTruthy()
  })
})
