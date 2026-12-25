// A request already past `auth` and the route's permission check when its sender is removed or demoted must not change
// anything afterwards. `create` and `update` already re-check the sender inside their transaction; so must `remove`,
// `rotateSecret` (which hands the new signing secret to the caller), `redeliver` and `purgeDead`.
// The in-flight request is the service called with the actor as it was at `auth`: an admin, while the database says otherwise.
import mongoose from 'mongoose'
import request from 'supertest'
import { beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import User from '../src/models/User.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import WebhookEndpoint from '../src/models/WebhookEndpoint.js'
import * as webhooks from '../src/services/webhookService.js'
import { bearer, seedOrg } from './helpers.js'

let ctx
let endpointId
let actor // the admin as `auth` saw them
beforeEach(async () => {
  ctx = await seedOrg('Standing')
  const made = await request(app)
    .post('/api/v1/integrations/webhooks')
    .set(bearer(ctx.tokens.admin))
    .send({ url: 'https://example.com/hook', events: ['lead.created'] })
  expect(made.status).toBe(201)
  endpointId = made.body.data._id
  const row = (state) => ({
    orgId: ctx.org._id,
    endpointId,
    eventId: new mongoose.Types.ObjectId(),
    eventType: 'lead.created',
    aggregateId: new mongoose.Types.ObjectId(),
    version: 1,
    body: '{}',
    state,
  })
  await WebhookDelivery.create([row('dead'), row('dead'), row('done')])
  actor = { id: String(ctx.users.admin._id), orgId: String(ctx.org._id), role: 'admin' }
})

const GONE = {
  removed: () => User.deleteOne({ _id: ctx.users.admin._id }),
  demoted: () => User.updateOne({ _id: ctx.users.admin._id }, { $set: { role: 'manager' } }),
}
const CALLS = {
  remove: () => webhooks.remove(actor, endpointId),
  rotateSecret: () => webhooks.rotateSecret(actor, endpointId, { overlapHours: 0 }),
  redeliver: async () =>
    webhooks.redeliver(actor, endpointId, String((await WebhookDelivery.findOne({ endpointId, state: 'done' }))?._id)),
  purgeDead: () => webhooks.purgeDead(actor, endpointId),
}

describe.each(Object.keys(CALLS))('%s by an admin who is no longer one', (name) => {
  it.each(Object.keys(GONE))('is refused with 401 and changes nothing when they were %s', async (how) => {
    const before = {
      endpoint: await WebhookEndpoint.findById(endpointId).lean(),
      deliveries: (await WebhookDelivery.find({ endpointId }).lean()).map((d) => `${d._id}:${d.state}`).sort(),
    }
    await GONE[how]()
    await expect(CALLS[name]()).rejects.toMatchObject({ status: 401 })
    const after = await WebhookEndpoint.findById(endpointId).lean()
    expect(after).not.toBeNull()
    expect(after.secrets).toEqual(before.endpoint.secrets)
    expect(after.secretHint).toBe(before.endpoint.secretHint)
    const deliveries = (await WebhookDelivery.find({ endpointId }).lean()).map((d) => `${d._id}:${d.state}`).sort()
    expect(deliveries).toEqual(before.deliveries)
  })

  it('still takes effect for an admin who is one', async () => {
    const before = await WebhookEndpoint.findById(endpointId).lean()
    await CALLS[name]()
    const endpoint = await WebhookEndpoint.findById(endpointId).lean()
    const states = (await WebhookDelivery.find({ endpointId }).lean()).map((d) => d.state).sort()
    if (name === 'remove') {
      expect(endpoint).toBeNull()
      expect(states).toEqual([]) // the delivery log goes with the endpoint
    }
    if (name === 'rotateSecret') expect(endpoint.secretHint).not.toBe(before.secretHint)
    if (name === 'redeliver') expect(states).toEqual(['dead', 'dead', 'queued'])
    if (name === 'purgeDead') expect(states).toEqual(['done'])
  })
})
