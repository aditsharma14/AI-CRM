// Every admin action writes exactly one audit entry, with the actor, in the write's transaction (audit R2-03):
// webhooks, invites, roles, removals, teams, the pipeline, the org profile and email templates. A webhook's secret and
// full URL never reach the trail, and deleting an endpoint records how many deliveries it had.
import mongoose from 'mongoose'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { ActivityLog } from '../src/models/Logs.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const GOOD = 'https://93.184.216.34/hooks/nimbus?secret=abc'
let ctx

vi.spyOn(console, 'log').mockImplementation(() => {}) // the dev-only invite link

beforeEach(async () => {
  ctx = await seedOrg('Admin audit')
})
const owner = () => bearer(ctx.tokens.owner)
const entries = (extra = {}) =>
  ActivityLog.find({ orgId: ctx.org._id, ...extra })
    .sort({ createdAt: 1 })
    .lean()

/** Runs one call and returns the entries it added. */
async function added(call) {
  const before = await ActivityLog.countDocuments({ orgId: ctx.org._id })
  const res = await call()
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
  const all = await entries()
  expect(all.length - before, `${all.slice(before).map((e) => e.action)}`).toBe(1)
  return { res, entry: all[before] }
}

describe('webhooks', () => {
  it('create, update, rotate, delete and purge each add one entry naming the actor and the host only', async () => {
    const created = await added(() =>
      request(app)
        .post(`${api}/integrations/webhooks`)
        .set(owner())
        .send({ url: GOOD, events: ['*'] }),
    )
    const id = created.res.body.data._id
    expect(created.entry).toMatchObject({
      action: 'webhook_create',
      entityType: 'webhook',
      userId: ctx.users.owner._id,
    })
    expect(String(created.entry.entityId)).toBe(id)

    const updated = await added(() =>
      request(app).patch(`${api}/integrations/webhooks/${id}`).set(owner()).send({ active: false }),
    )
    expect(updated.entry).toMatchObject({ action: 'webhook_update', entityType: 'webhook' })

    const rotated = await added(() =>
      request(app).post(`${api}/integrations/webhooks/${id}/rotate-secret`).set(owner()).send({}),
    )
    expect(rotated.entry).toMatchObject({ action: 'webhook_rotate_secret', entityType: 'webhook' })

    const purged = await added(() =>
      request(app).post(`${api}/integrations/webhooks/${id}/deliveries/purge-dead`).set(owner()),
    )
    expect(purged.entry).toMatchObject({ action: 'webhook_purge_dead', entityType: 'webhook' })

    for (const n of [0, 1, 2]) {
      await WebhookDelivery.create({
        orgId: ctx.org._id,
        endpointId: id,
        eventId: new mongoose.Types.ObjectId(),
        eventType: 'lead.created',
        aggregateId: new mongoose.Types.ObjectId(),
        version: n + 1,
        body: '{}',
      })
    }
    const removed = await added(() => request(app).delete(`${api}/integrations/webhooks/${id}`).set(owner()))
    expect(removed.entry).toMatchObject({ action: 'webhook_delete', entityType: 'webhook' })
    expect(removed.entry.message).toContain('3 deliveries')

    const text = JSON.stringify(await entries())
    expect(text).toContain('93.184.216.34')
    expect(text).not.toContain('secret=abc')
    expect(text).not.toContain('whsec_')
    expect(text).not.toContain('/hooks/nimbus')
  })

  it('a redeliver adds one entry', async () => {
    const created = await request(app)
      .post(`${api}/integrations/webhooks`)
      .set(owner())
      .send({ url: GOOD, events: ['*'] })
    const id = created.body.data._id
    const delivery = await WebhookDelivery.create({
      orgId: ctx.org._id,
      endpointId: id,
      eventId: new mongoose.Types.ObjectId(),
      eventType: 'lead.created',
      aggregateId: new mongoose.Types.ObjectId(),
      version: 1,
      body: '{}',
      state: 'dead',
    })
    const { entry } = await added(() =>
      request(app).post(`${api}/integrations/webhooks/${id}/deliveries/${delivery._id}/redeliver`).set(owner()),
    )
    expect(entry).toMatchObject({ action: 'webhook_redeliver', entityType: 'webhook' })
  })

  it('a refused request (unsafe URL) adds nothing', async () => {
    const before = await ActivityLog.countDocuments({ orgId: ctx.org._id })
    const res = await request(app)
      .post(`${api}/integrations/webhooks`)
      .set(owner())
      .send({ url: 'http://127.0.0.1/x', events: ['*'] })
    expect(res.status).toBe(400)
    expect(await ActivityLog.countDocuments({ orgId: ctx.org._id })).toBe(before)
  })
})

