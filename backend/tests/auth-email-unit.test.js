// The auth mails and the confirm-and-resend steps below the routes: the four subjects, what a failed send logs, what a
// spent or foreign link does to other accounts, and the fixed time a resend takes. Written for the stage 7 mutation
// survivors of authEmailService.js and pendingRegistration.js (sessions, tenancy of the link).
import { simpleParser } from 'mailparser'
import { SMTPServer } from 'smtp-server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import { logger } from '../src/config/logger.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import {
  MAX_VERIFY_ATTEMPTS,
  RESEND_ANSWER_FLOOR_MS,
  resendVerification,
  sendAccountExists,
  sendInvite,
  sendPasswordReset,
  sendVerification,
  trySend,
  verifyEmail,
} from '../src/services/authEmailService.js'
import { resetEmailTransport } from '../src/services/emailService.js'
import { discardPending, findPending } from '../src/services/pendingRegistration.js'
import { hashToken } from '../src/utils/tokens.js'

/** @type {import('mailparser').ParsedMail[]} */
let inbox = []
let sink
let port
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
  resetEmailTransport()
  await new Promise((resolve) => sink.close(resolve))
})
const original = { emailEnabled: env.emailEnabled }
beforeEach(() => {
  inbox = []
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
const email = () => `auth-email-unit-${++n}-${Date.now()}@example.test`
/** A registration waiting for its link: unconfirmed, the owner of an empty org, mailed. */
async function pending(extra = {}) {
  const org = await Organization.create({ name: `Pending ${n}` })
  const address = email()
  const user = await User.create({
    orgId: org._id,
    name: 'Pat',
    email: address,
    password: 'Chosen-1-password',
    role: 'owner',
    isEmailVerified: false,
    emailVerificationSentAt: new Date(Date.now() - 120_000),
    ...extra,
  })
  await Organization.updateOne({ _id: org._id }, { $set: { ownerId: user._id } })
  return { org, user, address }
}
const linkTo = (user, raw = `raw-${Math.random().toString(16).slice(2)}`) =>
  User.updateOne(
    { _id: user._id },
    { $set: { emailVerificationTokenHash: hashToken(raw), emailVerificationExpires: new Date(Date.now() + 60_000) } },
  ).then(() => raw)
const mails = (count) => expect.poll(() => inbox.length, { timeout: 5000 }).toBe(count)

describe('the mails', () => {
  it('say what they are about, to the right address, with the link of this site', async () => {
    const to = email()
    await sendPasswordReset(to, 'tok1')
    await sendInvite(to, 'tok2', 'Acme Ltd')
    await sendAccountExists(to)
    const { user } = await pending()
    await sendVerification({ _id: user._id, email: user.email, name: 'Pat' })
    await mails(4)
    const bySubject = Object.fromEntries(inbox.map((m) => [m.subject, m]))
    expect(Object.keys(bySubject).sort()).toEqual(
      [
        'Confirm your email for Nimbus CRM',
        'Reset your Nimbus CRM password',
        'You already have a Nimbus CRM account',
        'You are invited to Acme Ltd on Nimbus CRM',
      ].sort(),
    )
    expect(bySubject['Reset your Nimbus CRM password'].text).toContain(
      'https://crm.example.test/reset-password?token=tok1',
    )
    expect(bySubject['You are invited to Acme Ltd on Nimbus CRM'].text).toContain(
      'https://crm.example.test/invite/tok2',
    )
    expect(bySubject['You already have a Nimbus CRM account'].text).toContain('/forgot-password')
    expect(bySubject['Confirm your email for Nimbus CRM'].to.text).toBe(user.email)
  })

  it('a send that fails is logged by name and subject only, and answers false', async () => {
    resetEmailTransport()
    vi.stubEnv('SMTP_PORT', '1')
    resetEmailTransport()
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const ok = await trySend({ to: 'x@example.test', subject: 'Secret subject line', text: 'body with a token' })
    expect(ok).toBe(false)
    expect(error).toHaveBeenCalledTimes(1)
    const [fields, message] = error.mock.calls[0]
    expect(message).toBe('email not sent')
    expect(fields.subject).toBe('Secret subject line')
    expect(fields.err).toEqual({ name: expect.any(String) })
    expect(Object.keys(fields.err)).toEqual(['name'])
    expect(JSON.stringify(fields)).not.toContain('body with a token')
    expect(await trySend({ to: 'x@example.test', subject: 's', text: 't' }).catch(() => 'threw')).not.toBe('threw')
  })
})

describe('verifyEmail', () => {
  it("the fifth wrong password spends only that account's link, not another pending account's", async () => {
    const bystander = await pending()
    const bystanderLink = await linkTo(bystander.user)
    const target = await pending()
    const link = await linkTo(target.user)
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS; i += 1)
      await expect(verifyEmail(link, `wrong-${i}`)).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_VERIFICATION_TOKEN',
      })
    const spent = await User.findById(target.user._id).select('+emailVerificationTokenHash')
    expect(spent.emailVerificationTokenHash).toBeUndefined()
    const other = await User.findById(bystander.user._id).select('+emailVerificationTokenHash')
    expect(other.emailVerificationTokenHash).toBe(hashToken(bystanderLink))
    await expect(verifyEmail(bystanderLink, 'Chosen-1-password')).resolves.toBeUndefined()
  })

  it('four wrong passwords do not spend it; the right one then confirms and clears the link and the count', async () => {
    const { user } = await pending()
    const link = await linkTo(user)
    for (let i = 0; i < MAX_VERIFY_ATTEMPTS - 1; i += 1) await verifyEmail(link, `wrong-${i}`).catch(() => {})
    await verifyEmail(link, 'Chosen-1-password')
    const after = await User.findById(user._id).select('+emailVerificationTokenHash +emailVerificationAttempts')
    expect(after.isEmailVerified).toBe(true)
    expect(after.emailVerificationTokenHash).toBeUndefined()
    expect(after.emailVerificationAttempts).toBeUndefined()
    await expect(verifyEmail(link, 'Chosen-1-password')).rejects.toMatchObject({ code: 'INVALID_VERIFICATION_TOKEN' })
  })

  it('a link that is confirmed by a parallel request answers the refusal, not success', async () => {
    const { user } = await pending()
    const link = await linkTo(user)
    const real = User.findOneAndUpdate.bind(User)
    vi.spyOn(User, 'findOneAndUpdate').mockImplementationOnce(() =>
      real({ _id: user._id, emailVerificationTokenHash: 'someone-else-took-it' }, { $set: {} }),
    )
    await expect(verifyEmail(link, 'Chosen-1-password')).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_VERIFICATION_TOKEN',
    })
  })

  it('a new link starts the count again', async () => {
    const { user } = await pending({ emailVerificationAttempts: 4 })
    await sendVerification({ _id: user._id, email: user.email, name: 'Pat' })
    expect(
      (await User.findById(user._id).select('+emailVerificationAttempts')).emailVerificationAttempts,
    ).toBeUndefined()
  })
})

