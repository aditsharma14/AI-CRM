// A reset token is spent by one request, even when many arrive at once (audit R1-08): the token is consumed by one
// conditional write, not read and saved later, so two requests can't both pass the check.
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import User from '../src/models/User.js'
import { createUserWithPassword, issueResetToken } from './factories.js'
import { seedOrg } from './helpers.js'

const api = '/api/v1/auth'
let org

beforeAll(async () => {
  org = (await seedOrg('Reset race')).org
})

describe('POST /auth/reset-password used in parallel', () => {
  it('ten requests with one token: exactly one succeeds, and the password is that one', async () => {
    const email = `race.${Date.now()}@reset.test`
    const { user, password } = await createUserWithPassword(org, { email })
    const token = await issueResetToken(user._id)
    const passwords = Array.from({ length: 10 }, (_, i) => `parallel-password-${i}`)

    const results = await Promise.all(
      passwords.map((p) => request(app).post(`${api}/reset-password`).send({ token, password: p })),
    )

    const winners = results.map((r, i) => (r.status === 200 ? i : -1)).filter((i) => i >= 0)
    expect(winners).toHaveLength(1)
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(400)
      expect(r.body.error.code).toBe('INVALID_RESET_TOKEN')
    }
    const login = (p) => request(app).post(`${api}/login`).send({ email, password: p })
    // Two wrong tries, not nine: the login throttle (5 per account and address) would answer 429 to the rest.
    const loser = passwords.find((_, i) => i !== winners[0])
    expect((await login(password)).status).toBe(401)
    expect((await login(loser)).status).toBe(401)
    expect((await login(passwords[winners[0]])).status).toBe(200)
    const stored = await User.findById(user._id).select('+passwordResetTokenHash +passwordResetExpires +refreshTokens')
    expect(stored.passwordResetTokenHash).toBeUndefined()
  })

  it('a refresh token held by the old session no longer works after the reset', async () => {
    const email = `race2.${Date.now()}@reset.test`
    const { user } = await createUserWithPassword(org, { email })
    await User.updateOne(
      { _id: user._id },
      { $push: { refreshTokens: { hash: 'x'.repeat(64), family: 'f', createdAt: new Date() } } },
    )
    const token = await issueResetToken(user._id)
    expect(
      (await request(app).post(`${api}/reset-password`).send({ token, password: 'brand-new-password' })).status,
    ).toBe(200)
    const stored = await User.findById(user._id).select('+refreshTokens')
    expect(stored.refreshTokens).toHaveLength(0)
  })
})
