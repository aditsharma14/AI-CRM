// Email on (docs/adr/0035): a real SMTP sink (smtp-server) receives the mail through nodemailer, so the transport is
// tested end to end. Verification is single use, expires, and is rate-limited; reset and invite links go by mail.
import { simpleParser } from 'mailparser'
import { SMTPServer } from 'smtp-server'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { assertEmailReadyForProduction, loadEmailSettings } from '../src/config/email.js'
import { env } from '../src/config/index.js'
import LoginAttempt from '../src/models/LoginAttempt.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { resetEmailTransport, sendEmail } from '../src/services/emailService.js'
import { createUserWithPassword } from './factories.js'
import { bearer, seedOrg } from './helpers.js'

/** @type {import('mailparser').ParsedMail[]} */
let inbox = []
let sink
let port
const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})

beforeAll(async () => {
  sink = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS', 'AUTH'],
    onData(stream, _session, done) {
      simpleParser(stream).then((mail) => {
        inbox.push(mail)
        done()
      }, done)
    },
  })
  await new Promise((resolve) => sink.listen(0, '127.0.0.1', resolve))
  port = sink.server.address().port
})
afterAll(async () => {
  consoleLog.mockRestore()
  resetEmailTransport()
  await new Promise((resolve) => sink.close(resolve))
})

const original = { emailEnabled: env.emailEnabled, nodeEnv: env.nodeEnv }
beforeEach(async () => {
  await LoginAttempt.deleteMany({}) // the throttle's counters live in MongoDB and outlast a test
  inbox = []
  env.emailEnabled = true
  vi.stubEnv('EMAIL_TRANSPORT', 'smtp')
  vi.stubEnv('SMTP_HOST', '127.0.0.1')
  vi.stubEnv('SMTP_PORT', String(port))
  vi.stubEnv('APP_URL', 'https://crm.example.test/')
  resetEmailTransport()
})
afterEach(() => {
  Object.assign(env, original)
  consoleLog.mockClear()
  vi.unstubAllEnvs()
})

let n = 0
const address = () => `owner.${++n}.${Date.now()}@verify.test`
const register = (email) =>
  request(app)
    .post('/api/v1/auth/register-org')
    .send({ orgName: 'Verify Co', name: 'Vera', email, password: 'password123' })
const tokenIn = (mail, path) => new RegExp(`${path}\\?token=([0-9a-f]{64})`).exec(mail.text)?.[1]
const login = (email) => request(app).post('/api/v1/auth/login').send({ email, password: 'password123' })
// Confirming takes the link and the password the registration was made with (ADR 0044).
const confirm = (token) => request(app).post('/api/v1/auth/verify-email').send({ token, password: 'password123' })
// Mail that follows an answer goes out after it (a slow mail server must not show through the answer): wait for it.
const mails = (count) => expect.poll(() => inbox.length, { timeout: 5000 }).toBe(count)

