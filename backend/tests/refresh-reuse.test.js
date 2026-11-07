// Refresh-token families: a rotated token presented again inside the grace window is a concurrent refresh (two tabs)
// and gets a sibling; after it, it's reuse and revokes the whole family. Also expiry, logout and legacy tokens.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import User from '../src/models/User.js'
import { refresh as refreshSession, REFRESH_REUSE_GRACE_MS } from '../src/services/authService.js'
import { hashToken } from '../src/utils/tokens.js'
import { asRefreshCookie, createUserWithPassword, login, refreshCookieFrom, sessionCount } from './factories.js'
import { seedOrg } from './helpers.js'

const api = '/api/v1/auth'
let n = 0
const uniqueEmail = (tag) => `${tag}.${++n}.${Date.now()}@reuse.test`

const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
afterAll(() => consoleLog.mockRestore())

let org
beforeAll(async () => {
  ;({ org } = await seedOrg('Reuse'))
})

const refreshWith = (raw) => request(app).post(`${api}/refresh`).set('Cookie', asRefreshCookie(raw))

/** A signed-in user and their first refresh token. */
async function signedIn(tag) {
  const { email, password, user } = await createUserWithPassword(org, { email: uniqueEmail(tag) })
  const { refresh } = await login(email, password)
  return { user, email, password, refresh }
}

/** The stored entry for a raw token, or undefined once it's gone. */
async function entryOf(userId, raw) {
  const user = await User.findById(userId).select('+refreshTokens').lean()
  return user?.refreshTokens.find((t) => t.hash === hashToken(raw))
}

/** Moves a rotated token's rotation back in time, past the grace window. */
async function rotatedLongAgo(userId, raw) {
  await User.updateOne(
    { _id: userId, 'refreshTokens.hash': hashToken(raw) },
    { $set: { 'refreshTokens.$.rotatedAt': new Date(Date.now() - REFRESH_REUSE_GRACE_MS - 1000) } },
  )
}

describe('refresh token families', () => {
  it('a refresh keeps the family: the new token joins the family of the one it replaced', async () => {
    const { user, refresh: first } = await signedIn('family')
    const second = refreshCookieFrom(await refreshWith(first))

    const old = await entryOf(user._id, first)
    const next = await entryOf(user._id, second)
    expect(old.rotatedAt).toBeInstanceOf(Date)
    expect(next.rotatedAt ?? null).toBeNull()
    expect(next.familyId).toEqual(expect.any(String))
    expect(next.familyId).toBe(old.familyId)
  })

  it('each login starts its own family', async () => {
    const { user, email, password, refresh: a } = await signedIn('two-logins')
    const { refresh: b } = await login(email, password)
    expect((await entryOf(user._id, a)).familyId).not.toBe((await entryOf(user._id, b)).familyId)
  })
})

describe('two tabs refreshing at once (inside the grace window)', () => {
  it('both concurrent refreshes with the same token succeed, and nothing is revoked', async () => {
    const { user, refresh } = await signedIn('two-tabs')

    const results = await Promise.all([refreshWith(refresh), refreshWith(refresh)])

    expect(results.map((r) => r.status)).toEqual([200, 200])
    const [a, b] = results.map(refreshCookieFrom)
    expect(a).not.toBe(b)
    // Two live siblings in one family; both keep working.
    expect(await sessionCount(user._id)).toBe(2)
    expect((await refreshWith(a)).status).toBe(200)
    expect((await refreshWith(b)).status).toBe(200)
  })

  it('a rotated token presented again within the window gets a sibling in the same family', async () => {
    const { user, refresh: first } = await signedIn('grace')
    const second = refreshCookieFrom(await refreshWith(first))

    const again = await refreshWith(first)
    expect(again.status).toBe(200)
    const sibling = refreshCookieFrom(again)
    expect(sibling).not.toBe(second)
    expect((await entryOf(user._id, sibling)).familyId).toBe((await entryOf(user._id, first)).familyId)
    expect((await refreshWith(second)).status).toBe(200)
  })
})

