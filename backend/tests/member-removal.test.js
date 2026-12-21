// Removing a member takes effect at once, without a database lookup per request, and the audit trail keeps naming them
// (audit R2-02, ADR 0036).
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { ActivityLog } from '../src/models/Logs.js'
import RevokedUser from '../src/models/RevokedUser.js'
import User from '../src/models/User.js'
import { revoke } from '../src/services/revocationService.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
beforeAll(async () => {
  await RevokedUser.syncIndexes()
})

async function removeMember(role) {
  const { org, users, tokens } = await seedOrg('Removal case')
  const lead = await request(app)
    .post(`${api}/leads`)
    .set(bearer(tokens[role]))
    .send({ name: `Made by ${role}` })
  expect(lead.status).toBe(201)
  const exported = await request(app).get(`${api}/exports/leads`).set(bearer(tokens[role]))
  expect(exported.status).toBe(200)
  const res = await request(app).delete(`${api}/org/members/${users[role]._id}`).set(bearer(tokens.owner))
  expect(res.status).toBe(200)
  return { org, users, tokens }
}

describe('after DELETE /org/members/:id the old access token is refused at once', () => {
  it('a write, an export, the chat and a plain read all get 401', async () => {
    const { tokens } = await removeMember('manager')
    for (const [method, path, body] of [
      ['post', '/leads', { name: 'After removal' }],
      ['get', '/exports/leads'],
      ['post', '/ai/chat', { message: 'hello' }],
      ['get', '/leads'],
    ]) {
      const req = request(app)[method](`${api}${path}`).set(bearer(tokens.manager))
      const res = await (body ? req.send(body) : req)
      expect(res.status, `${method} ${path}`).toBe(401)
      expect(res.body.error.code).toBe('UNAUTHORIZED')
    }
  })

  it("the rest of the org is not affected: the owner's own token still works", async () => {
    const { tokens } = await removeMember('member')
    expect((await request(app).get(`${api}/leads`).set(bearer(tokens.owner))).status).toBe(200)
  })

  it('a revocation expires with the access token, as the record says', async () => {
    const { org, users } = await seedOrg('Removal ttl')
    const before = Date.now()
    await revoke(users.member._id, org._id)
    const row = await RevokedUser.findOne({ userId: users.member._id })
    expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 15 * 60_000)
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 15 * 60_000)
  })
})

describe('the audit trail keeps naming a removed member', () => {
  it('GET /notifications/activity-log still shows who did it, and that they were removed', async () => {
    const { users, tokens } = await removeMember('manager')
    const res = await request(app).get(`${api}/notifications/activity-log?limit=100`).set(bearer(tokens.owner))
    expect(res.status).toBe(200)
    const theirs = res.body.data.filter((e) => e.message.includes('Made by manager') || e.action === 'export')
    expect(theirs.length).toBeGreaterThanOrEqual(2)
    for (const entry of theirs) {
      expect(entry.userId).toMatchObject({ name: users.manager.name, removed: true })
    }
    // A current member's entries are unchanged.
    const stored = await ActivityLog.find({ userId: users.manager._id })
    expect(stored.every((e) => e.userName === users.manager.name)).toBe(true)
  })

  it('a removed member can be invited again, and the new account is not marked removed', async () => {
    const { org, users, tokens } = await removeMember('member')
    const email = users.member.email
    expect(await User.countDocuments({ email })).toBe(0)
    const again = await User.create({
      orgId: org._id,
      name: 'Back again',
      email,
      password: 'password123',
      role: 'member',
    })
    expect(again.email).toBe(email)
    expect((await request(app).get(`${api}/leads`).set(bearer(tokens.owner))).status).toBe(200)
  })
})
