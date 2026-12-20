// Free text is capped at the API (audit R1-18): a 90,000-character name, title or subject is a 400, never stored.
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { Lead } from '../src/models/CRM.js'
import Organization from '../src/models/Organization.js'
import { bearer, seedOrg } from './helpers.js'

const BIG = 'x'.repeat(90_000)
let ctx
beforeAll(async () => {
  ctx = await seedOrg('Caps')
})

const send = (method, path, body, token = ctx.tokens.owner) =>
  request(app)[method](`/api/v1${path}`).set(bearer(token)).send(body)

describe('a 90,000-character value is refused', () => {
  it.each([
    ['post', '/leads', { name: BIG }, 'name'],
    ['post', '/leads', { name: 'Acme', source: BIG }, 'source'],
    ['post', '/contacts', { name: BIG }, 'name'],
    ['post', '/companies', { name: BIG }, 'name'],
    ['post', '/deals', { title: BIG, value: 1, stageKey: 'new' }, 'title'],
    ['post', '/activities', { type: 'task', title: BIG }, 'title'],
    ['post', '/activities', { type: 'task', title: 'Call', description: BIG }, 'description'],
    ['patch', '/org', { name: BIG }, 'name'],
    ['post', '/org/teams', { name: BIG }, 'name'],
    ['post', '/org/email-templates', { name: 'N', subject: BIG, body: 'B' }, 'subject'],
    ['patch', '/org/me', { name: BIG }, 'name'],
    ['patch', '/org/me', { avatarUrl: BIG }, 'avatarUrl'],
  ])('%s %s -> 400 naming %s', async (method, path, body, field) => {
    const res = await send(method, path, body)
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('VALIDATION_ERROR')
    expect(res.body.error.message).toContain(`${field}: `)
    expect(res.body.error.message.length).toBeLessThan(300) // the message does not echo the value
  })

  it('registering with a 90,000-character organisation name is a 400 and creates nothing', async () => {
    const before = await Organization.countDocuments()
    const res = await request(app)
      .post('/api/v1/auth/register-org')
      .send({ orgName: BIG, name: 'Sam', email: `caps.${Date.now()}@caps.test`, password: 'correct-horse-1' })
    expect(res.status).toBe(400)
    expect(await Organization.countDocuments()).toBe(before)
  })

  it('a lead name of exactly 200 characters is still fine, and 201 is not', async () => {
    expect((await send('post', '/leads', { name: 'n'.repeat(200) })).status).toBe(201)
    expect((await send('post', '/leads', { name: 'n'.repeat(201) })).status).toBe(400)
    expect(await Lead.countDocuments({ orgId: ctx.org._id, name: 'n'.repeat(201) })).toBe(0)
  })
})