describe('resendVerification', () => {
  it('answers an unknown address in no less than the floor and logs no error', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
    const started = Date.now()
    await resendVerification(email())
    expect(Date.now() - started).toBeGreaterThanOrEqual(RESEND_ANSWER_FLOOR_MS - 5)
    expect(error).not.toHaveBeenCalled()
  })

  it('mails one new link to an unconfirmed address asked for more than a minute ago, and none inside the minute', async () => {
    const { address, user } = await pending()
    await resendVerification(address)
    await mails(1)
    expect(inbox[0].subject).toBe('Confirm your email for Nimbus CRM')
    await resendVerification(address)
    await new Promise((r) => setTimeout(r, 150))
    expect(inbox).toHaveLength(1)
    const sentAt = (await User.findById(user._id).select('+emailVerificationSentAt')).emailVerificationSentAt
    expect(sentAt.getTime()).toBeGreaterThan(Date.now() - 5000)
  })

  it('logs a failure by name only, and still answers', async () => {
    const { address } = await pending()
    vi.spyOn(User, 'findOneAndUpdate').mockRejectedValue(
      Object.assign(new Error('secret detail 10.0.0.5'), { name: 'MongoNetworkError' }),
    )
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {})
    await resendVerification(address)
    expect(error).toHaveBeenCalledTimes(1)
    expect(error.mock.calls[0]).toEqual([{ err: { name: 'MongoNetworkError' } }, 'verification resend failed'])
  })
})

describe('pendingRegistration', () => {
  it('a pending registration is found, and removed with its empty org, only for that address', async () => {
    const a = await pending()
    const b = await pending()
    expect(String((await findPending(a.address))._id)).toBe(String(a.user._id))
    expect(await findPending(email())).toBeNull()
    expect(await User.db.transaction((s) => discardPending(a.address, s))).toBe(true)
    expect(await User.exists({ _id: a.user._id })).toBeFalsy()
    expect(await Organization.exists({ _id: a.org._id })).toBeFalsy()
    expect(await User.exists({ _id: b.user._id })).toBeTruthy()
    expect(await Organization.exists({ _id: b.org._id })).toBeTruthy()
    expect(await User.db.transaction((s) => discardPending(a.address, s))).toBe(false)
  })

  it('is not pending when confirmed, not the owner, signed in before, shared with others, or from before email existed', async () => {
    const confirmed = await pending({ isEmailVerified: true })
    const member = await pending({ role: 'member' })
    const signedIn = await pending({
      refreshTokens: [{ hash: 'h', familyId: 'f', expiresAt: new Date(Date.now() + 60_000) }],
    })
    const shared = await pending()
    await User.create({
      orgId: shared.org._id,
      name: 'Other',
      email: email(),
      password: 'Whatever-1-pass',
      role: 'member',
    })
    const legacy = await pending()
    await User.collection.updateOne({ _id: legacy.user._id }, { $unset: { emailVerificationSentAt: '' } })
    for (const p of [confirmed, member, signedIn, shared, legacy]) expect(await findPending(p.address)).toBeNull()
    expect(await User.db.transaction((s) => discardPending(shared.address, s))).toBe(false)
    expect(await User.exists({ _id: shared.user._id })).toBeTruthy()
  })

  it('a discard inside a transaction that fails removes nothing', async () => {
    const a = await pending()
    await expect(
      User.db.transaction(async (s) => {
        await discardPending(a.address, s)
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect(await User.exists({ _id: a.user._id })).toBeTruthy()
    expect(await Organization.exists({ _id: a.org._id })).toBeTruthy()
  })
})
