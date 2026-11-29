// Refresh-token lifetime kept on the server: each token's own expiresAt decides (not the cookie), expired entries are
// pruned on every write, a user keeps at most MAX_REFRESH_FAMILIES families (the oldest is revoked), and a reset clears all.
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import User from '../src/models/User.js'
import { MAX_REFRESH_FAMILIES } from '../src/services/authService.js'
import { ttlToMs } from '../src/utils/duration.js'
import { hashToken as hashOf } from '../src/utils/tokens.js'
import { asRefreshCookie, createUserWithPassword, issueResetToken, login, refreshCookieFrom } from './factories.js'
import { seedOrg } from './helpers.js'

const api = '/api/v1/auth'
const DAY = 86_400_000
let n = 0
const uniqueEmail = (tag) => `${tag}.${++n}.${Date.now()}@lifetime.test`

const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
afterAll(() => consoleLog.mockRestore())

let org
beforeAll(async () => {
  ;({ org } = await seedOrg('Lifetime'))
})

const refreshWith = (raw) => request(app).post(`${api}/refresh`).set('Cookie', asRefreshCookie(raw))

async function signedIn(tag) {
  const { email, password, user } = await createUserWithPassword(org, { email: uniqueEmail(tag) })
  const { refresh } = await login(email, password)
  return { user, email, password, refresh }
}

const storedTokens = async (userId) => (await User.findById(userId).select('+refreshTokens').lean()).refreshTokens
const entryOf = async (userId, raw) => (await storedTokens(userId)).find((t) => t.hash === hashOf(raw))
const familiesOf = async (userId) => new Set((await storedTokens(userId)).map((t) => t.familyId))

describe('server-side expiry', () => {
  it('stores expiresAt on every token, one refresh TTL after it was issued', async () => {
    const before = Date.now()
    const { user, refresh } = await signedIn('stores')
    const { expiresAt } = await entryOf(user._id, refresh)
    const ttl = ttlToMs(env.refreshTokenTtl)
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + ttl)
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + ttl)
  })

  it("refuses a token past its expiresAt even though the cookie hasn't expired", async () => {
    const { user, refresh } = await signedIn('past-expires-at')
    await User.updateOne(
      { _id: user._id, 'refreshTokens.hash': hashOf(refresh) },
      { $set: { 'refreshTokens.$.expiresAt': new Date(Date.now() - 1000) } },
    )
    expect((await refreshWith(refresh)).status).toBe(401)
  })

  it('expiresAt decides, not createdAt: an old createdAt with a later expiresAt still refreshes', async () => {
    const { user, refresh } = await signedIn('expires-at-wins')
    await User.updateOne(
      { _id: user._id, 'refreshTokens.hash': hashOf(refresh) },
      { $set: { 'refreshTokens.$.createdAt': new Date(Date.now() - 30 * DAY) } },
    )
    expect((await refreshWith(refresh)).status).toBe(200)
  })

  it('a token stored before expiresAt existed is judged by createdAt plus the TTL', async () => {
    const stale = await signedIn('legacy-stale')
    await User.updateOne(
      { _id: stale.user._id, 'refreshTokens.hash': hashOf(stale.refresh) },
      {
        $unset: { 'refreshTokens.$.expiresAt': '' },
        $set: { 'refreshTokens.$.createdAt': new Date(Date.now() - 8 * DAY) },
      },
    )
    expect((await refreshWith(stale.refresh)).status).toBe(401)

    const fresh = await signedIn('legacy-fresh')
    await User.updateOne(
      { _id: fresh.user._id, 'refreshTokens.hash': hashOf(fresh.refresh) },
      { $unset: { 'refreshTokens.$.expiresAt': '' } },
    )
    const res = await refreshWith(fresh.refresh)
    expect(res.status).toBe(200)
    expect((await entryOf(fresh.user._id, refreshCookieFrom(res))).expiresAt).toBeInstanceOf(Date)
  })
})

describe('pruning on every write', () => {
  const expired = { hash: 'expired-by-expires-at', familyId: 'old-a', expiresAt: new Date(Date.now() - 1000) }
  const legacyExpired = { hash: 'expired-legacy', familyId: 'old-b', createdAt: new Date(Date.now() - 30 * DAY) }

  it('a login drops expired entries (by expiresAt, and legacy ones by createdAt) and keeps live ones', async () => {
    const { user, email, password, refresh: live } = await signedIn('prune-login')
    await User.updateOne({ _id: user._id }, { $push: { refreshTokens: { $each: [expired, legacyExpired] } } })

    const { refresh: second } = await login(email, password)

    const hashes = (await storedTokens(user._id)).map((t) => t.hash)
    expect(hashes).not.toContain(expired.hash)
    expect(hashes).not.toContain(legacyExpired.hash)
    expect(hashes).toEqual(expect.arrayContaining([hashOf(live), hashOf(second)]))
  })

  it('a refresh drops expired entries too', async () => {
    const { user, refresh } = await signedIn('prune-refresh')
    await User.updateOne({ _id: user._id }, { $push: { refreshTokens: { $each: [expired, legacyExpired] } } })

    await refreshWith(refresh)

    const hashes = (await storedTokens(user._id)).map((t) => t.hash)
    expect(hashes).not.toContain(expired.hash)
    expect(hashes).not.toContain(legacyExpired.hash)
  })
})