describe('reuse (a rotated token presented after the grace window)', () => {
  it('is refused and revokes the whole family, including the newest token', async () => {
    const { user, refresh: first } = await signedIn('reuse')
    const second = refreshCookieFrom(await refreshWith(first))
    const third = refreshCookieFrom(await refreshWith(second))
    await rotatedLongAgo(user._id, first)

    const replay = await refreshWith(first)
    expect(replay.status).toBe(401)
    expect(replay.body.error.code).toBe('UNAUTHORIZED')

    expect((await refreshWith(third)).status).toBe(401)
    expect(await entryOf(user._id, first)).toBeUndefined()
    expect(await entryOf(user._id, second)).toBeUndefined()
    expect(await entryOf(user._id, third)).toBeUndefined()
  })

  it("leaves the user's other families (other devices) alone", async () => {
    const { user, email, password, refresh: laptop } = await signedIn('other-device')
    const { refresh: phone } = await login(email, password)
    refreshCookieFrom(await refreshWith(laptop))
    await rotatedLongAgo(user._id, laptop)

    expect((await refreshWith(laptop)).status).toBe(401)
    expect((await refreshWith(phone)).status).toBe(200)
  })

  it('logs one security event with ids only, never the token or its hash', async () => {
    const { user, refresh: first } = await signedIn('event')
    await refreshWith(first)
    await rotatedLongAgo(user._id, first)
    const familyId = (await entryOf(user._id, first)).familyId

    const lines = []
    const log = {
      info: (obj, msg) => lines.push({ level: 'info', ...obj, msg }),
      warn: (obj, msg) => lines.push({ level: 'warn', ...obj, msg }),
    }
    await expect(refreshSession(first, log)).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' })

    expect(lines).toEqual([
      expect.objectContaining({
        level: 'warn',
        event: 'refresh_token_reuse',
        userId: String(user._id),
        orgId: String(user.orgId),
        familyId,
        revoked: 2,
      }),
    ])
    const text = JSON.stringify(lines)
    expect(text).not.toContain(first)
    expect(text).not.toContain(hashToken(first))
  })

  it('logs nothing for a refresh inside the grace window', async () => {
    const { refresh: first } = await signedIn('quiet')
    await refreshWith(first)
    const lines = []
    const log = { info: (obj) => lines.push(obj), warn: (obj) => lines.push(obj) }
    await refreshSession(first, log)
    expect(lines).toEqual([])
  })
})

describe('expiry, logout and older tokens', () => {
  it('an expired token is refused without revoking its family', async () => {
    const { user, refresh: first } = await signedIn('expired')
    const second = refreshCookieFrom(await refreshWith(first))
    await User.updateOne(
      { _id: user._id, 'refreshTokens.hash': hashToken(first) },
      { $set: { 'refreshTokens.$.createdAt': new Date(Date.now() - 8 * 86_400_000) } },
    )

    expect((await refreshWith(first)).status).toBe(401)
    expect((await refreshWith(second)).status).toBe(200)
  })

  it('a refresh prunes entries older than the refresh TTL', async () => {
    const { user, refresh: first } = await signedIn('prune')
    await User.updateOne(
      { _id: user._id },
      {
        $push: {
          refreshTokens: { hash: 'old-hash', familyId: 'old-family', createdAt: new Date(Date.now() - 8 * 86_400_000) },
        },
      },
    )
    await refreshWith(first)
    const stored = await User.findById(user._id).select('+refreshTokens').lean()
    expect(stored.refreshTokens.map((t) => t.hash)).not.toContain('old-hash')
  })

  it('logout revokes the whole family, rotated tokens included, and no other', async () => {
    const { user, email, password, refresh: first } = await signedIn('logout-family')
    const { refresh: otherDevice } = await login(email, password)
    const second = refreshCookieFrom(await refreshWith(first))

    expect((await request(app).post(`${api}/logout`).set('Cookie', asRefreshCookie(second))).status).toBe(200)

    expect(await entryOf(user._id, first)).toBeUndefined()
    expect(await entryOf(user._id, second)).toBeUndefined()
    expect((await refreshWith(otherDevice)).status).toBe(200)
  })

  it('logging out twice, or with an unknown token, is a 200 that changes nothing', async () => {
    const { user, email, password, refresh } = await signedIn('logout-twice')
    const { refresh: otherDevice } = await login(email, password)
    const logout = (raw) => request(app).post(`${api}/logout`).set('Cookie', asRefreshCookie(raw))

    expect((await logout(refresh)).status).toBe(200)
    expect((await logout(refresh)).status).toBe(200)
    expect((await logout('not-a-token-we-issued')).status).toBe(200)
    expect(await sessionCount(user._id)).toBe(1)
    expect((await refreshWith(otherDevice)).status).toBe(200)
  })

  it('a token stored before families existed still refreshes, and its successor starts a family', async () => {
    const { user, refresh: first } = await signedIn('legacy')
    await User.updateOne(
      { _id: user._id, 'refreshTokens.hash': hashToken(first) },
      { $unset: { 'refreshTokens.$.familyId': '' } },
    )

    const res = await refreshWith(first)
    expect(res.status).toBe(200)
    const next = await entryOf(user._id, refreshCookieFrom(res))
    expect(next.familyId).toEqual(expect.any(String))
    expect((await entryOf(user._id, first)).familyId).toBe(next.familyId)
  })
})