describe('registering with email on', () => {
  it('answers 202 with no session, mails one link, and stores only the hash', async () => {
    const email = address()
    const res = await register(email)
    expect(res.status).toBe(202)
    expect(res.body.data).toEqual({ verificationRequired: true })
    expect(res.headers['set-cookie']).toBeUndefined()
    expect(inbox).toHaveLength(1)
    expect(inbox[0].to.value[0].address).toBe(email)
    const token = tokenIn(inbox[0], '/verify-email')
    expect(inbox[0].text).toContain(`https://crm.example.test/verify-email?token=${token}`)
    const stored = await User.findOne({ email }).select('+emailVerificationTokenHash')
    expect(stored.isEmailVerified).toBe(false)
    expect(stored.emailVerificationTokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(stored.emailVerificationTokenHash).not.toBe(token)
  })

  it('cannot sign in until the link is used; the link works once', async () => {
    const email = address()
    await register(email)
    const blocked = await login(email)
    expect(blocked.status).toBe(401) // refused as a wrong password is (ADR 0044)
    expect(blocked.body.error.code).toBe('INVALID_CREDENTIALS')

    const token = tokenIn(inbox[0], '/verify-email')
    await confirm(token).expect(200)
    expect((await login(email)).status).toBe(200)

    const again = await confirm(token)
    expect(again.status).toBe(400)
    expect(again.body.error.code).toBe('INVALID_VERIFICATION_TOKEN')
  })

  it('an expired or invented token is refused', async () => {
    const email = address()
    await register(email)
    const token = tokenIn(inbox[0], '/verify-email')
    await User.updateOne({ email }, { $set: { emailVerificationExpires: new Date(Date.now() - 1000) } })
    expect((await confirm(token)).status).toBe(400)
    expect(
      (
        await request(app)
          .post('/api/v1/auth/verify-email')
          .send({ token: 'f'.repeat(64), password: 'password123' })
      ).status,
    ).toBe(400)
    expect((await User.findOne({ email })).isEmailVerified).toBe(false)
  })

  it('still registers when the mail cannot be sent (the owner asks for another link)', async () => {
    vi.stubEnv('SMTP_PORT', '1')
    resetEmailTransport()
    const email = address()
    expect((await register(email)).status).toBe(202)
    expect(await User.countDocuments({ email })).toBe(1)
  })

  it('an account that was verified before email was switched on keeps signing in', async () => {
    const { email } = await createUserWithPassword((await seedOrg('V')).org, { role: 'member' })
    await User.updateOne({ email }, { $set: { isEmailVerified: true } })
    expect((await login(email)).status).toBe(200)
  })
})

describe('EMAIL_REQUIRE_VERIFICATION=false (mail without gating sign-up)', () => {
  it('registers and signs in at once, sends no verification mail, and still mails a reset', async () => {
    vi.stubEnv('EMAIL_REQUIRE_VERIFICATION', 'false')
    const email = address()
    const res = await register(email)
    expect(res.status).toBe(200)
    expect(res.body.data.accessToken).toBeTruthy()
    expect(inbox).toHaveLength(0)
    expect((await User.findOne({ email })).isEmailVerified).toBe(true)
    await request(app).post('/api/v1/auth/forgot-password').send({ email }).expect(200)
    await mails(1)
    expect(tokenIn(inbox[0], '/reset-password')).toBeTruthy()
  })
  it('refuses a value that is not true or false at boot', () => {
    expect(() => loadEmailSettings({ EMAIL_REQUIRE_VERIFICATION: 'nope' }, { clientOrigin: undefined })).toThrow(
      /EMAIL_REQUIRE_VERIFICATION/,
    )
  })
})

describe('registering with an address that already has an account', () => {
  it('answers exactly as for a new address, creates nothing, and mails the owner of the address instead', async () => {
    const email = address()
    const first = await register(email)
    await confirm(tokenIn(inbox[0], '/verify-email')) // a registration nobody confirmed is replaced, not refused (ADR 0044)
    inbox = []
    const orgs = await Organization.countDocuments()
    const again = await register(email)
    expect(again.status).toBe(first.status)
    expect(again.body).toEqual(first.body)
    expect(again.headers['set-cookie']).toBeUndefined()
    expect(await Organization.countDocuments()).toBe(orgs)
    expect(await User.countDocuments({ email })).toBe(1)
    expect(inbox).toHaveLength(1)
    expect(inbox[0].to.value[0].address).toBe(email)
    expect(inbox[0].text).toMatch(/already (have|has) an account/)
    expect(inbox[0].text).toContain('https://crm.example.test/forgot-password')
    expect(inbox[0].text).not.toMatch(/token=/)
  })

  it('two registrations of a new address at once give the same answer and leave one account', async () => {
    const email = address()
    const [a, b] = await Promise.all([register(email), register(email)])
    expect([a.status, b.status]).toEqual([202, 202])
    expect(await User.countDocuments({ email })).toBe(1)
  })

  it('without verification (email on but not gating) there is no way to answer alike, so it says EMAIL_TAKEN', async () => {
    vi.stubEnv('EMAIL_REQUIRE_VERIFICATION', 'false')
    const email = address()
    await register(email)
    const again = await register(email)
    expect(again.status).toBe(400)
    expect(again.body.error.code).toBe('EMAIL_TAKEN')
  })
})

describe('resending the link', () => {
  const resend = (email) => request(app).post('/api/v1/auth/resend-verification').send({ email })

  it('sends a new link, once a minute, and the old one stops working', async () => {
    const email = address()
    await register(email)
    const first = tokenIn(inbox[0], '/verify-email')

    expect((await resend(email)).status).toBe(200)
    expect(inbox).toHaveLength(1) // inside the cooldown: nothing sent, same answer

    await User.updateOne({ email }, { $set: { emailVerificationSentAt: new Date(Date.now() - 61_000) } })
    expect((await resend(email)).status).toBe(200)
    await mails(2)
    const second = tokenIn(inbox[1], '/verify-email')
    expect(second).not.toBe(first)
    expect((await confirm(first)).status).toBe(400)
    expect((await confirm(second)).status).toBe(200)
  }, 90_000)

  it('parallel requests send one mail', async () => {
    const email = address()
    await register(email)
    await User.updateOne({ email }, { $set: { emailVerificationSentAt: new Date(Date.now() - 61_000) } })
    inbox = []
    await Promise.all([resend(email), resend(email), resend(email)])
    await mails(1)
    await new Promise((resolve) => setTimeout(resolve, 300)) // a second mail would have arrived by now
    expect(inbox).toHaveLength(1)
  })

  it('says the same, and sends nothing, for an unknown address or a verified one', async () => {
    const { email } = await createUserWithPassword((await seedOrg('R')).org)
    await User.updateOne({ email }, { $set: { isEmailVerified: true } })
    const known = await resend(email)
    const unknown = await resend('nobody@verify.test')
    expect(known.status).toBe(200)
    expect(unknown.status).toBe(200)
    expect(known.body).toEqual(unknown.body)
    expect(inbox).toHaveLength(0)
  })
})

describe('reset and invite mails', () => {
  it('a password reset goes by mail and is never printed', async () => {
    const { email } = await createUserWithPassword((await seedOrg('P')).org)
    await request(app).post('/api/v1/auth/forgot-password').send({ email }).expect(200)
    await mails(1)
    const token = tokenIn(inbox[0], '/reset-password')
    expect(token).toBeTruthy()
    expect(consoleLog).not.toHaveBeenCalled()
    await request(app).post('/api/v1/auth/reset-password').send({ token, password: 'brand-new-pass1' }).expect(200)
  })

  it('a reset by an unconfirmed account confirms the address: the link proved the mailbox (ADR 0044, was audit R1-21)', async () => {
    const email = address()
    await register(email)
    await request(app).post('/api/v1/auth/forgot-password').send({ email }).expect(200)
    await mails(2)
    const token = tokenIn(inbox[1], '/reset-password')
    const res = await request(app).post('/api/v1/auth/reset-password').send({ token, password: 'brand-new-pass1' })
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ emailVerified: true, message: 'Password changed. Sign in with your new password.' })
    const signedIn = await request(app).post('/api/v1/auth/login').send({ email, password: 'brand-new-pass1' })
    expect(signedIn.status).toBe(200)
  })

  it('a reset by a confirmed account says nothing about confirmation', async () => {
    const { email, user } = await createUserWithPassword((await seedOrg('Q')).org)
    await User.updateOne({ _id: user._id }, { isEmailVerified: true })
    await request(app).post('/api/v1/auth/forgot-password').send({ email }).expect(200)
    await mails(1)
    const token = tokenIn(inbox[0], '/reset-password')
    const res = await request(app).post('/api/v1/auth/reset-password').send({ token, password: 'brand-new-pass1' })
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ emailVerified: true, message: 'Password changed. Sign in with your new password.' })
  })

  it('an invite goes by mail, the response carries no link, and accepting it signs the invitee in verified', async () => {
    const org = await seedOrg('I')
    const email = address()
    const res = await request(app)
      .post('/api/v1/org/members/invite')
      .set(bearer(org.tokens.owner))
      .send({ email, role: 'member' })
    expect(res.status).toBe(201)
    expect(res.body.data).toBeNull()
    const link = /https:\/\/crm\.example\.test\/invite\/([0-9a-f]{64})/.exec(inbox[0].text)
    expect(link).toBeTruthy()
    const accepted = await request(app)
      .post('/api/v1/auth/accept-invite')
      .send({ token: link[1], name: 'Ivy', password: 'password123' })
    expect(accepted.status).toBe(200)
    expect((await User.findOne({ email })).isEmailVerified).toBe(true)
  })

  it('when the invite mail cannot be sent, the inviting admin gets the link instead', async () => {
    vi.stubEnv('SMTP_PORT', '1')
    resetEmailTransport()
    const org = await seedOrg('J')
    const res = await request(app)
      .post('/api/v1/org/members/invite')
      .set(bearer(org.tokens.owner))
      .send({ email: address(), role: 'member' })
    expect(res.status).toBe(201)
    expect(res.body.data.inviteUrl).toMatch(/^\/invite\/[0-9a-f]{64}$/)
  })
})

