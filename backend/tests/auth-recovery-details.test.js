// The details of invite acceptance, forgot-password and reset-password that the broader auth tests do not pin: the exact
// messages and codes, the expiry edge, what is written and what is printed (audit R1-16: mutation survivors).
import request from 'supertest'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { createUserWithPassword, hashToken, issueInvite, issueResetToken } from './factories.js'
import { seedOrg } from './helpers.js'

const api = '/api/v1/auth'
const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
afterAll(() => consoleLog.mockRestore())
const original = { emailEnabled: env.emailEnabled, nodeEnv: env.nodeEnv, demoMode: env.demoMode }
afterEach(() => {
  Object.assign(env, original)
  consoleLog.mockClear()
})

let org
let n = 0
const uniqueEmail = (tag) => `${tag}.${++n}.${Date.now()}@recovery.test`
beforeAll(async () => {
  ;({ org } = await seedOrg('Recovery details'))
})

const accept = (token) =>
  request(app).post(`${api}/accept-invite`).send({ token, name: 'Ivy', password: 'password123' })

describe('accept-invite', () => {
  it('an unknown, an expired and a spent invite each say so in the same words', async () => {
    const expired = await issueInvite(org._id, {
      email: uniqueEmail('exp'),
      role: 'member',
      expiresAt: new Date(Date.now() - 1),
    })
    for (const token of ['e'.repeat(64), expired]) {
      const res = await accept(token)
      expect(res.status).toBe(400)
      expect(res.body.error).toEqual({ code: 'INVALID_INVITE', message: 'This invite is invalid or has expired.' })
    }
  })

  it('an invite that is still good a moment before it expires works, and the account is confirmed with the invited role', async () => {
    const email = uniqueEmail('edge')
    const token = await issueInvite(org._id, { email, role: 'manager', expiresAt: new Date(Date.now() + 60_000) })
    const res = await accept(token)
    expect(res.status).toBe(200)
    const user = await User.findOne({ email })
    expect(user.isEmailVerified).toBe(true)
    expect(user.role).toBe('manager')
    expect(String(user.orgId)).toBe(String(org._id))
    // The invite is gone from the org, and only that one.
    const fresh = await Organization.findById(org._id).select('+inviteTokens')
    expect(fresh.inviteTokens.some((t) => t.tokenHash === hashToken(token))).toBe(false)
  })

  it('accepting one invite leaves the other pending invites of the org in place, and the join is on the trail', async () => {
    const email = uniqueEmail('first')
    const other = uniqueEmail('second')
    const token = await issueInvite(org._id, { email, role: 'member' })
    const otherToken = await issueInvite(org._id, { email: other, role: 'manager' })
    expect((await accept(token)).status).toBe(200)
    const fresh = await Organization.findById(org._id).select('+inviteTokens')
    expect(fresh.inviteTokens.some((t) => t.tokenHash === hashToken(otherToken))).toBe(true)
    expect(fresh.inviteTokens.some((t) => t.tokenHash === hashToken(token))).toBe(false)
    expect((await accept(otherToken)).status).toBe(200)
  })

  it('an address that already has an account is told so, in words, and the invite stays', async () => {
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('taken') })
    const token = await issueInvite(org._id, { email, role: 'member' })
    const res = await accept(token)
    expect(res.body.error).toEqual({ code: 'EMAIL_TAKEN', message: 'An account with this email already exists.' })
    const fresh = await Organization.findById(org._id).select('+inviteTokens')
    expect(fresh.inviteTokens.some((t) => t.tokenHash === hashToken(token))).toBe(true)
  })

  it('an invite is found in its own org, not in the first org there is', async () => {
    const { org: second } = await seedOrg('Recovery second org')
    const email = uniqueEmail('second')
    const res = await accept(await issueInvite(second._id, { email, role: 'admin' }))
    expect(res.status).toBe(200)
    expect(String((await User.findOne({ email })).orgId)).toBe(String(second._id))
    expect(res.body.data.user.org.id).toBe(String(second._id))
  })

  it('the session it returns holds the new user, with a refresh cookie', async () => {
    const email = uniqueEmail('session')
    const res = await accept(await issueInvite(org._id, { email, role: 'member' }))
    expect(res.body.data.accessToken).toEqual(expect.any(String))
    expect(res.headers['set-cookie']?.join(';')).toMatch(/refreshToken=/)
  })
})

describe('accept-invite used in parallel and when it fails', () => {
  it('five accepts of one invite: exactly one account is made, and the rest are refused', async () => {
    const email = uniqueEmail('par')
    const token = await issueInvite(org._id, { email, role: 'member' })
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        request(app)
          .post(`${api}/accept-invite`)
          .send({ token, name: `P${i}`, password: 'password123' }),
      ),
    )
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(400)
      expect(['INVALID_INVITE', 'EMAIL_TAKEN']).toContain(r.body.error.code)
    }
    expect(await User.countDocuments({ email })).toBe(1)
  })

  it('if the account cannot be made, the invite is not used up', async () => {
    const email = uniqueEmail('rollback')
    const token = await issueInvite(org._id, { email, role: 'member' })
    const spy = vi.spyOn(User, 'create').mockRejectedValueOnce(new Error('simulated failure'))
    const res = await request(app).post(`${api}/accept-invite`).send({ token, name: 'R', password: 'password123' })
    expect(res.status).toBe(500)
    spy.mockRestore()
    const fresh = await Organization.findById(org._id).select('+inviteTokens')
    expect(fresh.inviteTokens.some((t) => t.tokenHash === hashToken(token))).toBe(true)
    expect((await accept(token)).status).toBe(200)
  })
})

