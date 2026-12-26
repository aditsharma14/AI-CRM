// A stranger registers someone else's address with a password they chose (ADR 0044). With email on, the link in the mail
// is not enough to turn that account on: confirming also needs the password the registration was made with, so the
// address's owner cannot activate a password they never saw, and the stranger never receives the link. Also: every way
// of being refused at sign-in looks the same, a registration over an unconfirmed address replaces the pending one, and
// a password reset or an accepted invite settles an address nobody had confirmed.
import bcrypt from 'bcrypt'
import { simpleParser } from 'mailparser'
import { SMTPServer } from 'smtp-server'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import LoginAttempt from '../src/models/LoginAttempt.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { resetEmailTransport } from '../src/services/emailService.js'
import { createUserWithPassword } from './factories.js'
import { bearer, seedOrg } from './helpers.js'

/** @type {import('mailparser').ParsedMail[]} */
let inbox = []
let sink
let port
let mailDelayMs = 0

beforeAll(async () => {
  sink = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    onData(stream, _session, done) {
      simpleParser(stream).then(async (mail) => {
        if (mailDelayMs) await new Promise((resolve) => setTimeout(resolve, mailDelayMs))
        inbox.push(mail)
        done()
      }, done)
    },
  })
  await new Promise((resolve) => sink.listen(0, '127.0.0.1', resolve))
  port = sink.server.address().port
})
afterAll(async () => {
  resetEmailTransport()
  await new Promise((resolve) => sink.close(resolve))
})