describe('the transports and their settings', () => {
  it('the console transport prints the mail in development and never its body in production', async () => {
    vi.stubEnv('EMAIL_TRANSPORT', 'console')
    await sendEmail({ to: 'a@b.test', subject: 'S', text: 'link token=abc' })
    expect(consoleLog.mock.calls.join(' ')).toContain('token=abc')
    consoleLog.mockClear()
    env.nodeEnv = 'production'
    await sendEmail({ to: 'a@b.test', subject: 'S', text: 'link token=abc' })
    expect(consoleLog).not.toHaveBeenCalled()
  })

  const ctx = { nodeEnv: 'development', emailEnabled: false, clientOrigin: 'http://localhost:5173' }
  it.each([
    [{ EMAIL_TRANSPORT: 'pigeon' }, /EMAIL_TRANSPORT/],
    [{ EMAIL_TRANSPORT: 'smtp' }, /SMTP_HOST/],
    [{ SMTP_PORT: '99999' }, /SMTP_PORT/],
    [{ SMTP_PORT: 'abc' }, /SMTP_PORT/],
    [{ SMTP_SECURE: 'yes' }, /SMTP_SECURE/],
  ])('refuses %j at boot', (source, message) => {
    expect(() => loadEmailSettings(source, ctx)).toThrow(message)
  })

  it('production with email on needs the smtp transport', () => {
    const prod = { ...ctx, nodeEnv: 'production', emailEnabled: true }
    expect(() => assertEmailReadyForProduction({}, prod)).toThrow(/EMAIL_TRANSPORT=smtp/)
    const smtp = { EMAIL_TRANSPORT: 'smtp', SMTP_HOST: 'smtp.example.test' }
    expect(() => assertEmailReadyForProduction(smtp, prod)).not.toThrow()
    expect(loadEmailSettings(smtp, prod).smtpPort).toBe(587)
  })

  it('links point at APP_URL, else the client origin, without a trailing slash', () => {
    expect(loadEmailSettings({ APP_URL: 'https://x.test//' }, ctx).appUrl).toBe('https://x.test')
    expect(loadEmailSettings({}, ctx).appUrl).toBe('http://localhost:5173')
  })
})

