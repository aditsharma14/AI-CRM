// A password change or reset cuts off everything signed before it (plan 80 D12-D14, ADR 0041): older access tokens, refresh
// tokens and reset links are refused at once, a new sign-in works in the same second, a role change and a removal still work
// beside it, and the change leaves an audit entry with no secret in it.
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { ActivityLog } from '../src/models/Logs.js'
import User from '../src/models/User.js'
import { resetRevocationCache } from '../src/services/revocationService.js'
import { createUserWithPassword, hashToken, issueResetToken, login } from './factories.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
beforeEach(() => resetRevocationCache())

async function member(role = 'member') {
  const ctx = await seedOrg('Credentials')
  const made = await createUserWithPassword(ctx.org, { role })
  return { ...ctx, ...made }
}
const change = (token, currentPassword, newPassword) =>
  request(app).patch(`${api}/org/me/password`).set(bearer(token)).send({ currentPassword, newPassword })
const whoami = (token) => request(app).get(`${api}/leads`).set(bearer(token))

describe('changing the password (D12, D13, D14)', () => {
  it('refuses every older access token at once, and the old refresh token, but not a new sign-in in the same second', async () => {
    const { email, password } = await member()
    const first = await login(email, password)
    const second = await login(email, password)
    expect((await whoami(first.accessToken)).status).toBe(200)
    expect((await change(first.accessToken, password, 'a-brand-new-password')).status).toBe(200)
    expect((await whoami(first.accessToken)).status).toBe(401)
    expect((await whoami(second.accessToken)).status).toBe(401)
    expect(
      (await request(app).post(`${api}/auth/refresh`).set('Cookie', `refreshToken=${second.refresh}`)).status,
    ).toBe(401)
    const fresh = await login(email, 'a-brand-new-password') // the same second, with the new password
    expect((await whoami(fresh.accessToken)).status).toBe(200)
  })

  it('kills a reset link asked for before the change', async () => {
    const { user, email, password } = await member()
    const link = await issueResetToken(user._id)
    const { accessToken } = await login(email, password)
    expect((await change(accessToken, password, 'a-brand-new-password')).status).toBe(200)
    const used = await request(app)
      .post(`${api}/auth/reset-password`)
      .send({ token: link, password: 'attacker-chose-this' })
    expect(used.status).toBe(400)
    expect(used.body.error.code).toBe('INVALID_RESET_TOKEN')
    expect((await login(email, 'a-brand-new-password')).accessToken).toBeTruthy()
  })

  it('with the wrong current password changes nothing', async () => {
    const { user, email, password } = await member()
    const link = await issueResetToken(user._id)
    const { accessToken } = await login(email, password)
    const res = await change(accessToken, 'not-my-password', 'a-brand-new-password')
    expect(res.status).toBe(400)
    expect((await whoami(accessToken)).status).toBe(200)
    const after = await User.findById(user._id).select('+passwordResetTokenHash')
    expect(after.passwordResetTokenHash).toBe(hashToken(link))
    expect((await login(email, password)).accessToken).toBeTruthy()
  })

  it('two changes at once: one wins, the other is refused', async () => {
    const { email, password } = await member()
    const { accessToken } = await login(email, password)
    const results = await Promise.all([
      change(accessToken, password, 'first-new-password-1'),
      change(accessToken, password, 'second-new-password-2'),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
  })

  it('writes one audit entry that holds no password, hash or token', async () => {
    const { user, org, email, password } = await member()
    const { accessToken } = await login(email, password)
    await change(accessToken, password, 'a-brand-new-password')
    const entries = await ActivityLog.find({ orgId: org._id, action: 'password_change' }).lean()
    expect(entries).toHaveLength(1)
    expect(String(entries[0].userId)).toBe(String(user._id))
    const text = JSON.stringify(entries[0])
    for (const secret of [
      password,
      'a-brand-new-password',
      accessToken,
      (await User.findById(user._id).select('+password')).password,
    ])
      expect(text).not.toContain(secret)
  })
})

describe('resetting the password (D13)', () => {
  it('refuses the old access token at once, and a new sign-in works in the same second', async () => {
    const { user, email, password } = await member()
    const old = await login(email, password)
    const link = await issueResetToken(user._id)
    expect(
      (await request(app).post(`${api}/auth/reset-password`).send({ token: link, password: 'reset-to-this-one' }))
        .status,
    ).toBe(200)
    expect((await whoami(old.accessToken)).status).toBe(401)
    expect((await whoami((await login(email, 'reset-to-this-one')).accessToken)).status).toBe(200)
  })
})

describe('beside role changes and removals', () => {
  it('a demotion and then a password change: the old token is refused, a new sign-in carries the new role', async () => {
    const ctx = await member('manager')
    const old = await login(ctx.email, ctx.password)
    await request(app)
      .patch(`${api}/org/members/${ctx.user._id}/role`)
      .set(bearer(ctx.tokens.owner))
      .send({ role: 'member' })
    expect((await whoami(old.accessToken)).status).toBe(401) // the demotion alone refuses the old role
    const next = await login(ctx.email, ctx.password)
    expect((await change(next.accessToken, ctx.password, 'a-brand-new-password')).status).toBe(200)
    expect((await whoami(next.accessToken)).status).toBe(401)
    expect((await whoami((await login(ctx.email, 'a-brand-new-password')).accessToken)).status).toBe(200)
  })

  it('a password change and then a demotion: both are remembered, the newest token works', async () => {
    const ctx = await member('manager')
    const old = await login(ctx.email, ctx.password)
    await change(old.accessToken, ctx.password, 'a-brand-new-password')
    await request(app)
      .patch(`${api}/org/members/${ctx.user._id}/role`)
      .set(bearer(ctx.tokens.owner))
      .send({ role: 'member' })
    expect((await whoami(old.accessToken)).status).toBe(401)
    expect((await whoami((await login(ctx.email, 'a-brand-new-password')).accessToken)).status).toBe(200)
  })

  it('a removal after a password change still refuses every token', async () => {
    const ctx = await member('member')
    const old = await login(ctx.email, ctx.password)
    await change(old.accessToken, ctx.password, 'a-brand-new-password')
    const fresh = await login(ctx.email, 'a-brand-new-password')
    await request(app).delete(`${api}/org/members/${ctx.user._id}`).set(bearer(ctx.tokens.owner))
    expect((await whoami(fresh.accessToken)).status).toBe(401)
  })
})

describe('a second process', () => {
  it('refuses the old token within the cache time, by the same rule as a removal', async () => {
    const { email, password } = await member()
    const { accessToken } = await login(email, password)
    await change(accessToken, password, 'a-brand-new-password')
    // Another replica never saw this process's note: it reads the rows the next time it reloads (at most 5 s).
    resetRevocationCache()
    expect((await whoami(accessToken)).status).toBe(401)
  })
})
