// Webhook endpoints end to end: the role matrix (integrations:manage), secret shown once and sealed at rest, SSRF
// refusal at save, rotation overlap, cross-org isolation.
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import WebhookEndpoint from '../src/models/WebhookEndpoint.js'
import { open } from '../src/utils/webhookCrypto.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1/integrations/webhooks'
const GOOD = 'https://93.184.216.34/hooks/nimbus'

let ctx
let other
beforeEach(async () => {
  ctx = await seedOrg('Hooks')
  other = await seedOrg('Hooks Other')
})
const as = (role, c = ctx) => bearer(c.tokens[role])
const create = (role = 'owner', body = { url: GOOD, events: ['lead.created'] }, c = ctx) =>
  request(app).post(api).set(as(role, c)).send(body)

describe('role matrix (integrations:manage)', () => {
  it.each([
    ['owner', 201],
    ['admin', 201],
    ['manager', 403],
    ['member', 403],
  ])('%s creating an endpoint gets %i', async (role, status) => {
    expect((await create(role)).status).toBe(status)
  })

  it.each(['manager', 'member'])('%s is refused every route, reads included', async (role) => {
    const { _id } = await WebhookEndpoint.create({ orgId: ctx.org._id, url: GOOD, events: ['*'], secrets: [] })
    const id = String(_id)
    const calls = [
      request(app).get(api),
      request(app).get(`${api}/events`),
      request(app).patch(`${api}/${id}`).send({ active: false }),
      request(app).delete(`${api}/${id}`),
      request(app).post(`${api}/${id}/rotate-secret`).send({}),
      request(app).get(`${api}/${id}/deliveries`),
      request(app).post(`${api}/${id}/deliveries/${id}/redeliver`),
      request(app).post(`${api}/${id}/deliveries/purge-dead`),
    ]
    for (const call of calls) expect((await call.set(as(role))).status).toBe(403)
  })

  it('a guest is 401', async () => {
    expect((await request(app).get(api)).status).toBe(401)
    expect((await request(app).post(api).send({ url: GOOD })).status).toBe(401)
  })
})

describe('the secret', () => {
  it('is returned once, on create, and never again', async () => {
    const res = await create()
    expect(res.status).toBe(201)
    const { secret, ...endpoint } = res.body.data
    expect(secret).toMatch(/^whsec_/)
    expect(endpoint.secretHint).toBe(secret.slice(-4))
    for (const read of [
      await request(app).get(api).set(as('owner')),
      await request(app).get(`${api}?x=1`).set(as('admin')),
    ]) {
      const text = JSON.stringify(read.body)
      expect(text).not.toContain(secret)
      expect(text).not.toMatch(/sealed|secrets|"secret"/)
    }
  })

  it('is sealed at rest under the key id, and opens to what was shown', async () => {
    const { body } = await create()
    const row = await WebhookEndpoint.findById(body.data._id).lean()
    expect(JSON.stringify(row)).not.toContain(body.data.secret)
    expect(row.secrets).toHaveLength(1)
    expect(row.secrets[0].keyId).toBe(env.webhookKey.id)
    expect(open(row.secrets[0], [env.webhookKey])).toBe(body.data.secret)
  })

  it('rotation shows a new secret once and keeps the old one for the overlap', async () => {
    const first = (await create()).body.data
    const res = await request(app).post(`${api}/${first._id}/rotate-secret`).set(as('admin')).send({ overlapHours: 2 })
    expect(res.status).toBe(200)
    expect(res.body.data.secret).toMatch(/^whsec_/)
    expect(res.body.data.secret).not.toBe(first.secret)
    expect(new Date(res.body.data.previousSecretExpiresAt).getTime()).toBeGreaterThan(Date.now() + 60 * 60 * 1000)
    const row = await WebhookEndpoint.findById(first._id).lean()
    expect(row.secrets.map((s) => open(s, [env.webhookKey]))).toEqual([res.body.data.secret, first.secret])
  })

  it('an overlap of 0 drops the old secret at once; a second rotation drops expired ones', async () => {
    const first = (await create()).body.data
    await request(app).post(`${api}/${first._id}/rotate-secret`).set(as('owner')).send({ overlapHours: 0 })
    expect((await WebhookEndpoint.findById(first._id).lean()).secrets).toHaveLength(1)
    await request(app).post(`${api}/${first._id}/rotate-secret`).set(as('owner')).send({ overlapHours: 1 })
    await WebhookEndpoint.updateOne(
      { _id: first._id },
      { $set: { 'secrets.1.expiresAt': new Date(Date.now() - 1000) } },
    )
    await request(app).post(`${api}/${first._id}/rotate-secret`).set(as('owner')).send({ overlapHours: 1 })
    expect((await WebhookEndpoint.findById(first._id).lean()).secrets).toHaveLength(2)
  })
})