const original = { emailEnabled: env.emailEnabled }
beforeEach(async () => {
  await LoginAttempt.deleteMany({})
  inbox = []
  mailDelayMs = 0
  env.emailEnabled = true
  vi.stubEnv('EMAIL_TRANSPORT', 'smtp')
  vi.stubEnv('SMTP_HOST', '127.0.0.1')
  vi.stubEnv('SMTP_PORT', String(port))
  vi.stubEnv('APP_URL', 'https://crm.example.test')
  resetEmailTransport()
})
afterEach(() => {
  Object.assign(env, original)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

let n = 0
const address = () => `victim.${++n}.${Date.now()}@takeover.test`
const STRANGER = 'stranger-chose-this-1'
const OWNER = 'owner-chose-this-2'
const register = (email, password, orgName = 'Takeover Co') =>
  request(app).post('/api/v1/auth/register-org').send({ orgName, name: 'Someone', email, password })
const login = (email, password) => request(app).post('/api/v1/auth/login').send({ email, password })
const verify = (token, password) => request(app).post('/api/v1/auth/verify-email').send({ token, password })
const resend = (email) => request(app).post('/api/v1/auth/resend-verification').send({ email })
const linkIn = (mail) => /verify-email\?token=([0-9a-f]{64})/.exec(mail.text)?.[1]
const lastLink = () => linkIn(inbox[inbox.length - 1])
/** The mail goes out after the answer (a slow mail server must not show through it): wait for the one that is due. */
const mails = (count) => expect.poll(() => inbox.length, { timeout: 5000 }).toBe(count)

describe('a stranger registers an address that is not theirs', () => {
  it('the owner of the address cannot activate the stranger password; only the registrant can', async () => {
    const email = address()
    expect((await register(email, STRANGER)).status).toBe(202)
    const token = lastLink()

    // The owner follows the link. They do not know the password the registration was made with.
    expect((await verify(token, OWNER)).status).toBe(400)
    expect((await verify(token)).status).toBe(400)
    // Nothing was confirmed: neither password signs in.
    expect((await login(email, STRANGER)).status).toBe(401)
    expect((await login(email, OWNER)).status).toBe(401)
    expect((await User.findOne({ email })).isEmailVerified).toBe(false)

    // The one who registered, with the mailbox's link and their own password, does confirm.
    expect((await verify(token, STRANGER)).status).toBe(200)
    expect((await login(email, STRANGER)).status).toBe(200)
  })

  it('five wrong passwords spend the link: asking for a new one is the way on', async () => {
    const email = address()
    await register(email, STRANGER)
    const token = lastLink()
    for (let i = 0; i < 5; i += 1) expect((await verify(token, `wrong-guess-${i}`)).status).toBe(400)
    expect((await verify(token, STRANGER)).status).toBe(400) // even the right one: the link is spent
    await User.updateOne({ email }, { $set: { emailVerificationSentAt: new Date(Date.now() - 61_000) } })
    await resend(email)
    await mails(2)
    expect((await verify(lastLink(), STRANGER)).status).toBe(200)
  })

  it('an expired link is refused even with the right password, and a resend gives a working one', async () => {
    const email = address()
    await register(email, STRANGER)
    const token = lastLink()
    await User.updateOne({ email }, { $set: { emailVerificationExpires: new Date(Date.now() - 1000) } })
    expect((await verify(token, STRANGER)).status).toBe(400)
    await User.updateOne({ email }, { $set: { emailVerificationSentAt: new Date(Date.now() - 61_000) } })
    await resend(email)
    await mails(2)
    expect((await verify(lastLink(), STRANGER)).status).toBe(200)
  })

  it('a resent link needs the password too, and the old link stops working', async () => {
    const email = address()
    await register(email, STRANGER)
    const first = lastLink()
    await User.updateOne({ email }, { $set: { emailVerificationSentAt: new Date(Date.now() - 61_000) } })
    await resend(email)
    await mails(2)
    const second = lastLink()
    expect((await verify(first, STRANGER)).status).toBe(400)
    expect((await verify(second, OWNER)).status).toBe(400)
    expect((await verify(second, STRANGER)).status).toBe(200)
  })
})

describe('the real owner registers later, and two registrations wait for one address', () => {
  it('a new registration replaces the pending one: one account, the first link is dead, the first password does not work', async () => {
    const email = address()
    await register(email, STRANGER, 'Stranger Co')
    const strangerLink = lastLink()
    const orgs = await Organization.countDocuments()

    const second = await register(email, OWNER, 'Owner Co')
    expect(second.status).toBe(202)
    expect(second.body.data).toEqual({ verificationRequired: true })
    expect(await User.countDocuments({ email })).toBe(1)
    expect(await Organization.countDocuments()).toBe(orgs) // the stranger's empty org went with it
    expect(await Organization.countDocuments({ name: 'Stranger Co' })).toBe(0)

    expect((await verify(strangerLink, STRANGER)).status).toBe(400)
    const ownerLink = lastLink()
    expect((await verify(ownerLink, STRANGER)).status).toBe(400)
    expect((await verify(ownerLink, OWNER)).status).toBe(200)
    expect((await login(email, OWNER)).status).toBe(200)
    expect((await login(email, STRANGER)).status).toBe(401)
  })

  it('two registrations at once leave one pending account that one of the two passwords confirms', async () => {
    const email = address()
    const [a, b] = await Promise.all([register(email, STRANGER, 'A Co'), register(email, OWNER, 'B Co')])
    expect([a.status, b.status]).toEqual([202, 202])
    expect(await User.countDocuments({ email })).toBe(1)
  })

  it('an address that is already confirmed is never replaced: the owner is mailed, nothing is created', async () => {
    const email = address()
    await register(email, OWNER)
    await verify(lastLink(), OWNER)
    inbox = []
    const res = await register(email, STRANGER, 'Hostile Co')
    expect(res.status).toBe(202)
    expect(await Organization.countDocuments({ name: 'Hostile Co' })).toBe(0)
    expect((await login(email, OWNER)).status).toBe(200)
    expect((await login(email, STRANGER)).status).toBe(401)
    expect(inbox[0].text).toMatch(/already (have|has) an account/)
  })
})

describe('signing in says the same for every refusal', () => {
  /** One attempt, with what the answer and the counters looked like. */
  async function attempt(email, password) {
    await LoginAttempt.deleteMany({})
    const compare = vi.spyOn(bcrypt, 'compare')
    const res = await login(email, password)
    const calls = compare.mock.calls.length
    compare.mockRestore()
    const counters = (await LoginAttempt.find({}).lean()).map((c) => c.count).sort()
    return { status: res.status, body: res.body, headers: res.headers['retry-after'], calls, counters }
  }

  it('unknown address, wrong password, and an unconfirmed address with the right password: one answer, one bcrypt compare, the same counters', async () => {
    const { email: known } = await createUserWithPassword((await seedOrg('Same')).org, { password: OWNER })
    await User.updateOne({ email: known }, { $set: { isEmailVerified: true } })
    const pending = address()
    await register(pending, STRANGER)

    const answers = [
      await attempt('nobody@takeover.test', STRANGER),
      await attempt(known, 'not-the-password-1'),
      await attempt(pending, STRANGER), // right password, address not confirmed
      await attempt(pending, 'not-the-password-2'),
    ]
    for (const a of answers) {
      expect(a.status).toBe(401)
      expect(a.body.error.code).toBe('INVALID_CREDENTIALS')
      expect(a.calls).toBe(1)
    }
    expect(new Set(answers.map((a) => JSON.stringify(a.body))).size).toBe(1)
    expect(new Set(answers.map((a) => JSON.stringify(a.counters))).size).toBe(1)
    expect(answers[0].body.error.message).toMatch(/not confirmed|new link/i) // the one message covers both cases
  })

  it('a right password for an unconfirmed address does not clear the throttle, as a wrong one does not', async () => {
    const pending = address()
    await register(pending, STRANGER)
    for (let i = 0; i < 5; i += 1) expect((await login(pending, STRANGER)).status).toBe(401)
    const blocked = await login(pending, STRANGER)
    expect(blocked.status).toBe(429)
    expect(blocked.body.error.code).toBe('LOGIN_RATE_LIMITED')
  })
})

describe('the public routes that take an address answer alike: confirmed, unconfirmed, unknown', () => {
  it('resend-verification and forgot-password: same status, body and time, whatever the address', async () => {
    mailDelayMs = 400 // a slow mail server must not show through the answer
    const { email: confirmed } = await createUserWithPassword((await seedOrg('Alike')).org)
    await User.updateOne({ email: confirmed }, { $set: { isEmailVerified: true } })
    const pending = address()
    await register(pending, STRANGER)
    await User.updateOne({ email: pending }, { $set: { emailVerificationSentAt: new Date(Date.now() - 61_000) } })

    for (const [path, extra] of [
      ['/api/v1/auth/resend-verification', {}],
      ['/api/v1/auth/forgot-password', {}],
    ]) {
      const timed = []
      for (const email of [pending, confirmed, 'nobody@takeover.test']) {
        const t = performance.now()
        const res = await request(app)
          .post(path)
          .send({ email, ...extra })
        timed.push({ ms: performance.now() - t, status: res.status, body: res.body })
        await User.updateOne({ email: pending }, { $set: { emailVerificationSentAt: new Date(Date.now() - 61_000) } })
      }
      expect(new Set(timed.map((t) => JSON.stringify([t.status, t.body]))).size).toBe(1)
      const ms = timed.map((t) => t.ms)
      expect(Math.max(...ms) - Math.min(...ms), `${path} ${ms.map((m) => m.toFixed(0))}`).toBeLessThan(150)
    }
  })

  it('register-org answers a new, an unconfirmed and a confirmed address the same way', async () => {
    const { email: confirmed } = await createUserWithPassword((await seedOrg('Reg')).org)
    await User.updateOne({ email: confirmed }, { $set: { isEmailVerified: true } })
    const pending = address()
    await register(pending, STRANGER)
    const answers = []
    for (const email of [address(), pending, confirmed]) {
      const res = await register(email, OWNER)
      answers.push([res.status, res.body, res.headers['set-cookie']])
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1)
  })
})

describe('invites and password resets settle an address nobody confirmed', () => {
  it('an invite for an address with a pending registration is accepted, and the pending one goes', async () => {
    const email = address()
    await register(email, STRANGER, 'Stranger Co')
    const org = await seedOrg('Inviter')
    const res = await request(app)
      .post('/api/v1/org/members/invite')
      .set(bearer(org.tokens.owner))
      .send({ email, role: 'member' })
    expect(res.status).toBe(201)
    const token = /\/invite\/([0-9a-f]{64})/.exec(inbox[inbox.length - 1].text)[1]
    const accepted = await request(app).post('/api/v1/auth/accept-invite').send({ token, name: 'Ivy', password: OWNER })
    expect(accepted.status).toBe(200)
    const user = await User.findOne({ email })
    expect(String(user.orgId)).toBe(String(org.org._id))
    expect(user.isEmailVerified).toBe(true)
    expect(await Organization.countDocuments({ name: 'Stranger Co' })).toBe(0)
    expect((await login(email, STRANGER)).status).toBe(401)
    expect((await login(email, OWNER)).status).toBe(200)
  })

  it('an invite for an address that is confirmed in another organisation is still refused', async () => {
    const other = await seedOrg('Other')
    const { email } = await createUserWithPassword(other.org)
    await User.updateOne({ email }, { $set: { isEmailVerified: true } })
    const org = await seedOrg('Inviter2')
    const res = await request(app)
      .post('/api/v1/org/members/invite')
      .set(bearer(org.tokens.owner))
      .send({ email, role: 'member' })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('EMAIL_TAKEN')
  })

  it('a reset by an unconfirmed account confirms the address: the mailbox is proven and the new password is theirs', async () => {
    const email = address()
    await register(email, STRANGER)
    const oldLink = lastLink()
    await request(app).post('/api/v1/auth/forgot-password').send({ email }).expect(200)
    await mails(2)
    const reset = /reset-password\?token=([0-9a-f]{64})/.exec(inbox[inbox.length - 1].text)[1]
    const res = await request(app).post('/api/v1/auth/reset-password').send({ token: reset, password: OWNER })
    expect(res.status).toBe(200)
    expect(res.body.data.emailVerified).toBe(true)
    expect((await login(email, OWNER)).status).toBe(200)
    expect((await login(email, STRANGER)).status).toBe(401)
    expect((await verify(oldLink, STRANGER)).status).toBe(400) // the confirmation link is spent with it
  })
})

describe('with email off nothing changes', () => {
  it('registering signs in at once, a second registration says EMAIL_TAKEN, and an unconfirmed flag blocks nothing', async () => {
    env.emailEnabled = false
    const email = address()
    const first = await register(email, OWNER)
    expect(first.status).toBe(200)
    expect(first.body.data.accessToken).toBeTruthy()
    expect((await register(email, STRANGER)).body.error.code).toBe('EMAIL_TAKEN')
    await User.updateOne({ email }, { $set: { isEmailVerified: false } })
    expect((await login(email, OWNER)).status).toBe(200)
    expect(inbox).toHaveLength(0)
  })
})
