// A request already past `auth` when a removal or a demotion commits must not plant anything afterwards (audit N5-01,
// ADR 0037): 50 runs each of parallel webhook creates, stale re-enables and invites against the removal and against the
// demotion. After every run no endpoint of that person is active and no invite of theirs is pending.
import jwt from 'jsonwebtoken'
import request from 'supertest'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import Organization from '../src/models/Organization.js'
import RevokedUser from '../src/models/RevokedUser.js'
import User from '../src/models/User.js'
import WebhookEndpoint from '../src/models/WebhookEndpoint.js'
import { bearer, seedOrg } from './helpers.js'

// In production the URL check resolves the host's name, which takes tens of milliseconds: the window this test needs.
vi.mock('../src/utils/ssrf.js', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    assertPublicUrl: async (...args) => {
      await new Promise((r) => setTimeout(r, Math.random() * 25))
      return real.assertPublicUrl(...args)
    },
  }
})

const api = '/api/v1'
const RUNS = 50
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const later = (max, fn) => sleep(Math.random() * max).then(fn)

beforeAll(() => RevokedUser.syncIndexes())

async function newAdmin(ctx, n) {
  const [user] = await User.insertMany([
    {
      orgId: ctx.org._id,
      name: `racer ${n}`,
      email: `racer.${n}.${Date.now()}@race.test`,
      password: 'unused',
      role: 'admin',
    },
  ])
  const token = jwt.sign(
    { sub: String(user._id), orgId: String(ctx.org._id), role: 'admin' },
    process.env.JWT_ACCESS_SECRET,
    {
      expiresIn: '1h',
    },
  )
  return { user, token }
}

async function race(how) {
  const ctx = await seedOrg('Race')
  const owner = bearer(ctx.tokens.owner)
  const bad = []
  for (let i = 0; i < RUNS; i++) {
    const { user, token } = await newAdmin(ctx, i)
    const as = bearer(token)
    const first = await request(app)
      .post(`${api}/integrations/webhooks`)
      .set(as)
      .send({ url: `https://example.com/first-${i}`, events: ['lead.created'] })
    expect(first.status).toBe(201)
    const calls = [
      ...[0, 1, 2, 3].map((k) =>
        later(12, () =>
          request(app)
            .post(`${api}/integrations/webhooks`)
            .set(as)
            .send({ url: `https://example.com/race-${i}-${k}`, events: ['lead.created'] }),
        ),
      ),
      ...[0, 1].map((k) =>
        later(12, () =>
          request(app)
            .patch(`${api}/integrations/webhooks/${first.body.data._id}`)
            .set(as)
            .send({ active: true, description: `again ${k}` }),
        ),
      ),
      later(12, () =>
        request(app)
          .post(`${api}/org/members/invite`)
          .set(as)
          .send({ email: `friend.${i}.${Date.now()}@race.test`, role: 'manager' }),
      ),
      later(14, () =>
        how === 'remove'
          ? request(app).delete(`${api}/org/members/${user._id}`).set(owner)
          : request(app).patch(`${api}/org/members/${user._id}/role`).set(owner).send({ role: 'manager' }),
      ),
    ]
    const results = await Promise.all(calls)
    expect(results.at(-1).status).toBe(200)
    const active = await WebhookEndpoint.countDocuments({ orgId: ctx.org._id, createdBy: user._id, active: true })
    const org = await Organization.findById(ctx.org._id).select('+inviteTokens')
    const invites = org.inviteTokens.filter((t) => String(t.invitedBy) === String(user._id)).length
    if (active || invites) bad.push({ run: i, active, invites })
    await WebhookEndpoint.deleteMany({ orgId: ctx.org._id }) // the per-org cap
  }
  return bad
}

describe('a removal or a demotion racing the admin it is aimed at (audit N5-01)', () => {
  it('50 runs: nothing a removed admin sends in flight stays active or pending', async () => {
    expect(await race('remove')).toEqual([])
  }, 240_000)

  it('50 runs: nothing a demoted admin sends in flight stays active or pending', async () => {
    expect(await race('demote')).toEqual([])
  }, 240_000)
})
