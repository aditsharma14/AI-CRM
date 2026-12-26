// The session the API issues, below the routes: the claims of the access token, what the user record says about itself,
// when a stored refresh token has expired, and how many sign-ins (families) one user keeps. Written for the stage 7
// mutation survivors of authSession.js (sessions).
import jwt from 'jsonwebtoken'
import { afterEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/index.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import {
  expiredEntries,
  familyOf,
  isDemoOrg,
  isExpired,
  issueSession,
  MAX_REFRESH_FAMILIES,
  serializeUser,
} from '../src/services/authSession.js'
import { ttlToMs } from '../src/utils/duration.js'
import { hashToken } from '../src/utils/tokens.js'
import { seedOrg } from './helpers.js'

const claims = (token) => jwt.decode(token)
const HOUR = 3600 * 1000
let wasDemo = env.demoMode
afterEach(() => {
  env.demoMode = wasDemo
})

describe('serializeUser', () => {
  const id = '64b7f0f0f0f0f0f0f0f0f0f0'
  it('names the organisation when it is populated, and the avatar when there is one', () => {
    const out = serializeUser({
      _id: 'u1',
      name: 'Ana',
      email: 'a@x.dev',
      role: 'owner',
      avatarUrl: 'https://x/y.png',
      orgId: { _id: 'o1', name: 'Acme', plan: 'free', currency: 'EUR' },
    })
    expect(out).toEqual({
      id: 'u1',
      name: 'Ana',
      email: 'a@x.dev',
      role: 'owner',
      avatarUrl: 'https://x/y.png',
      org: { id: 'o1', name: 'Acme', plan: 'free', currency: 'EUR' },
    })
  })
  it('gives only the id of an organisation that is not populated, and a null avatar when there is none', () => {
    const out = serializeUser({ _id: 'u1', name: 'Ana', email: 'a@x.dev', role: 'owner', orgId: id })
    expect(out.org).toEqual({ id })
    expect(out.avatarUrl).toBeNull()
  })
})

describe('isExpired and expiredEntries are one rule', () => {
  const now = new Date('2026-12-01T12:00:00Z')
  const ttl = ttlToMs(env.refreshTokenTtl)
  it("the entry's own deadline decides, and a deadline equal to now has passed", () => {
    expect(isExpired({ expiresAt: new Date(now.getTime() - 1) }, now)).toBe(true)
    expect(isExpired({ expiresAt: new Date(now.getTime()) }, now)).toBe(true)
    expect(isExpired({ expiresAt: new Date(now.getTime() + 1) }, now)).toBe(false)
    // Its own deadline wins over an old creation date.
    expect(isExpired({ expiresAt: new Date(now.getTime() + HOUR), createdAt: new Date(0) }, now)).toBe(false)
  })
  it('an entry with no deadline is judged by its creation date plus the TTL, at the boundary too', () => {
    expect(isExpired({ createdAt: new Date(now.getTime() - ttl - 1) }, now)).toBe(true)
    expect(isExpired({ createdAt: new Date(now.getTime() - ttl) }, now)).toBe(true)
    expect(isExpired({ createdAt: new Date(now.getTime() - ttl + 1) }, now)).toBe(false)
    expect(isExpired({ createdAt: new Date(now.getTime() - HOUR) }, now)).toBe(false)
    expect(isExpired({}, now)).toBe(true)
  })
  it('the query says the same', () => {
    expect(expiredEntries(now)).toEqual({
      $or: [{ expiresAt: { $lte: now } }, { expiresAt: null, createdAt: { $lte: new Date(now.getTime() - ttl) } }],
    })
  })
})

describe('familyOf', () => {
  it("is the entry's family, or 32 characters derived from the hash of the hash", () => {
    expect(familyOf({ familyId: 'fam' }, 'h')).toBe('fam')
    expect(familyOf({}, 'abc')).toBe(hashToken('abc').slice(0, 32))
    expect(familyOf({}, 'abc')).toHaveLength(32)
    expect(familyOf({ familyId: null }, 'abc')).toBe(familyOf({}, 'abc'))
  })
})

describe('issueSession', () => {
  it('signs the claims: who, where, the role and the password generation', async () => {
    const { users, org } = await seedOrg('Claims')
    await User.updateOne({ _id: users.owner._id }, { $set: { tokenVersion: 3 } })
    const user = await User.findById(users.owner._id)
    const { accessToken, user: shown } = await issueSession(user)
    expect(claims(accessToken)).toMatchObject({ sub: String(user._id), orgId: String(org._id), role: 'owner', tv: 3 })
    expect(claims(accessToken)).not.toHaveProperty('demo')
    expect(shown.org).toMatchObject({ id: org._id, name: org.name })
  })

  it('a user from before token versions signs 0', async () => {
    const { users } = await seedOrg('Old version')
    await User.collection.updateOne({ _id: users.owner._id }, { $unset: { tokenVersion: '' } })
    const { accessToken } = await issueSession(await User.findById(users.owner._id))
    expect(claims(accessToken).tv).toBe(0)
  })

  it('refuses to start a session on a password generation that is no longer current, in words', async () => {
    const { users } = await seedOrg('Stale generation')
    const stale = await User.findById(users.owner._id)
    await User.updateOne({ _id: stale._id }, { $inc: { tokenVersion: 1 } })
    const err = await issueSession(stale).catch((e) => e)
    expect(err).toMatchObject({ status: 401, message: 'Invalid or expired session. Sign in again.' })
    const current = await User.findById(stale._id)
    await expect(issueSession(current)).resolves.toBeTruthy()
  })

  it('the demo claim: only with demo mode on AND a demo organisation', async () => {
    const demoOrg = await seedOrg('Demo org')
    const plainOrg = await seedOrg('Plain org')
    await Organization.updateOne({ _id: demoOrg.org._id }, { $set: { isDemo: true } })
    const sign = async (s, mode) => {
      env.demoMode = mode
      return claims((await issueSession(await User.findById(s.users.owner._id))).accessToken)
    }
    expect(await sign(demoOrg, true)).toMatchObject({ demo: true })
    expect(await sign(demoOrg, false)).not.toHaveProperty('demo')
    expect(await sign(plainOrg, true)).not.toHaveProperty('demo')
    expect(await isDemoOrg(demoOrg.org._id)).toBe(true)
    expect(await isDemoOrg(plainOrg.org._id)).toBe(false)
    expect(await isDemoOrg('64b7f0f0f0f0f0f0f0f0f0f0')).toBe(false)
  })

  it('drops expired tokens as it goes, and keeps the live ones', async () => {
    const { users } = await seedOrg('Prune')
    const live = { hash: 'live', familyId: 'f1', expiresAt: new Date(Date.now() + HOUR) }
    const dead = { hash: 'dead', familyId: 'f2', expiresAt: new Date(Date.now() - HOUR) }
    await User.updateOne({ _id: users.owner._id }, { $set: { refreshTokens: [live, dead] } })
    await issueSession(await User.findById(users.owner._id))
    const stored = (await User.findById(users.owner._id).select('+refreshTokens')).refreshTokens.map((t) => t.hash)
    expect(stored).toContain('live')
    expect(stored).not.toContain('dead')
    expect(stored).toHaveLength(2)
  })
})

describe('the sign-ins one user keeps', () => {
  const family = (i, extra = {}) => ({
    hash: `h${i}-${Math.random()}`,
    familyId: `fam${i}`,
    createdAt: new Date(Date.now() - (100 - i) * 1000),
    expiresAt: new Date(Date.now() + HOUR),
    ...extra,
  })
  const families = async (userId) => [
    ...new Set((await User.findById(userId).select('+refreshTokens')).refreshTokens.map((t) => t.familyId)),
  ]

  it('a login with 9 families keeps them all; with 10 it revokes the oldest; with 12 it trims to 10', async () => {
    for (const [count, expected] of [
      [9, 10],
      [10, 10],
      [12, 10],
    ]) {
      const { users } = await seedOrg('Cap')
      const list = Array.from({ length: count }, (_, i) => family(i))
      await User.updateOne({ _id: users.owner._id }, { $set: { refreshTokens: list } })
      await issueSession(await User.findById(users.owner._id))
      const kept = await families(users.owner._id)
      expect(kept, `from ${count}`).toHaveLength(expected)
      expect(kept).toHaveLength(Math.min(count + 1, MAX_REFRESH_FAMILIES))
      if (count >= 10) expect(kept).not.toContain('fam0')
      if (count === 9) expect(kept).toContain('fam0')
      if (count === 12) for (const gone of ['fam0', 'fam1', 'fam2']) expect(kept).not.toContain(gone)
    }
  })

  it('the oldest is by when the family started, not by its newest token', async () => {
    const { users } = await seedOrg('Cap by start')
    const list = Array.from({ length: 10 }, (_, i) => family(i))
    // fam0 started first but rotated just now; fam1 is the oldest by its newest token. fam0 is still the one to go.
    list.push({ ...family(0), hash: 'fam0-new', createdAt: new Date() })
    await User.updateOne({ _id: users.owner._id }, { $set: { refreshTokens: list } })
    await issueSession(await User.findById(users.owner._id))
    const kept = await families(users.owner._id)
    expect(kept).not.toContain('fam0')
    expect(kept).toContain('fam1')
    expect(
      (await User.findById(users.owner._id).select('+refreshTokens')).refreshTokens.map((t) => t.hash),
    ).not.toContain('fam0-new')
  })

  it('an entry from before families existed is revoked by its hash when its derived family is the oldest', async () => {
    const { users } = await seedOrg('Cap legacy')
    const legacy = {
      hash: 'legacy-hash',
      createdAt: new Date(Date.now() - 500 * 1000),
      expiresAt: new Date(Date.now() + HOUR),
    }
    await User.updateOne(
      { _id: users.owner._id },
      { $set: { refreshTokens: [legacy, ...Array.from({ length: 9 }, (_, i) => family(i))] } },
    )
    await issueSession(await User.findById(users.owner._id))
    const hashes = (await User.findById(users.owner._id).select('+refreshTokens')).refreshTokens.map((t) => t.hash)
    expect(hashes).not.toContain('legacy-hash')
    expect(await families(users.owner._id)).toHaveLength(10)
  })

  it('a refresh (a family is given) never revokes another', async () => {
    const { users } = await seedOrg('Refresh keeps')
    await User.updateOne(
      { _id: users.owner._id },
      { $set: { refreshTokens: Array.from({ length: 10 }, (_, i) => family(i)) } },
    )
    await issueSession(await User.findById(users.owner._id), { familyId: 'fam3' })
    expect(await families(users.owner._id)).toHaveLength(10)
    expect(await families(users.owner._id)).toContain('fam0')
  })

  it('works inside the transaction it is given: sees what it wrote, and is undone with it', async () => {
    const { users } = await seedOrg('Cap session')
    const list = Array.from({ length: 10 }, (_, i) => family(i))
    await expect(
      User.db.transaction(async (session) => {
        await User.updateOne({ _id: users.owner._id }, { $set: { refreshTokens: list } }, { session })
        await issueSession(await User.findById(users.owner._id).session(session), { session })
        const inside = (await User.findById(users.owner._id).select('+refreshTokens').session(session)).refreshTokens
        expect(new Set(inside.map((t) => t.familyId)).size).toBe(10)
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect((await User.findById(users.owner._id).select('+refreshTokens')).refreshTokens).toHaveLength(0)
  })

  it('an expired entry pruned inside a rolled back transaction is still there', async () => {
    const { users } = await seedOrg('Prune session')
    const dead = { hash: 'dead', familyId: 'fd', expiresAt: new Date(Date.now() - HOUR) }
    await User.updateOne({ _id: users.owner._id }, { $set: { refreshTokens: [dead] } })
    await expect(
      User.db.transaction(async (session) => {
        await issueSession(await User.findById(users.owner._id), { session })
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect((await User.findById(users.owner._id).select('+refreshTokens')).refreshTokens.map((t) => t.hash)).toEqual([
      'dead',
    ])
  })
})
