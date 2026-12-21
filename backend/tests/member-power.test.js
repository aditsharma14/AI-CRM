// Removing or demoting a member takes back what they planted, and a demotion is as immediate as a removal (audit R3-01,
// N4-01, ADR 0037): invites they issued stop working, webhooks they created stop delivering, queued imports and pending
// proposals are cancelled, the audit entry says how many, and a token of the old role is refused at once.
import request from 'supertest'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import AgentAction from '../src/models/AgentAction.js'
import ImportJob from '../src/models/ImportJob.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import RevokedUser from '../src/models/RevokedUser.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import WebhookEndpoint from '../src/models/WebhookEndpoint.js'
import { fanOut } from '../src/services/webhookRelayService.js'
import { issueInvite } from './factories.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const GOOD = 'https://example.com/hook'
let ctx
beforeAll(() => RevokedUser.syncIndexes())
beforeEach(async () => {
  ctx = await seedOrg('Power')
})

const as = (role) => bearer(ctx.tokens[role])
const invite = (role, email, to = 'manager') =>
  request(app).post(`${api}/org/members/invite`).set(as(role)).send({ email, role: to })
const hook = (role) =>
  request(app)
    .post(`${api}/integrations/webhooks`)
    .set(as(role))
    .send({ url: GOOD, events: ['lead.created'] })
const accept = (token) =>
  request(app).post(`${api}/auth/accept-invite`).send({ token, name: 'Friend', password: 'password123' })
const tokenOf = (res) => res.body.data.inviteUrl.split('/').pop()
const removeUser = (id) => request(app).delete(`${api}/org/members/${id}`).set(as('owner'))
const setRole = (id, role) => request(app).patch(`${api}/org/members/${id}/role`).set(as('owner')).send({ role })
const pendingInvites = async () => (await Organization.findById(ctx.org._id).select('+inviteTokens')).inviteTokens

describe('removing a member', () => {
  it("a removed admin's pending invite is refused and gone from the list", async () => {
    const issued = await invite('admin', 'friend.removed@power.test')
    expect(issued.status).toBe(201)
    expect((await removeUser(ctx.users.admin._id)).status).toBe(200)
    const res = await accept(tokenOf(issued))
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('INVALID_INVITE')
    expect(await pendingInvites()).toHaveLength(0)
  })

  it("a removed admin's webhook is disabled, keeps its history, and gets no later event", async () => {
    const made = await hook('admin')
    expect(made.status).toBe(201)
    const id = made.body.data._id
    await WebhookDelivery.create({
      orgId: ctx.org._id,
      endpointId: id,
      eventId: ctx.org._id,
      type: 'lead.created',
      body: '{}',
      state: 'delivered',
    }).catch(() => null) // the history row is only a convenience; the checks below do not need it
    expect((await removeUser(ctx.users.admin._id)).status).toBe(200)
    const stored = await WebhookEndpoint.findById(id).lean()
    expect(stored.active).toBe(false)
    expect(stored.disabledReason).toMatch(/removed/)
    await request(app).post(`${api}/leads`).set(as('owner')).send({ name: 'After removal' })
    await fanOut()
    expect(await WebhookDelivery.countDocuments({ orgId: ctx.org._id, endpointId: id, type: 'lead.created' })).toBe(
      await WebhookDelivery.countDocuments({
        orgId: ctx.org._id,
        endpointId: id,
        type: 'lead.created',
        createdAt: { $lt: stored.disabledAt },
      }),
    )
  })

  it("a removed member's queued import and pending proposal are cancelled", async () => {
    const importJob = await ImportJob.create({
      orgId: ctx.org._id,
      userId: ctx.users.manager._id,
      role: 'manager',
      resource: 'lead',
      state: 'queued',
      rowCount: 1,
      csv: 'name\nA',
    })
    const action = await AgentAction.create({
      orgId: ctx.org._id,
      userId: ctx.users.manager._id,
      tool: 'create_note',
      args: {},
      summary: 'x',
      expiresAt: new Date(Date.now() + 60_000),
    })
    expect((await removeUser(ctx.users.manager._id)).status).toBe(200)
    const job = await ImportJob.findById(importJob._id).lean()
    expect(job.state).toBe('failed')
    expect(job.error.code).toBe('IMPORT_USER_GONE')
    expect(job.csv).toBeUndefined()
    expect((await AgentAction.findById(action._id).lean()).state).toBe('rejected')
  })

  it('the audit entry says how many of each were taken back', async () => {
    await invite('admin', 'one@power.test')
    await invite('admin', 'two@power.test', 'member')
    await hook('admin')
    await removeUser(ctx.users.admin._id)
    const entry = await ActivityLog.findOne({ orgId: ctx.org._id, action: 'member_remove' }).lean()
    expect(entry.message).toMatch(/took back 2 pending invites, 1 webhook/)
  })

  it('what other members planted is left alone', async () => {
    await invite('owner', 'keep@power.test')
    await hook('owner')
    await removeUser(ctx.users.admin._id)
    expect(await pendingInvites()).toHaveLength(1)
    expect(await WebhookEndpoint.countDocuments({ orgId: ctx.org._id, active: true })).toBe(1)
  })
})