describe('limits beyond the cooldown (verify and resend)', () => {
  const resend = (email) => request(app).post('/api/v1/auth/resend-verification').send({ email })
  const verify = (token) => request(app).post('/api/v1/auth/verify-email').send({ token, password: 'password123' })

  it('a sixth resend for one address in the window is a 429 with Retry-After, whether or not the address exists', async () => {
    const known = address()
    const unknown = address()
    await register(known)
    for (let i = 0; i < 5; i += 1) {
      expect((await resend(known)).status).toBe(200)
      expect((await resend(unknown)).status).toBe(200)
    }
    for (const email of [known, unknown]) {
      const res = await resend(email)
      expect(res.status).toBe(429)
      expect(res.body.error.code).toBe('RATE_LIMITED')
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
    }
  })

  it('one IP asking for many addresses is stopped at 20 a window, and its limit does not depend on the address', async () => {
    for (let i = 0; i < 20; i += 1) expect((await resend(address())).status).toBe(200)
    expect((await resend(address())).status).toBe(429)
  })

  it('guessing verification tokens from one IP is a 429 after 30 tries', async () => {
    for (let i = 0; i < 30; i += 1) expect((await verify('a'.repeat(64))).status).toBe(400)
    const res = await verify('a'.repeat(64))
    expect(res.status).toBe(429)
    expect(res.body.error.code).toBe('RATE_LIMITED')
  })
})
