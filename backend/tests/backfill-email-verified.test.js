// scripts/backfill-email-verified.js: an account from before email verification (unconfirmed, no link ever mailed) is
// confirmed; a pending registration (it has a link time) and a confirmed account are never touched; dry run by default;
// idempotent (ADR 0044).
import { beforeAll, describe, expect, it } from 'vitest'

import { backfillEmailVerified } from '../scripts/backfill-email-verified.js'
import User from '../src/models/User.js'
import { createUserWithPassword } from './factories.js'
import { seedOrg } from './helpers.js'

let legacy
let pending
let confirmed

beforeAll(async () => {
  const org = (await seedOrg('Legacy')).org
  legacy = (await createUserWithPassword(org)).user
  pending = (await createUserWithPassword(org)).user
  confirmed = (await createUserWithPassword(org)).user
  await User.updateOne({ _id: legacy._id }, { $set: { isEmailVerified: false } })
  await User.updateOne({ _id: pending._id }, { $set: { isEmailVerified: false, emailVerificationSentAt: new Date() } })
  await User.updateOne({ _id: confirmed._id }, { $set: { isEmailVerified: true } })
})

const flag = async (user) => (await User.collection.findOne({ _id: user._id })).isEmailVerified

describe('backfill-email-verified', () => {
  it('a dry run counts and writes nothing', async () => {
    const result = await backfillEmailVerified()
    expect(result.apply).toBe(false)
    expect(result.users).toBeGreaterThanOrEqual(1)
    expect(await flag(legacy)).toBe(false)
  })

  it('--apply confirms the legacy account only, and a second run changes nothing', async () => {
    await backfillEmailVerified({ apply: true })
    expect(await flag(legacy)).toBe(true)
    expect(await flag(pending)).toBe(false)
    expect(await flag(confirmed)).toBe(true)
    expect((await backfillEmailVerified({ apply: true })).users).toBe(0)
  })
})