describe('members', () => {
  it('invite, role change and removal each add one entry; the role change records the old and new role', async () => {
    const invited = await added(() =>
      request(app)
        .post(`${api}/org/members/invite`)
        .set(owner())
        .send({ email: 'new.person@audit.test', role: 'member' }),
    )
    expect(invited.entry).toMatchObject({ action: 'member_invite', entityType: 'invite', userId: ctx.users.owner._id })
    expect(invited.entry.message).toContain('new.person@audit.test')
    expect(invited.entry.message).not.toMatch(/\/invite\/[0-9a-f]{20}/)

    const target = ctx.users.member
    const changed = await added(() =>
      request(app).patch(`${api}/org/members/${target._id}/role`).set(owner()).send({ role: 'manager' }),
    )
    expect(changed.entry).toMatchObject({
      action: 'member_role_change',
      entityType: 'member',
      userId: ctx.users.owner._id,
    })
    expect(String(changed.entry.entityId)).toBe(String(target._id))
    expect(changed.entry.message).toContain('member')
    expect(changed.entry.message).toContain('manager')

    const gone = await added(() => request(app).delete(`${api}/org/members/${target._id}`).set(owner()))
    expect(gone.entry).toMatchObject({ action: 'member_remove', entityType: 'member', userId: ctx.users.owner._id })
    expect(String(gone.entry.entityId)).toBe(String(target._id))
  })
})

describe('the org', () => {
  it('teams, the pipeline, the profile and email templates each add one entry', async () => {
    const team = await added(() => request(app).post(`${api}/org/teams`).set(owner()).send({ name: 'Alpha' }))
    expect(team.entry).toMatchObject({ action: 'team_create', entityType: 'team' })
    const teamId = team.res.body.data._id
    expect(
      (await added(() => request(app).patch(`${api}/org/teams/${teamId}`).set(owner()).send({ name: 'Beta' }))).entry,
    ).toMatchObject({ action: 'team_update', entityType: 'team' })
    expect((await added(() => request(app).delete(`${api}/org/teams/${teamId}`).set(owner()))).entry).toMatchObject({
      action: 'team_delete',
      entityType: 'team',
    })

    const stages = (await request(app).get(`${api}/org/pipeline-stages`).set(owner())).body.data
    const pipeline = await added(() =>
      request(app)
        .patch(`${api}/org/pipeline-stages`)
        .set(owner())
        .send(stages.map((s) => ({ ...s, label: `${s.label}!` }))),
    )
    expect(pipeline.entry).toMatchObject({
      action: 'pipeline_update',
      entityType: 'pipeline',
      userId: ctx.users.owner._id,
    })

    expect(
      (await added(() => request(app).patch(`${api}/org`).set(owner()).send({ name: 'Renamed Co' }))).entry,
    ).toMatchObject({ action: 'org_update', entityType: 'org' })

    const tpl = await added(() =>
      request(app).post(`${api}/org/email-templates`).set(owner()).send({ name: 'T', subject: 'S', body: 'B' }),
    )
    expect(tpl.entry).toMatchObject({ action: 'email_template_create', entityType: 'email_template' })
    const tplId = tpl.res.body.data._id
    expect(
      (await added(() => request(app).patch(`${api}/org/email-templates/${tplId}`).set(owner()).send({ name: 'T2' })))
        .entry,
    ).toMatchObject({ action: 'email_template_update' })
    expect(
      (await added(() => request(app).delete(`${api}/org/email-templates/${tplId}`).set(owner()))).entry,
    ).toMatchObject({ action: 'email_template_delete' })
  })

  it('a refused change (unknown team) adds nothing', async () => {
    const before = await ActivityLog.countDocuments({ orgId: ctx.org._id })
    const res = await request(app).delete(`${api}/org/teams/${new mongoose.Types.ObjectId()}`).set(owner())
    expect(res.status).toBe(404)
    expect(await ActivityLog.countDocuments({ orgId: ctx.org._id })).toBe(before)
  })
})

describe('the trail is readable', () => {
  it('GET /notifications/activity-log lists admin entries with the actor', async () => {
    await request(app).post(`${api}/org/teams`).set(owner()).send({ name: 'Gamma' })
    const res = await request(app).get(`${api}/notifications/activity-log?limit=100`).set(owner())
    const entry = res.body.data.find((e) => e.action === 'team_create')
    expect(entry.userId.name).toBe(ctx.users.owner.name)
  })
})
