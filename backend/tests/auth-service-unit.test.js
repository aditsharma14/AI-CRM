// Registration's first rows, and the refresh token's whole life below the routes: a live token rotates once, a rotated one
// inside the grace window gets a sibling, after it the family is revoked and logged, an expired or unknown one is refused,
// and logout ends the family. Written for the stage 7 mutation survivors of authService.js (sessions).
import { afterEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { login, logout, refresh, registerOrg } from '../src/services/authService.js'
import { hashToken } from '../src/utils/tokens.js'
import { seedOrg } from './helpers.js'

afterEach(() => {
  env.emailEnabled = false
})
const HOUR = 3600 * 1000
const log = () => ({ warn: vi.fn() })
const stored = async (id) => (await User.findById(id).select('+refreshTokens')).refreshTokens
let n = 0
const addr = () => `auth-unit-${++n}-${Date.now()}@example.com`

/** Gives the user a stored refresh token with the fields given, and returns the raw token. */
async function give(userId, fields) {
  const raw = `raw-${Math.random().toString(16).slice(2)}-${n++}`
  await User.updateOne(
    { _id: userId },
    {
      $push: {
        refreshTokens: { hash: hashToken(raw), familyId: 'fam-1', expiresAt: new Date(Date.now() + HOUR), ...fields },
      },
    },
  )
  return raw
}

describe('registerOrg', () => {
  it('creates an org marked ready for counters and migrated money, with its owner as owner', async () => {
    const email = addr()
    const session = await registerOrg({ orgName: 'Unit Org', name: 'Una', email, password: 'Passw0rd!x' })
    const org = await Organization.findOne({ name: 'Unit Org' }).select('+stageTotalsReady +dealMoneyReady')
    expect(org.stageTotalsReady).toBe(true)
    expect(org.dealMoneyReady).toBe(true)
    const owner = await User.findOne({ email })
    expect(String(org.ownerId)).toBe(String(owner._id))
    expect(owner.isEmailVerified).toBe(true)
    expect(session.user.email).toBe(email)
  })

  it('with email off, a known address is refused in words', async () => {
    const email = addr()
    await registerOrg({ orgName: 'Known', name: 'K', email, password: 'Passw0rd!x' })
    const err = await registerOrg({ orgName: 'Again', name: 'K', email, password: 'Passw0rd!x' }).catch((e) => e)
    expect(err).toMatchObject({
      status: 400,
      code: 'EMAIL_TAKEN',
      message: 'An account with this email already exists.',
    })
    expect(await Organization.countDocuments({ name: 'Again' })).toBe(0)
  })
})

describe('login', () => {
  it('an unknown address and a wrong password get the same refusal, in words', async () => {
    const email = addr()
    await registerOrg({ orgName: 'Login words', name: 'L', email, password: 'Passw0rd!x' })
    const wrong = await login({ email, password: 'not-the-password' }, { ip: '198.51.100.1' }).catch((e) => e)
    const unknown = await login({ email: addr(), password: 'Passw0rd!x' }, { ip: '198.51.100.2' }).catch((e) => e)
    for (const e of [wrong, unknown])
      expect(e).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' })
  })
})

describe('refresh', () => {
  it('refuses a missing token in words', async () => {
    expect(await refresh(undefined, log()).catch((e) => e)).toMatchObject({
      status: 401,
      message: 'Missing refresh token.',
    })
  })

  it('rotates a live token once: the old one is marked, a new one in the same family is stored', async () => {
    const { users } = await seedOrg('Rotate')
    const raw = await give(users.owner._id, {})
    const out = await refresh(raw, log())
    expect(out.rawRefresh).toBeTruthy()
    const tokens = await stored(users.owner._id)
    expect(tokens.find((t) => t.hash === hashToken(raw)).rotatedAt).toBeTruthy()
    expect(tokens.find((t) => t.hash === hashToken(out.rawRefresh)).familyId).toBe('fam-1')
  })

  it("does not rotate an expired token, an unknown one, or one that is not the token's own", async () => {
    const { users } = await seedOrg('Expired')
    const dead = await give(users.owner._id, { expiresAt: new Date(Date.now() - HOUR) })
    for (const raw of [dead, 'never-stored']) {
      const err = await refresh(raw, log()).catch((e) => e)
      expect(err).toMatchObject({ status: 401, message: 'Invalid or expired refresh token.' })
    }
    expect((await stored(users.owner._id)).find((t) => t.hash === hashToken(dead)).rotatedAt).toBeFalsy()
  })

  it('an expired token that has no deadline of its own is judged by its creation date', async () => {
    const { users } = await seedOrg('Old entry')
    const raw = await give(users.owner._id, { expiresAt: undefined, createdAt: new Date(Date.now() - 400 * 24 * HOUR) })
    expect(await refresh(raw, log()).catch((e) => e)).toMatchObject({ status: 401 })
  })

  it('writes the family into a token from before families existed, and continues that family', async () => {
    const { users } = await seedOrg('No family')
    const raw = await give(users.owner._id, { familyId: undefined })
    const out = await refresh(raw, log())
    const tokens = await stored(users.owner._id)
    const old = tokens.find((t) => t.hash === hashToken(raw))
    expect(old.familyId).toBe(hashToken(hashToken(raw)).slice(0, 32))
    expect(tokens.find((t) => t.hash === hashToken(out.rawRefresh)).familyId).toBe(old.familyId)
  })

  it('a rotated token inside the grace window gets a sibling; at the edge too; after it the family is revoked and logged', async () => {
    const { users, org } = await seedOrg('Grace')
    const within = await give(users.owner._id, { rotatedAt: new Date(Date.now() - 5000) })
    const sibling = await refresh(within, log())
    expect(sibling.rawRefresh).toBeTruthy()
    expect((await stored(users.owner._id)).length).toBe(2)

    const replay = await give(users.owner._id, { familyId: 'fam-replay', rotatedAt: new Date(Date.now() - 60000) })
    const other = await give(users.owner._id, { familyId: 'fam-replay' })
    const spare = await give(users.owner._id, { familyId: 'fam-other' })
    const l = log()
    const err = await refresh(replay, l).catch((e) => e)
    expect(err).toMatchObject({ status: 401, message: 'Invalid or expired refresh token.' })
    const hashes = (await stored(users.owner._id)).map((t) => t.hash)
    expect(hashes).not.toContain(hashToken(replay))
    expect(hashes).not.toContain(hashToken(other))
    expect(hashes).toContain(hashToken(spare))
    expect(l.warn).toHaveBeenCalledTimes(1)
    const [fields, message] = l.warn.mock.calls[0]
    expect(message).toBe('refresh token reused after rotation: family revoked')
    expect(fields).toEqual({
      event: 'refresh_token_reuse',
      userId: String(users.owner._id),
      orgId: String(org._id),
      familyId: 'fam-replay',
      revoked: 2,
    })
  })

  it('the grace window ends at 10 seconds exactly', async () => {
    const { users } = await seedOrg('Grace edge')
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const at = new Date('2026-12-01T12:00:00.000Z')
      vi.setSystemTime(at)
      const edge = await give(users.owner._id, {
        familyId: 'fam-edge',
        rotatedAt: new Date(at.getTime() - 10_000),
        expiresAt: new Date(at.getTime() + HOUR),
      })
      const inside = await refresh(edge, log()).catch((e) => e)
      expect(inside.rawRefresh).toBeTruthy()
      const late = await give(users.owner._id, {
        familyId: 'fam-late',
        rotatedAt: new Date(at.getTime() - 10_001),
        expiresAt: new Date(at.getTime() + HOUR),
      })
      expect(await refresh(late, log()).catch((e) => e)).toMatchObject({ status: 401 })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('logout', () => {
  it('ends the whole family of the token, rotated ones too, and no other family', async () => {
    const { users } = await seedOrg('Logout')
    const mine = await give(users.owner._id, { familyId: 'fam-me' })
    const rotated = await give(users.owner._id, { familyId: 'fam-me', rotatedAt: new Date() })
    const other = await give(users.owner._id, { familyId: 'fam-else' })
    await logout(mine)
    const hashes = (await stored(users.owner._id)).map((t) => t.hash)
    expect(hashes).not.toContain(hashToken(mine))
    expect(hashes).not.toContain(hashToken(rotated))
    expect(hashes).toContain(hashToken(other))
  })

  it("does nothing for no token, an unknown token, or another user's token", async () => {
    const { users } = await seedOrg('Logout none')
    const keep = await give(users.owner._id, { familyId: 'fam-keep' })
    await logout(undefined)
    await logout('never-stored')
    expect((await stored(users.owner._id)).map((t) => t.hash)).toContain(hashToken(keep))
    const { users: others } = await seedOrg('Logout other')
    const mine = await give(others.owner._id, { familyId: 'fam-keep' })
    await logout(mine)
    expect((await stored(users.owner._id)).map((t) => t.hash)).toContain(hashToken(keep))
  })
})

describe('with several sign-ins stored', () => {
  it('a refresh rotates the token it was given, in its own family, and not another', async () => {
    const { users } = await seedOrg('Two sign-ins')
    const first = await give(users.owner._id, { familyId: 'fam-a' })
    const second = await give(users.owner._id, { familyId: 'fam-b' })
    const out = await refresh(second, log())
    const tokens = await stored(users.owner._id)
    expect(tokens.find((t) => t.hash === hashToken(first)).rotatedAt).toBeFalsy()
    expect(tokens.find((t) => t.hash === hashToken(second)).rotatedAt).toBeTruthy()
    expect(tokens.find((t) => t.hash === hashToken(out.rawRefresh)).familyId).toBe('fam-b')
  })

  it('a replayed token from before families existed is counted by its hash when the family is revoked', async () => {
    const { users } = await seedOrg('Legacy replay')
    const replay = await give(users.owner._id, { familyId: undefined, rotatedAt: new Date(Date.now() - 60000) })
    const l = log()
    await refresh(replay, l).catch(() => {})
    expect(l.warn.mock.calls[0][0].revoked).toBe(1)
    expect((await stored(users.owner._id)).map((t) => t.hash)).not.toContain(hashToken(replay))
  })

  it('a logout ends the family of the token it was given, not of another', async () => {
    const { users } = await seedOrg('Logout two')
    const first = await give(users.owner._id, { familyId: 'fam-a' })
    const second = await give(users.owner._id, { familyId: 'fam-b' })
    await logout(second)
    const hashes = (await stored(users.owner._id)).map((t) => t.hash)
    expect(hashes).toContain(hashToken(first))
    expect(hashes).not.toContain(hashToken(second))
  })
})

describe('two registrations of one new address at once', () => {
  it('email off: one wins, the other is refused (never two accounts)', async () => {
    const email = addr()
    const results = await Promise.allSettled([
      registerOrg({ orgName: 'Race A', name: 'A', email, password: 'Passw0rd!x' }),
      registerOrg({ orgName: 'Race B', name: 'B', email, password: 'Passw0rd!x' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const lost = results.find((r) => r.status === 'rejected')
    expect(lost.reason.code === 'EMAIL_TAKEN' || lost.reason.code === 11000).toBe(true)
    expect(await User.countDocuments({ email })).toBe(1)
    expect(await Organization.countDocuments({ name: { $in: ['Race A', 'Race B'] } })).toBe(1)
  })

  it('email on: both are answered alike, and one account is waiting', async () => {
    env.emailEnabled = true
    const email = addr()
    const results = await Promise.all([
      registerOrg({ orgName: 'Race C', name: 'C', email, password: 'Passw0rd!x' }),
      registerOrg({ orgName: 'Race D', name: 'D', email, password: 'Passw0rd!x' }),
    ])
    expect(results).toEqual([{ verificationRequired: true }, { verificationRequired: true }])
    expect(await User.countDocuments({ email })).toBe(1)
  })
})
