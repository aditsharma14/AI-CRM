// Pending invites can be listed and revoked (audit R1-11): an invite sent to a mistyped address no longer stays good for
// seven days. Listing needs members:manage; revoking follows the membership policy (only the owner touches an admin invite);
// every query is scoped to the org; a revoke is audited and the link stops working.
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import { issueInvite } from './factories.js'
import { bearer, seedOrg } from './helpers.js'

let a
let b
const get = (ctx, role) => request(app).get('/api/v1/org/invites').set(bearer(ctx.tokens[role]))
const revoke = (ctx, role, id) => request(app).delete(`/api/v1/org/invites/${id}`).set(bearer(ctx.tokens[role]))
const idOf = async (orgId, email) =>
  String((await Organization.findById(orgId).select('+inviteTokens')).inviteTokens.find((i) => i.email === email)._id)
const accept = (token) =>
  request(app).post('/api/v1/auth/accept-invite').send({ token, name: 'Ivy', password: 'password123' })

beforeAll(async () => {
  a = await seedOrg('Invites A')
  b = await seedOrg('Invites B')
})

describe('GET /org/invites', () => {
  it('lists the pending invites with an id, address, role and expiry, and never a token or hash', async () => {
    await issueInvite(a.org._id, { email: 'list.one@invite.test', role: 'member' })
    await issueInvite(a.org._id, { email: 'list.two@invite.test', role: 'manager' })
    await issueInvite(a.org._id, {
      email: 'list.old@invite.test',
      role: 'member',
      expiresAt: new Date(Date.now() - 1000),
    })
    const res = await get(a, 'owner')
    expect(res.status).toBe(200)
    const emails = res.body.data.map((i) => i.email)
    expect(emails).toEqual(expect.arrayContaining(['list.one@invite.test', 'list.two@invite.test']))
    expect(emails).not.toContain('list.old@invite.test') // expired: nothing to revoke
    for (const invite of res.body.data) {
      expect(Object.keys(invite).sort()).toEqual(['createdAt', 'email', 'expiresAt', 'id', 'invitedBy', 'role'])
    }
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|"token"/)
  })

  it('works for an admin; a manager and a member get 403', async () => {
    expect((await get(a, 'admin')).status).toBe(200)
    expect((await get(a, 'manager')).status).toBe(403)
    expect((await get(a, 'member')).status).toBe(403)
  })

  it('shows only this organisation’s invites', async () => {
    await issueInvite(b.org._id, { email: 'other.org@invite.test', role: 'member' })
    const res = await get(a, 'owner')
    expect(res.body.data.map((i) => i.email)).not.toContain('other.org@invite.test')
  })

  it('needs a sign-in', async () => {
    expect((await request(app).get('/api/v1/org/invites')).status).toBe(401)
  })
})

describe('DELETE /org/invites/:id', () => {
  it('revokes the invite: it leaves the list, its link no longer works, and the audit log says who and which address', async () => {
    const token = await issueInvite(a.org._id, { email: 'revoke.me@invite.test', role: 'member' })
    const id = await idOf(a.org._id, 'revoke.me@invite.test')
    const res = await revoke(a, 'admin', id)
    expect(res.status).toBe(200)
    expect(res.body.data).toBeNull()

    expect((await get(a, 'owner')).body.data.map((i) => i.email)).not.toContain('revoke.me@invite.test')
    const used = await accept(token)
    expect(used.status).toBe(400)
    expect(used.body.error.code).toBe('INVALID_INVITE')
    const entry = await ActivityLog.findOne({ orgId: a.org._id, action: 'invite_revoked' }).sort({ _id: -1 })
    expect(String(entry.userId)).toBe(String(a.users.admin._id))
    expect(entry.message).toContain('revoke.me@invite.test')
    expect(entry.message).not.toContain(token)
  })

  it('a second revoke, and an unknown id, are 404', async () => {
    await issueInvite(a.org._id, { email: 'twice@invite.test', role: 'member' })
    const id = await idOf(a.org._id, 'twice@invite.test')
    expect((await revoke(a, 'owner', id)).status).toBe(200)
    expect((await revoke(a, 'owner', id)).status).toBe(404)
    expect((await revoke(a, 'owner', '64b7f0c2a1b2c3d4e5f60718')).status).toBe(404)
  })

  it('another organisation’s invite is a 404, and stays', async () => {
    await issueInvite(b.org._id, { email: 'theirs@invite.test', role: 'member' })
    const id = await idOf(b.org._id, 'theirs@invite.test')
    expect((await revoke(a, 'owner', id)).status).toBe(404)
    expect((await get(b, 'owner')).body.data.map((i) => i.email)).toContain('theirs@invite.test')
  })

  it('only the owner revokes an admin invite (an admin gets 403 and the invite stays); an admin revokes a manager invite', async () => {
    await issueInvite(a.org._id, { email: 'admin.invite@invite.test', role: 'admin' })
    await issueInvite(a.org._id, { email: 'manager.invite@invite.test', role: 'manager' })
    const adminInvite = await idOf(a.org._id, 'admin.invite@invite.test')
    const managerInvite = await idOf(a.org._id, 'manager.invite@invite.test')
    const denied = await revoke(a, 'admin', adminInvite)
    expect(denied.status).toBe(403)
    expect(denied.body.error.code).toBe('FORBIDDEN')
    expect((await get(a, 'owner')).body.data.map((i) => i.email)).toContain('admin.invite@invite.test')
    expect((await revoke(a, 'admin', managerInvite)).status).toBe(200)
    expect((await revoke(a, 'owner', adminInvite)).status).toBe(200)
  })

  it('a manager and a member cannot revoke', async () => {
    await issueInvite(a.org._id, { email: 'nope@invite.test', role: 'member' })
    const id = await idOf(a.org._id, 'nope@invite.test')
    expect((await revoke(a, 'manager', id)).status).toBe(403)
    expect((await revoke(a, 'member', id)).status).toBe(403)
    expect((await get(a, 'owner')).body.data.map((i) => i.email)).toContain('nope@invite.test')
  })

  it('a malformed id is a 400', async () => {
    expect((await revoke(a, 'owner', 'not-an-id')).status).toBe(400)
  })
})