describe(`the cap: at most ${MAX_REFRESH_FAMILIES} families per user`, () => {
  /** Logs in `count` more times, one family each. */
  async function loginTimes(email, password, count) {
    const raws = []
    for (let i = 0; i < count; i += 1) raws.push((await login(email, password)).refresh)
    return raws
  }

  it('the login that would be the 11th revokes the oldest family and keeps the other ten', async () => {
    const { user, email, password, refresh: oldest } = await signedIn('cap')
    const middle = await loginTimes(email, password, MAX_REFRESH_FAMILIES - 1)
    expect((await familiesOf(user._id)).size).toBe(MAX_REFRESH_FAMILIES)

    const { refresh: newest } = await login(email, password)

    expect((await familiesOf(user._id)).size).toBe(MAX_REFRESH_FAMILIES)
    expect(await entryOf(user._id, oldest)).toBeUndefined()
    expect((await refreshWith(oldest)).status).toBe(401)
    for (const raw of [...middle, newest]) expect(await entryOf(user._id, raw)).toBeDefined()
  })

  it('below the cap nothing is revoked', async () => {
    const { user, email, password, refresh: first } = await signedIn('under-cap')
    await loginTimes(email, password, MAX_REFRESH_FAMILIES - 2)
    expect((await familiesOf(user._id)).size).toBe(MAX_REFRESH_FAMILIES - 1)
    expect(await entryOf(user._id, first)).toBeDefined()
  })

  it('a refresh continues its family and never counts against, or trips, the cap', async () => {
    const { user, email, password, refresh: oldest } = await signedIn('refresh-no-cap')
    const others = await loginTimes(email, password, MAX_REFRESH_FAMILIES - 1)

    for (const raw of others) expect((await refreshWith(raw)).status).toBe(200)

    expect((await familiesOf(user._id)).size).toBe(MAX_REFRESH_FAMILIES)
    expect(await entryOf(user._id, oldest)).toBeDefined()
  })

  it("'oldest' is the family that started first, not the one whose newest token is oldest", async () => {
    const { user, email, password, refresh: a } = await signedIn('oldest-by-start')
    await loginTimes(email, password, MAX_REFRESH_FAMILIES - 1)
    // The first family is refreshed last, so its newest token is the youngest in the set.
    const aNext = refreshCookieFrom(await refreshWith(a))
    expect((await familiesOf(user._id)).size).toBe(MAX_REFRESH_FAMILIES)

    await login(email, password)

    expect(await entryOf(user._id, a)).toBeUndefined()
    expect(await entryOf(user._id, aNext)).toBeUndefined()
    expect((await familiesOf(user._id)).size).toBe(MAX_REFRESH_FAMILIES)
  })

  it('a user already over the cap (older data) is trimmed back to it by the next login, oldest first', async () => {
    const { user, email, password } = await signedIn('trim')
    const extra = Array.from({ length: 11 }, (_, i) => ({
      hash: `extra-${i}`,
      familyId: `extra-family-${i}`,
      createdAt: new Date(Date.now() - (20 - i) * 60_000),
      expiresAt: new Date(Date.now() + DAY),
    }))
    await User.updateOne({ _id: user._id }, { $push: { refreshTokens: { $each: extra } } })
    expect((await familiesOf(user._id)).size).toBe(12)

    await login(email, password)

    expect((await familiesOf(user._id)).size).toBe(MAX_REFRESH_FAMILIES)
    const hashes = (await storedTokens(user._id)).map((t) => t.hash)
    // The three oldest extras went; the rest of the extras, the first login and the new one stayed.
    expect(hashes).not.toContain('extra-0')
    expect(hashes).not.toContain('extra-2')
    expect(hashes).toContain('extra-3')
    expect(hashes).toContain('extra-10')
  })
})

describe('password reset', () => {
  it('clears every stored token, rotated ones included', async () => {
    const { user, email, password, refresh: first } = await signedIn('reset-all')
    await refreshWith(first) // leaves a rotated token and its successor
    await login(email, password)
    expect((await storedTokens(user._id)).length).toBeGreaterThanOrEqual(3)

    const token = await issueResetToken(user._id)
    const res = await request(app).post(`${api}/reset-password`).send({ token, password: 'brand-new-password' })
    expect(res.status).toBe(200)

    expect(await storedTokens(user._id)).toEqual([])
  })
})