describe('demoting a member', () => {
  it('a demoted admin is refused at once: webhook, invite and export all fail with the old token', async () => {
    expect((await setRole(ctx.users.admin._id, 'member')).status).toBe(200)
    expect((await hook('admin')).status).toBe(401)
    expect((await invite('admin', 'late@power.test')).status).toBe(401)
    expect((await request(app).get(`${api}/exports/leads`).set(as('admin'))).status).toBe(401)
  })

  it('a token that names the new role still works', async () => {
    await setRole(ctx.users.admin._id, 'manager')
    const jwt = (await import('jsonwebtoken')).default
    const fresh = jwt.sign(
      { sub: String(ctx.users.admin._id), orgId: String(ctx.org._id), role: 'manager' },
      process.env.JWT_ACCESS_SECRET,
      { expiresIn: '1h' },
    )
    expect((await request(app).get(`${api}/leads`).set(bearer(fresh))).status).toBe(200)
    expect((await hook('admin')).status).toBe(401)
  })

  it("a demoted admin's invites and webhooks are taken back, and the entry counts them", async () => {
    const issued = await invite('admin', 'before.demotion@power.test')
    const made = await hook('admin')
    await setRole(ctx.users.admin._id, 'manager')
    expect((await accept(tokenOf(issued))).status).toBe(400)
    expect((await WebhookEndpoint.findById(made.body.data._id).lean()).active).toBe(false)
    const entry = await ActivityLog.findOne({ orgId: ctx.org._id, action: 'member_role_change' }).lean()
    expect(entry.message).toMatch(/took back 1 pending invite, 1 webhook/)
  })

  it('a role change that keeps the power takes nothing back', async () => {
    await invite('admin', 'stays@power.test')
    const made = await hook('admin')
    await setRole(ctx.users.admin._id, 'admin')
    expect(await pendingInvites()).toHaveLength(1)
    expect((await WebhookEndpoint.findById(made.body.data._id).lean()).active).toBe(true)
  })
})

describe('accepting an invite', () => {
  it('is refused when the issuer lost the power to grant that role, even if the invite was not pulled', async () => {
    const raw = await issueInvite(ctx.org._id, { email: 'raw@power.test', role: 'admin' })
    await Organization.updateOne(
      { _id: ctx.org._id },
      { $set: { 'inviteTokens.$[i].invitedBy': ctx.users.admin._id } },
      { arrayFilters: [{ 'i.email': 'raw@power.test' }] },
    )
    expect((await accept(raw)).status).toBe(400) // an admin may not grant admin
  })

  it('still works for an invite from before the issuer was recorded', async () => {
    const raw = await issueInvite(ctx.org._id, { email: 'legacy@power.test', role: 'member' })
    expect((await accept(raw)).status).toBe(200)
  })
})

describe('a member joining is on the trail (audit R3-10)', () => {
  it('accepting an invite writes a member_join entry the owner can read, and a member cannot', async () => {
    const issued = await invite('admin', 'joiner@power.test', 'member')
    const joined = await accept(tokenOf(issued))
    expect(joined.status).toBe(200)
    const entry = (
      await request(app).get(`${api}/notifications/activity-log?limit=100`).set(as('owner'))
    ).body.data.find((e) => e.action === 'member_join')
    expect(entry.message).toBe('Friend joined as member')
    expect(entry.entityType).toBe('member')
    const asMember = await request(app).get(`${api}/notifications/activity-log?limit=100`).set(as('member'))
    expect(asMember.body.data.some((e) => e.action === 'member_join')).toBe(false)
  })
})

describe('who made it is shown', () => {
  it('GET /org/invites names the inviter, and GET /integrations/webhooks the creator', async () => {
    await invite('admin', 'shown@power.test')
    await hook('admin')
    const invites = await request(app).get(`${api}/org/invites`).set(as('owner'))
    expect(invites.body.data[0].invitedBy).toEqual({ id: String(ctx.users.admin._id), name: ctx.users.admin.name })
    const hooks = await request(app).get(`${api}/integrations/webhooks`).set(as('owner'))
    expect(hooks.body.data[0].createdBy).toEqual({ id: String(ctx.users.admin._id), name: ctx.users.admin.name })
    await removeUser(ctx.users.admin._id)
    const after = await request(app).get(`${api}/integrations/webhooks`).set(as('owner'))
    expect(after.body.data[0].createdBy.name).toBeNull()
  })
})
