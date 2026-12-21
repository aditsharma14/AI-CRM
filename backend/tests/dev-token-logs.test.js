// The one place an invite link is printed: development with email off. Production never prints it, and with email on the
// link goes by mail (audit R2-09: CLAUDE.md rule 5 says so, so a test says so).
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { bearer, seedOrg } from './helpers.js'

const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
const original = { emailEnabled: env.emailEnabled, nodeEnv: env.nodeEnv }
afterEach(() => {
  Object.assign(env, original)
  consoleLog.mockClear()
})

let n = 0
async function invite() {
  const ctx = await seedOrg('Dev logs')
  const email = `dev.logs.${++n}.${Date.now()}@invite.test`
  const res = await request(app)
    .post('/api/v1/org/members/invite')
    .set(bearer(ctx.tokens.owner))
    .send({ email, role: 'member' })
  expect(res.status).toBe(201)
  return { email, res }
}
const printed = () => consoleLog.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[orgAdminService]'))

describe('the invite link in the console', () => {
  it('with email off in development, it is printed once, with the address', async () => {
    env.emailEnabled = false
    env.nodeEnv = 'development'
    const { email, res } = await invite()
    expect(printed()).toHaveLength(1)
    expect(printed()[0]).toBe(`[orgAdminService] Invite link for ${email}: ${res.body.data.inviteUrl}`)
  })

  it('in production it is never printed (the admin still gets the link in the response)', async () => {
    env.emailEnabled = false
    env.nodeEnv = 'production'
    const { res } = await invite()
    expect(printed()).toEqual([])
    expect(res.body.data.inviteUrl).toMatch(/^\/invite\/[0-9a-f]{64}$/)
  })

  it('with email on it is not printed (it goes by mail)', async () => {
    env.emailEnabled = true
    env.nodeEnv = 'development'
    await invite()
    expect(printed()).toEqual([])
  })
})