describe('the URL (SSRF guard at save)', () => {
  it.each([
    'https://127.0.0.1/hook',
    'https://[::1]/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://metadata.google.internal/',
    'https://2130706433/',
    'https://10.0.0.5/',
    'ftp://93.184.216.34/',
    'https://user:pw@93.184.216.34/',
  ])('refuses %s with 400 UNSAFE_URL', async (url) => {
    const res = await create('owner', { url, events: ['*'] })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('UNSAFE_URL')
    expect(await WebhookEndpoint.countDocuments({ orgId: ctx.org._id })).toBe(0)
  })

  it('refuses an unsafe URL on update, and leaves the endpoint alone', async () => {
    const { _id } = (await create()).body.data
    const res = await request(app).patch(`${api}/${_id}`).set(as('owner')).send({ url: 'https://127.0.0.1/' })
    expect(res.status).toBe(400)
    expect((await WebhookEndpoint.findById(_id)).url).toBe(GOOD)
  })

  it('validates the body: events must be known types or *, at least one', async () => {
    expect((await create('owner', { url: GOOD, events: ['lead.exploded'] })).status).toBe(400)
    expect((await create('owner', { url: GOOD, events: [] })).status).toBe(400)
    expect((await create('owner', { url: GOOD, events: ['*'], extra: 1 })).status).toBe(400)
    expect((await create('owner', { events: ['*'] })).status).toBe(400)
  })
})

describe('managing endpoints', () => {
  it('lists, updates and deletes (and deletes its deliveries with it)', async () => {
    const { _id } = (await create()).body.data
    expect((await request(app).get(api).set(as('owner'))).body.data.map((e) => e._id)).toEqual([_id])
    const up = await request(app)
      .patch(`${api}/${_id}`)
      .set(as('admin'))
      .send({ description: 'CRM sync', events: ['lead.created', 'deal.stage_changed'] })
    expect(up.body.data).toMatchObject({ description: 'CRM sync', events: ['lead.created', 'deal.stage_changed'] })
    await WebhookDelivery.create({
      orgId: ctx.org._id,
      endpointId: _id,
      eventId: ctx.org._id,
      eventType: 'lead.created',
      aggregateId: ctx.org._id,
      version: 1,
      body: '{}',
    })
    expect((await request(app).delete(`${api}/${_id}`).set(as('owner'))).status).toBe(200)
    expect(await WebhookEndpoint.countDocuments({ _id })).toBe(0)
    expect(await WebhookDelivery.countDocuments({ endpointId: _id })).toBe(0)
  })

  it('re-enabling clears the failure count and the disabled reason', async () => {
    const { _id } = (await create()).body.data
    await WebhookEndpoint.updateOne(
      { _id },
      { active: false, consecutiveFailures: 10, disabledAt: new Date(), disabledReason: '10 failures in a row' },
    )
    const res = await request(app).patch(`${api}/${_id}`).set(as('owner')).send({ active: true })
    expect(res.body.data).toMatchObject({
      active: true,
      consecutiveFailures: 0,
      disabledAt: null,
      disabledReason: null,
    })
  })

  it('an org has at most 20 endpoints', async () => {
    await WebhookEndpoint.insertMany(
      Array.from({ length: 20 }, () => ({ orgId: ctx.org._id, url: GOOD, events: ['*'], secrets: [] })),
    )
    const res = await create()
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('LIMIT_REACHED')
  })

  it('lists the event types an endpoint can subscribe to', async () => {
    const res = await request(app).get(`${api}/events`).set(as('owner'))
    expect(res.body.data).toEqual(
      expect.arrayContaining(['lead.created', 'lead.converted', 'deal.stage_changed', 'pipeline.updated', '*']),
    )
  })
})

describe('changing the URL', () => {
  it('a new public URL is saved; the secret and the subscription stay', async () => {
    const made = (await create()).body.data
    const res = await request(app)
      .patch(`${api}/${made._id}`)
      .set(as('owner'))
      .send({ url: 'https://93.184.216.35/other' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ url: 'https://93.184.216.35/other', events: ['lead.created'] })
    expect(res.body.data.secretHint).toBe(made.secretHint)
  })
})

describe('another org', () => {
  it('cannot see or touch an endpoint: 404 on every :id route, and it is not listed', async () => {
    const { _id } = (await create()).body.data
    const calls = [
      request(app).patch(`${api}/${_id}`).send({ active: false }),
      request(app).delete(`${api}/${_id}`),
      request(app).post(`${api}/${_id}/rotate-secret`).send({}),
      request(app).get(`${api}/${_id}/deliveries`),
      request(app).post(`${api}/${_id}/deliveries/${_id}/redeliver`),
      request(app).post(`${api}/${_id}/deliveries/purge-dead`),
    ]
    for (const call of calls) expect((await call.set(as('owner', other))).status).toBe(404)
    expect((await request(app).get(api).set(as('owner', other))).body.data).toEqual([])
    expect(await WebhookEndpoint.countDocuments({ _id })).toBe(1)
  })
})
