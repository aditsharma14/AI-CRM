// Changing and resetting a password below the API: which fields each of the two clears, the exact refusals and audit
// words, and that the audit write is in the same transaction as the change. Written for the stage 7 mutation survivors of
// credentialService.js (sessions).
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ActivityLog } from '../src/models/Logs.js'
import RevokedUser from '../src/models/RevokedUser.js'
import User from '../src/models/User.js'
import { changePassword, resetWithToken } from '../src/services/credentialService.js'
import { hashToken } from '../src/utils/tokens.js'
import { seedOrg } from './helpers.js'

afterEach(() => vi.restoreAllMocks())

let n = 0
/** A user with every kind of pending link and a refresh token, as someone half-way through sign-up and recovery would be. */
async function pending(overrides = {}) {
  const { org } = await seedOrg('Credential unit')
  n += 1
  const user = await User.create({
    orgId: org._id,
    name: 'Pending',
    email: `credential-unit-${n}-${Date.now()}@test.dev`,
    password: 'OldPassw0rd!',
    role: 'owner',
    isEmailVerified: false,
    passwordResetTokenHash: hashToken('reset-me'),
    passwordResetExpires: new Date(Date.now() + 60000),
    emailVerificationTokenHash: hashToken('verify-me'),
    emailVerificationExpires: new Date(Date.now() + 60000),
    emailVerificationAttempts: 2,
    refreshTokens: [{ hash: 'x', family: 'f', createdAt: new Date(), expiresAt: new Date(Date.now() + 60000) }],
    ...overrides,
  })
  return { org, user }
}
const raw = (id) => User.collection.findOne({ _id: id })

describe('resetWithToken', () => {
  it('sets the password, confirms the address, and clears every link, token and session of the account', async () => {
    const { user } = await pending()
    await resetWithToken('reset-me', 'NewPassw0rd!')
    const after = await raw(user._id)
    expect(after.isEmailVerified).toBe(true)
    for (const gone of [
      'passwordResetTokenHash',
      'passwordResetExpires',
      'emailVerificationTokenHash',
      'emailVerificationExpires',
      'emailVerificationAttempts',
    ])
      expect(after, gone).not.toHaveProperty(gone)
    expect(after.refreshTokens).toEqual([])
    expect(after.tokenVersion).toBe((user.tokenVersion ?? 0) + 1)
    const fresh = await User.findById(user._id).select('+password')
    expect(await fresh.comparePassword('NewPassw0rd!')).toBe(true)
    const entry = await ActivityLog.findOne({ userId: user._id, action: 'password_reset' })
    expect(entry.message).toBe('Reset their password with an emailed link')
    expect(await RevokedUser.findOne({ userId: user._id })).toMatchObject({ minVersion: after.tokenVersion })
  })

  it('refuses an unknown or spent link in words', async () => {
    await pending()
    const err = await resetWithToken('not-a-token', 'NewPassw0rd!').catch((e) => e)
    expect(err).toMatchObject({
      status: 400,
      code: 'INVALID_RESET_TOKEN',
      message: 'This reset link is invalid or has expired.',
    })
  })

  it('the audit entry is part of the transaction: if it fails, nothing changed', async () => {
    const { user } = await pending()
    const real = ActivityLog.create.bind(ActivityLog)
    vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
      await real(...args)
      throw new Error('boom after the audit entry')
    })
    await expect(resetWithToken('reset-me', 'NewPassw0rd!')).rejects.toThrow('boom')
    vi.restoreAllMocks()
    const after = await raw(user._id)
    expect(after.isEmailVerified).toBe(false)
    expect(after.passwordResetTokenHash).toBe(hashToken('reset-me'))
    expect(await ActivityLog.exists({ userId: user._id, action: 'password_reset' })).toBeFalsy()
    expect(await RevokedUser.exists({ userId: user._id })).toBeFalsy()
  })
})

describe('changePassword', () => {
  it('sets the password and the version, ends the sessions and the reset link, and leaves the address as it was', async () => {
    const { user } = await pending()
    await changePassword(user._id, { currentPassword: 'OldPassw0rd!', newPassword: 'NewPassw0rd!' })
    const after = await raw(user._id)
    expect(after.isEmailVerified).toBe(false)
    expect(after).not.toHaveProperty('passwordResetTokenHash')
    expect(after).not.toHaveProperty('passwordResetExpires')
    expect(after.emailVerificationTokenHash).toBe(hashToken('verify-me'))
    expect(after.emailVerificationAttempts).toBe(2)
    expect(after.refreshTokens).toEqual([])
    const entry = await ActivityLog.findOne({ userId: user._id, action: 'password_change' })
    expect(entry.message).toBe('Changed their password')
  })

  it('refuses a wrong current password and an unknown account in words, and writes nothing', async () => {
    const { user } = await pending()
    const wrong = await changePassword(user._id, {
      currentPassword: 'nope-nope-nope',
      newPassword: 'NewPassw0rd!',
    }).catch((e) => e)
    expect(wrong).toMatchObject({ status: 400, code: 'INVALID_PASSWORD', message: 'Current password is incorrect.' })
    expect(await ActivityLog.exists({ userId: user._id, action: 'password_change' })).toBeFalsy()
    const missing = await changePassword('64b7f0f0f0f0f0f0f0f0f0f0', { currentPassword: 'x', newPassword: 'y' }).catch(
      (e) => e,
    )
    expect(missing).toMatchObject({ status: 404, code: 'NOT_FOUND', message: 'Account not found.' })
  })

  it('a change that lost the race to another one is refused in words', async () => {
    const { user } = await pending()
    vi.spyOn(User, 'findById').mockReturnValue({
      select: async () => ({
        _id: user._id,
        password: 'a-hash-that-is-no-longer-stored',
        comparePassword: async () => true,
      }),
    })
    const err = await changePassword(user._id, { currentPassword: 'x', newPassword: 'NewPassw0rd!' }).catch((e) => e)
    expect(err).toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'Your password was changed by another request. Sign in again.',
    })
  })
})