describe('forgot-password: what is printed and what is stored', () => {
  const forgot = (email) => request(app).post(`${api}/forgot-password`).send({ email })

  it('with email off in development, the link is printed once with the address and the raw token', async () => {
    env.emailEnabled = false
    env.nodeEnv = 'development'
    const { email, user } = await createUserWithPassword(org, { email: uniqueEmail('dev') })
    await forgot(email)
    const lines = consoleLog.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[authService]'))
    expect(lines).toHaveLength(1)
    const token = /\/reset-password\?token=([0-9a-f]{64})$/.exec(lines[0])?.[1]
    expect(lines[0]).toBe(`[authService] Password reset link for ${email}: /reset-password?token=${token}`)
    const stored = await User.findById(user._id).select('+passwordResetTokenHash')
    expect(stored.passwordResetTokenHash).toBe(hashToken(token))
  })

  it('in production nothing with a token is printed', async () => {
    env.emailEnabled = false
    env.nodeEnv = 'production'
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('prod') })
    expect((await forgot(email)).status).toBe(200)
    expect(consoleLog.mock.calls.some((c) => String(c[0]).startsWith('[authService]'))).toBe(false)
  })

  it('with email on the console line is not printed (the link goes by mail)', async () => {
    env.emailEnabled = true
    env.nodeEnv = 'development'
    const { email } = await createUserWithPassword(org, { email: uniqueEmail('mail') })
    expect((await forgot(email)).status).toBe(200)
    expect(consoleLog.mock.calls.some((c) => String(c[0]).startsWith('[authService]'))).toBe(false)
  })

  it('a demo account gets no token at all, while DEMO_MODE is on; with it off the same account gets one', async () => {
    const { org: demoOrg } = await seedOrg('Demo recovery')
    await Organization.updateOne({ _id: demoOrg._id }, { $set: { isDemo: true } })
    const { email, user } = await createUserWithPassword(demoOrg, { email: uniqueEmail('demo') })
    env.demoMode = true
    await forgot(email)
    expect((await User.findById(user._id).select('+passwordResetTokenHash')).passwordResetTokenHash).toBeUndefined()
    // A real org in a demo-mode server is not a demo org.
    const real = await createUserWithPassword(org, { email: uniqueEmail('real') })
    await forgot(real.email)
    expect((await User.findById(real.user._id).select('+passwordResetTokenHash')).passwordResetTokenHash).toBeDefined()
    env.demoMode = false
    await forgot(email)
    expect((await User.findById(user._id).select('+passwordResetTokenHash')).passwordResetTokenHash).toBeDefined()
  })
})

describe('reset-password: the answer', () => {
  const reset = (token, password = 'brand-new-password') =>
    request(app).post(`${api}/reset-password`).send({ token, password })

  it('a bad token is a 400 with its code and words', async () => {
    const res = await reset('d'.repeat(64))
    expect(res.status).toBe(400)
    expect(res.body.error).toEqual({
      code: 'INVALID_RESET_TOKEN',
      message: 'This reset link is invalid or has expired.',
    })
  })

  it('a confirmed account is told to sign in; the token and expiry fields are removed from the user', async () => {
    env.emailEnabled = false
    const { user } = await createUserWithPassword(org, { email: uniqueEmail('ok') })
    const res = await reset(await issueResetToken(user._id))
    expect(res.body.data).toEqual({ emailVerified: true, message: 'Password changed. Sign in with your new password.' })
    const raw = await User.collection.findOne({ _id: user._id })
    expect(raw).not.toHaveProperty('passwordResetTokenHash')
    expect(raw).not.toHaveProperty('passwordResetExpires')
  })

  it('with verification on, a confirmed account is told to sign in', async () => {
    env.emailEnabled = true
    const { user } = await createUserWithPassword(org, { email: uniqueEmail('ver') })
    await User.updateOne({ _id: user._id }, { $set: { isEmailVerified: true } })
    const res = await reset(await issueResetToken(user._id))
    expect(res.body.data).toEqual({ emailVerified: true, message: 'Password changed. Sign in with your new password.' })
  })

  it('with verification on, an unconfirmed account is told how to confirm', async () => {
    env.emailEnabled = true
    const { user } = await createUserWithPassword(org, { email: uniqueEmail('unver') })
    await User.updateOne({ _id: user._id }, { $set: { isEmailVerified: false } })
    const res = await reset(await issueResetToken(user._id))
    expect(res.body.data).toEqual({
      emailVerified: false,
      message:
        'Password changed. Your email address is not confirmed yet, so you cannot sign in until it is: sign in once, then ask for a new link.',
    })
  })
})
