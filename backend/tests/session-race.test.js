// A sign-in or a refresh that overlaps a password change or reset must not leave a session behind (plan 80 review of stage 3,
// ADR 0041). The change clears every refresh token; a token pushed after it would be refreshed into the NEW token version.
// Each case holds the request at its first write of the refresh tokens (after it read the user), lets the change commit,
// then lets the request go on, so the order is the same every run. The last test runs the same pairs with no hold.
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import User from '../src/models/User.js'
import { resetRevocationCache } from '../src/services/revocationService.js'
import { asRefreshCookie, createUserWithPassword, issueResetToken, login, refreshCookieFrom } from './factories.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const NEW = 'a-brand-new-password'
afterEach(() => {
  vi.restoreAllMocks()
  resetRevocationCache()
})

/** Holds the first prune of refresh tokens (the first thing a new session does) until `release()`. */
function holdFirstSessionWrite() {
  let release
  let reached
  const held = new Promise((r) => (release = r))
  const at = new Promise((r) => (reached = r))
  const original = User.updateOne.bind(User)
  let first = true
  vi.spyOn(User, 'updateOne').mockImplementation(async (...args) => {
    if (first && args[1]?.$pull?.refreshTokens) {
      first = false
      reached()
      await held
    }
    return original(...args)
  })
  return { at, release }
}

async function account() {
  const ctx = await seedOrg('Session race')
  return createUserWithPassword(ctx.org)
}
const changeWith = (token, from, to = NEW) =>
  request(app).patch(`${api}/org/me/password`).set(bearer(token)).send({ currentPassword: from, newPassword: to })
const refresh = (raw) => request(app).post(`${api}/auth/refresh`).set('Cookie', asRefreshCookie(raw))
const stored = async (userId) => (await User.findById(userId).select('+refreshTokens')).refreshTokens.length

/** Runs `session` held at its first write, runs `commit` meanwhile, then lets `session` go on. */
async function overlap(session, commit) {
  const gate = holdFirstSessionWrite()
  const running = session().then((r) => r)
  const first = await Promise.race([gate.at.then(() => 'held'), running.then(() => 'done')])
  if (first !== 'held') throw new Error('the request finished without reaching its first session write')
  const changed = await commit()
  gate.release()
  return { answer: await running, changed }
}

describe.each([
  ['a password change', async (u, tokens) => changeWith(tokens.accessToken, u.password)],
  [
    'a password reset',
    async (u) =>
      request(app)
        .post(`${api}/auth/reset-password`)
        .send({ token: await issueResetToken(u.user._id), password: NEW }),
  ],
])('a request that overlaps %s', (_name, commit) => {
  it('a sign-in with the old password ends in 401 and leaves no refresh token', async () => {
    const u = await account()
    const other = await login(u.email, u.password)
    const { answer, changed } = await overlap(
      () => request(app).post(`${api}/auth/login`).send({ email: u.email, password: u.password }),
      () => commit(u, other),
    )
    expect(changed.status).toBe(200)
    expect(answer.status).toBe(401)
    expect(refreshCookieFrom(answer)).toBeFalsy()
    expect(await stored(u.user._id)).toBe(0)
  })

  it('a refresh ends in 401 and leaves no refresh token', async () => {
    const u = await account()
    const session = await login(u.email, u.password)
    const { answer, changed } = await overlap(
      () => refresh(session.refresh),
      () => commit(u, session),
    )
    expect(changed.status).toBe(200)
    expect(answer.status).toBe(401)
    expect(await stored(u.user._id)).toBe(0)
  })

  it('a second tab refreshing inside the grace window (the sibling) ends in 401 and leaves no refresh token', async () => {
    const u = await account()
    const session = await login(u.email, u.password)
    expect((await refresh(session.refresh)).status).toBe(200) // the first tab rotated it
    const { answer, changed } = await overlap(
      () => refresh(session.refresh),
      () => commit(u, session),
    )
    expect(changed.status).toBe(200)
    expect(answer.status).toBe(401)
    expect(await stored(u.user._id)).toBe(0)
  })
})

describe('two tabs refreshing together', () => {
  it('both get a session when nothing else happens', async () => {
    const u = await account()
    const session = await login(u.email, u.password)
    const [a, b] = await Promise.all([refresh(session.refresh), refresh(session.refresh)])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(await stored(u.user._id)).toBeGreaterThan(0)
  })
})

describe('the same pairs with no hold', () => {
  it('40 rounds in a random order: nothing a sign-in or refresh made outlives the change', async () => {
    let s = 20261226
    const rand = (n) => {
      s = (s * 1664525 + 1013904223) % 4294967296
      return s % n
    }
    const tally = { sessions: 0, refused: 0 }
    for (let round = 0; round < 40; round++) {
      const u = await account()
      const session = await login(u.email, u.password)
      const actions = [
        () => request(app).post(`${api}/auth/login`).send({ email: u.email, password: u.password }),
        () => refresh(session.refresh),
        () => refresh(session.refresh),
      ]
      const picked = Array.from({ length: 3 }, () => actions[rand(actions.length)])
      const [changed, ...answers] = await Promise.all([
        changeWith(session.accessToken, u.password),
        ...picked.map((f) => f()),
      ])
      expect(changed.status).toBe(200)
      for (const a of answers) {
        tally[a.status === 200 ? 'sessions' : 'refused'] += 1
        expect([200, 401], JSON.stringify(a.body)).toContain(a.status)
      }
      // Whatever answered 200 did so before the change took the tokens; none may have been stored after it.
      expect(await stored(u.user._id), `round ${round}`).toBe(0)
      for (const a of answers) {
        const raw = refreshCookieFrom(a)
        if (raw) expect((await refresh(raw)).status, `round ${round}`).toBe(401)
      }
    }
    expect(tally.sessions + tally.refused).toBe(120)
  }, 300_000)
})
