// The admin audit entries (invites, members, webhooks, pipeline, teams, org, email templates) name people and roles, so only
// a role that may manage members reads them; every role still reads the CRM entries (audit R3-06).
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
let ctx

beforeAll(async () => {
  ctx = await seedOrg('Log visibility')
  const owner = bearer(ctx.tokens.owner)
  await request(app).post(`${api}/leads`).set(owner).send({ name: 'Visible lead' })
  const invite = await request(app)
    .post(`${api}/org/members/invite`)
    .set(owner)
    .send({ email: 'secret.invitee@visibility.test', role: 'member' })
  expect(invite.status).toBe(201)
  await request(app)
    .post(`${api}/integrations/webhooks`)
    .set(owner)
    .send({ url: 'https://93.184.216.34/hooks/x', events: ['lead.created'] })
  const listed = await request(app).get(`${api}/org/invites`).set(owner)
  await request(app).delete(`${api}/org/invites/${listed.body.data[0].id}`).set(owner)
})

const log = (role) => request(app).get(`${api}/notifications/activity-log?limit=100`).set(bearer(ctx.tokens[role]))
const ADMIN_ACTIONS = ['member_invite', 'webhook_create', 'invite_revoked']

describe('GET /notifications/activity-log', () => {
  for (const role of ['owner', 'admin']) {
    it(`${role} sees the admin entries and the CRM entries`, async () => {
      const res = await log(role)
      expect(res.status).toBe(200)
      const actions = res.body.data.map((e) => e.action)
      for (const a of ADMIN_ACTIONS) expect(actions, a).toContain(a)
      expect(res.body.data.some((e) => /Visible lead/.test(e.message))).toBe(true)
    })
  }

  for (const role of ['manager', 'member']) {
    it(`${role} sees the CRM entries and none of the admin ones`, async () => {
      const res = await log(role)
      expect(res.status).toBe(200)
      const actions = res.body.data.map((e) => e.action)
      for (const a of ADMIN_ACTIONS) expect(actions, a).not.toContain(a)
      expect(JSON.stringify(res.body)).not.toContain('secret.invitee')
      expect(res.body.data.some((e) => /Visible lead/.test(e.message))).toBe(true)
    })
  }
})
