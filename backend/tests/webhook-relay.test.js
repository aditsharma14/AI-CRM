// The relay end to end against a real local receiver: fan-out (idempotent), signing and replay, retry with backoff,
// dead letter, per-aggregate ordering, lease and reaper, auto-disable with a notification, redelivery, and the SSRF
// guard at connect time. The receiver is on 127.0.0.1, so most tests pass allowPrivate; the SSRF ones do not.
import http from 'node:http'

import mongoose from 'mongoose'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { Notification } from '../src/models/Logs.js'
import OutboxEvent from '../src/models/OutboxEvent.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import WebhookEndpoint from '../src/models/WebhookEndpoint.js'
import {
  backoffMs,
  claimNext,
  deliver,
  drain,
  fanOut,
  reapExpired,
  startRelay,
} from '../src/services/webhookRelayService.js'
import { registry } from '../src/telemetry/metrics.js'
import { newSecret, seal, verifySignature } from '../src/utils/webhookCrypto.js'
import { bearer, seedOrg } from './helpers.js'

/** @type {import('node:http').Server} */
let server
let url
/** @type {{ headers: Record<string, string>, body: string, path: string }[]} */
let received
/** @type {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, n: number) => void} */
let behave
const DAY = 86_400_000

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString(), path: req.url })
      behave(req, res, received.length)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${server.address().port}`
})
afterAll(() => new Promise((r) => server.close(r)))

let ctx
beforeEach(async () => {
  await Promise.all([OutboxEvent.deleteMany({}), WebhookDelivery.deleteMany({}), WebhookEndpoint.deleteMany({})])
  received = []
  behave = (_req, res) => res.writeHead(200).end('ok')
  ctx = await seedOrg('Relay')
})

const opts = { allowPrivate: true, backoffBaseMs: 1000, random: () => 1 }
const as = (role = 'owner', c = ctx) => bearer(c.tokens[role])

async function makeEndpoint(extra = {}, c = ctx) {
  const secret = newSecret()
  const endpoint = await WebhookEndpoint.create({
    orgId: c.org._id,
    url: `${url}/hook`,
    events: ['*'],
    secrets: [seal(secret, env.webhookKey)],
    secretHint: secret.slice(-4),
    ...extra,
  })
  return { endpoint, secret }
}
const createLead = async (name = 'Acme', c = ctx) =>
  (await request(app).post('/api/v1/leads').set(as('owner', c)).send({ name })).body.data
const updateLead = (id, body, c = ctx) => request(app).patch(`/api/v1/leads/${id}`).set(as('owner', c)).send(body)

describe('fan-out', () => {
  it('makes one delivery per subscribed, active endpoint of the same org, and marks the event relayed for 30 days', async () => {
    const { endpoint } = await makeEndpoint({ events: ['lead.created'] })
    await makeEndpoint({ events: ['deal.created'] }) // not subscribed
    await makeEndpoint({ events: ['*'], active: false }) // switched off
    const otherOrg = await seedOrg('Relay Other')
    await makeEndpoint({ events: ['*'] }, otherOrg) // another tenant's endpoint
    const lead = await createLead()
    expect(await fanOut()).toBe(1)
    const deliveries = await WebhookDelivery.find({}).lean()
    expect(deliveries).toHaveLength(1)
    expect(String(deliveries[0].endpointId)).toBe(String(endpoint._id))
    const body = JSON.parse(deliveries[0].body)
    expect(body).toMatchObject({
      type: 'lead.created',
      version: 1,
      aggregate: { type: 'lead', id: lead._id },
      data: { name: 'Acme' },
    })
    expect(body.orgId).toBe(String(ctx.org._id))
    const event = await OutboxEvent.findOne({}).lean()
    expect(event.relayed).toBe(true)
    expect(event.expireAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY)
    expect(event.expireAt.getTime()).toBeLessThan(Date.now() + 31 * DAY)
  })

  it('is idempotent: relaying the same event again makes no second delivery', async () => {
    await makeEndpoint()
    await createLead()
    await fanOut()
    await OutboxEvent.updateMany({}, { relayed: false }) // as if the worker died before marking it
    await fanOut()
    expect(await WebhookDelivery.countDocuments()).toBe(1)
  })

  it('relays a batch of events with one insert and one update, not two writes per event', async () => {
    await makeEndpoint()
    for (let i = 0; i < 5; i++) await createLead(`Batch ${i}`)
    const seen = []
    const client = mongoose.connection.getClient()
    const on = (e) =>
      ['webhookdeliveries', 'outboxevents'].includes(e.command[e.commandName]) &&
      ['insert', 'update'].includes(e.commandName) &&
      seen.push(`${e.commandName}:${e.command[e.commandName]}`)
    client.on('commandStarted', on)
    try {
      expect(await fanOut()).toBe(5)
    } finally {
      client.off('commandStarted', on)
    }
    expect(seen.sort()).toEqual(['insert:webhookdeliveries', 'update:outboxevents'])
    expect(await WebhookDelivery.countDocuments()).toBe(5)
    expect(await OutboxEvent.countDocuments({ relayed: true })).toBe(5)
  })

  it('an event nobody subscribed to is still marked relayed (it does not pile up)', async () => {
    await createLead()
    await fanOut()
    expect(await OutboxEvent.countDocuments({ relayed: false })).toBe(0)
    expect(await WebhookDelivery.countDocuments()).toBe(0)
  })
})

describe('delivery and signature', () => {
  it('posts the stored body, signed, with the event id; the receiver verifies it; the delivery is kept 30 days', async () => {
    const { secret } = await makeEndpoint()
    await createLead()
    expect(await drain(opts)).toBe(1)
    const [hit] = received
    const delivery = await WebhookDelivery.findOne({}).lean()
    expect(hit.body).toBe(delivery.body)
    expect(hit.headers['x-nimbus-event-id']).toBe(String(delivery.eventId))
    expect(hit.headers['x-nimbus-event-type']).toBe('lead.created')
    expect(hit.headers['x-nimbus-delivery-attempt']).toBe('1')
    expect(verifySignature({ header: hit.headers['x-nimbus-signature'], body: hit.body, secrets: [secret] })).toEqual({
      ok: true,
    })
    expect(delivery).toMatchObject({ state: 'done', attempts: 1, lastStatus: 200, lastError: null })
    expect(delivery.expireAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY)
    expect(delivery.attemptLog).toHaveLength(1)
  })

  it('replay: the same signed request, replayed after the window, is refused by a receiver following the docs', async () => {
    const { secret } = await makeEndpoint()
    await createLead()
    await drain(opts)
    const [hit] = received
    const later = Math.floor(Date.now() / 1000) + 600
    expect(
      verifySignature({ header: hit.headers['x-nimbus-signature'], body: hit.body, secrets: [secret], now: later }),
    ).toMatchObject({
      ok: false,
      reason: 'timestamp outside the replay window',
    })
  })

  it('during a rotation overlap both signatures are sent; after it only the new one', async () => {
    const { endpoint, secret: oldSecret } = await makeEndpoint()
    const rotated = await request(app)
      .post(`/api/v1/integrations/webhooks/${endpoint._id}/rotate-secret`)
      .set(as())
      .send({ overlapHours: 1 })
    const newOne = rotated.body.data.secret
    await createLead('One')
    await drain(opts)
    const header = received[0].headers['x-nimbus-signature']
    expect(header.split(',v1=')).toHaveLength(3)
    for (const secret of [oldSecret, newOne])
      expect(verifySignature({ header, body: received[0].body, secrets: [secret] })).toEqual({ ok: true })
    await WebhookEndpoint.updateOne(
      { _id: endpoint._id },
      { $set: { 'secrets.1.expiresAt': new Date(Date.now() - 1000) } },
    )
    await createLead('Two')
    await drain(opts)
    const after = received[1].headers['x-nimbus-signature']
    expect(after.split(',v1=')).toHaveLength(2)
    expect(verifySignature({ header: after, body: received[1].body, secrets: [oldSecret] })).toMatchObject({
      ok: false,
    })
  })
})

describe('retry, dead letter, ordering', () => {
  it('a failing receiver is retried later with exponential backoff and jitter, then succeeds', async () => {
    await makeEndpoint()
    await createLead()
    behave = (_req, res, n) => res.writeHead(n === 1 ? 500 : 200).end()
    await drain(opts)
    let d = await WebhookDelivery.findOne({}).lean()
    expect(d).toMatchObject({ state: 'queued', attempts: 1, lastStatus: 500, lastError: 'HTTP 500' })
    expect(d.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 500) // base 1000 ms, jitter 1 -> 1000 ms
    const soon = () => new Date(Date.now() + 5000)
    await drain({ ...opts, clock: soon })
    d = await WebhookDelivery.findOne({}).lean()
    expect(d).toMatchObject({ state: 'done', attempts: 2, lastError: null })
    expect(d.attemptLog.map((a) => a.status)).toEqual([500, 200])
  })

  it('backoffMs doubles per attempt, is jittered between 50% and 100%, and is capped', () => {
    expect(backoffMs(1, 1000, () => 0.999)).toBeLessThanOrEqual(1000)
    expect(backoffMs(1, 1000, () => 0)).toBe(500)
    expect(backoffMs(2, 1000, () => 0.999)).toBeGreaterThan(backoffMs(1, 1000, () => 0.999))
    expect(backoffMs(3, 1000, () => 1)).toBe(4000)
    expect(backoffMs(40, 1000, () => 1)).toBe(6 * 3_600_000)
  })

  it('after the maximum attempts the delivery is dead: no expiry, and its aggregate is unblocked', async () => {
    await makeEndpoint()
    const lead = await createLead()
    await updateLead(lead._id, { name: 'Renamed' })
    behave = (_req, res) => res.writeHead(500).end()
    let t = Date.now()
    const clock = () => new Date((t += 10 * 3_600_000))
    // The first event fails every time; the second (a later version of the same lead) waits behind it, then goes.
    for (let i = 0; i < 3; i++) await drain({ ...opts, maxAttempts: 3, clock })
    const [first, second] = await WebhookDelivery.find({}).sort({ version: 1 }).lean()
    expect(first).toMatchObject({ version: 1, state: 'dead', attempts: 3 })
    expect(first.expireAt).toBeUndefined()
    expect(second.version).toBe(2)
    expect(received.every((r) => JSON.parse(r.body).version === 1 || second.attempts > 0)).toBe(true)
    // The second one was unblocked by the first one's death and is now being tried (and failing) on its own.
    expect(second.attempts).toBeGreaterThan(0)
  })

  it('never sends version 2 of a record before version 1 has been delivered', async () => {
    await makeEndpoint()
    const lead = await createLead()
    await updateLead(lead._id, { name: 'Second' })
    behave = (_req, res, n) => res.writeHead(n === 1 ? 503 : 200).end()
    await drain(opts) // v1 fails and waits for its backoff; v2 must not overtake it
    expect(received.map((r) => JSON.parse(r.body).version)).toEqual([1])
    await drain({ ...opts, clock: () => new Date(Date.now() + 5000) })
    expect(received.map((r) => JSON.parse(r.body).version)).toEqual([1, 1, 2])
  })

  it('different records do not hold each other up', async () => {
    await makeEndpoint()
    await createLead('A')
    await createLead('B')
    behave = (_req, res, n) => res.writeHead(n === 1 ? 503 : 200).end()
    await drain(opts)
    expect(received).toHaveLength(2) // the first failed, the other was sent anyway
  })
})

describe('lease, heartbeat and reaper', () => {
  it('a claimed delivery is not claimable by another worker until its lease runs out; then it is taken over', async () => {
    await makeEndpoint()
    await createLead()
    await fanOut()
    const a = await claimNext('worker-a', { leaseMs: 1000 })
    expect(a).toMatchObject({ state: 'running', lockedBy: 'worker-a', attempts: 1 })
    expect(await claimNext('worker-b', { leaseMs: 1000 })).toBeNull()
    const b = await claimNext('worker-b', { leaseMs: 1000, clock: () => new Date(Date.now() + 2000) })
    expect(b).toMatchObject({ lockedBy: 'worker-b', attempts: 2 })
  })

  it('the first worker, having lost its lease, writes nothing', async () => {
    await makeEndpoint()
    await createLead()
    await fanOut()
    const a = await claimNext('worker-a', { leaseMs: 1000 })
    await claimNext('worker-b', { leaseMs: 60_000, clock: () => new Date(Date.now() + 2000) })
    expect(await deliver(a, { workerId: 'worker-a', ...opts })).toBe('lost')
    expect(await WebhookDelivery.findOne({}).lean()).toMatchObject({ state: 'running', lockedBy: 'worker-b' })
  })

  it('the reaper kills a delivery whose workers keep dying (lease out, attempts used up) instead of retrying forever', async () => {
    await makeEndpoint()
    await createLead()
    await fanOut()
    await WebhookDelivery.updateOne(
      {},
      { state: 'running', lockedBy: 'gone', lockedUntil: new Date(Date.now() - 1000), attempts: 6 },
    )
    expect(await reapExpired({ maxAttempts: 6 })).toBe(1)
    expect(await WebhookDelivery.findOne({}).lean()).toMatchObject({ state: 'dead', lockedBy: null })
  })
})

describe('auto-disable', () => {
  it('after N failures in a row the endpoint is switched off, owner and admins are notified, and nothing more is queued for it', async () => {
    const { endpoint } = await makeEndpoint({ description: 'CRM sync' })
    behave = (_req, res) => res.writeHead(500).end()
    for (let i = 0; i < 3; i++) await createLead(`L${i}`)
    await drain({ ...opts, disableAfter: 3, maxAttempts: 9 })
    const row = await WebhookEndpoint.findById(endpoint._id).lean()
    expect(row).toMatchObject({ active: false, consecutiveFailures: 3 })
    expect(row.disabledReason).toMatch(/3 failed deliveries/)
    const notes = await Notification.find({ orgId: ctx.org._id, entityType: 'webhook' }).lean()
    expect(notes.map((n) => String(n.userId)).sort()).toEqual(
      [String(ctx.users.owner._id), String(ctx.users.admin._id)].sort(),
    )
    expect(notes[0].message).toContain('CRM sync')
    expect(notes[0].message).not.toContain(url)
    await createLead('after')
    await fanOut()
    expect(await WebhookDelivery.countDocuments({ body: /after/ })).toBe(0)
  })

  it('a success resets the count', async () => {
    const { endpoint } = await makeEndpoint({ consecutiveFailures: 2 })
    await createLead()
    await drain(opts)
    expect((await WebhookEndpoint.findById(endpoint._id).lean()).consecutiveFailures).toBe(0)
  })
})

describe('the delivery log, redelivery, purge', () => {
  it('lists deliveries (newest first, no body), redelivers a dead one, and purges the dead', async () => {
    const { endpoint } = await makeEndpoint()
    await createLead()
    behave = (_req, res) => res.writeHead(500).end()
    await drain({ ...opts, maxAttempts: 1 })
    const base = `/api/v1/integrations/webhooks/${endpoint._id}/deliveries`
    const list = await request(app).get(`${base}?state=dead`).set(as('admin'))
    expect(list.body.data).toHaveLength(1)
    expect(list.body.data[0]).toMatchObject({ state: 'dead', attempts: 1, lastStatus: 500 })
    expect(list.body.data[0].body).toBeUndefined()

    const id = list.body.data[0]._id
    behave = (_req, res) => res.writeHead(200).end()
    const again = await request(app).post(`${base}/${id}/redeliver`).set(as())
    expect(again.body.data).toMatchObject({ state: 'queued', attempts: 0, redeliveries: 1 })
    await drain(opts)
    expect(await WebhookDelivery.findById(id).lean()).toMatchObject({ state: 'done', attempts: 1 })

    await WebhookDelivery.updateOne({ _id: id }, { state: 'dead' })
    const purged = await request(app).post(`${base}/purge-dead`).set(as())
    expect(purged.body.data).toEqual({ purged: 1 })
    expect(await WebhookDelivery.countDocuments()).toBe(0)
  })
})

describe('SSRF guard at connect', () => {
  it('a saved endpoint that points at a private address is refused when the connection is made, and nothing is sent', async () => {
    const { endpoint } = await makeEndpoint() // created directly, as if it had been valid once
    await createLead()
    await drain({ backoffBaseMs: 1000, random: () => 1 }) // no allowPrivate
    expect(received).toHaveLength(0)
    const d = await WebhookDelivery.findOne({}).lean()
    expect(d).toMatchObject({ state: 'queued', lastStatus: null })
    expect(d.lastError).toMatch(/not allowed/)
    expect((await WebhookEndpoint.findById(endpoint._id).lean()).consecutiveFailures).toBe(1)
  })

  it('DNS rebinding: a name that was public when saved and is private now is refused', async () => {
    await makeEndpoint({ url: 'https://rebind.example.com/hook' })
    await createLead()
    await drain({ resolve: async () => ['127.0.0.1'], backoffBaseMs: 1000 })
    expect(received).toHaveLength(0)
    expect((await WebhookDelivery.findOne({}).lean()).lastError).toMatch(/resolves to a loopback address/)
  })
})

describe('limits on the receiver', () => {
  it('a 3xx is a failure and its Location is never followed', async () => {
    await makeEndpoint()
    await createLead()
    behave = (_req, res) => res.writeHead(302, { location: `${url}/elsewhere` }).end()
    await drain(opts)
    expect(received.map((r) => r.path)).toEqual(['/hook'])
    expect(await WebhookDelivery.findOne({}).lean()).toMatchObject({ lastStatus: 302, state: 'queued' })
  })

  it('a receiver that never answers is cut off at the timeout', async () => {
    await makeEndpoint()
    await createLead()
    behave = () => {} // never responds
    const started = Date.now()
    await drain({ ...opts, timeoutMs: 300 })
    expect(Date.now() - started).toBeLessThan(5000)
    expect((await WebhookDelivery.findOne({}).lean()).lastError).toMatch(/timed out/)
  })

  it('an enormous answer is not read to the end', async () => {
    await makeEndpoint()
    await createLead()
    behave = (_req, res) => {
      res.writeHead(200)
      const chunk = Buffer.alloc(65_536, 97)
      const tick = setInterval(() => (res.destroyed ? clearInterval(tick) : res.write(chunk)), 1)
      res.on('close', () => clearInterval(tick))
    }
    await drain(opts)
    expect(await WebhookDelivery.findOne({}).lean()).toMatchObject({ state: 'done', lastStatus: 200 })
  })
})

describe('metrics', () => {
  it('count deliveries by outcome and relayed events', async () => {
    await makeEndpoint()
    await createLead()
    await drain(opts)
    const text = await registry.metrics()
    expect(text).toMatch(/webhook_deliveries_total\{outcome="delivered"\} [1-9]/)
    expect(text).toMatch(/outbox_events_relayed_total [1-9]/)
    expect(text).toContain('webhook_delivery_duration_seconds_bucket')
  })
})

describe('the relay loop and edge cases', () => {
  const waitFor = async (check, ms = 5000) => {
    for (let t = 0; t < ms; t += 25) {
      if (await check()) return true
      await new Promise((r) => setTimeout(r, 25))
    }
    return false
  }

  it('the loop relays, delivers, beats and stops cleanly', async () => {
    await makeEndpoint()
    await createLead('Looped')
    const onBeat = vi.fn()
    const relay = startRelay({ pollMs: 20, log: { error: vi.fn() }, onBeat, ...opts })
    expect(await waitFor(() => received.length === 1)).toBe(true)
    await relay.stop()
    expect(onBeat).toHaveBeenCalled()
    expect(await WebhookDelivery.countDocuments({ state: 'done' })).toBe(1)
  })

  it('a failing tick is logged and the loop carries on', async () => {
    const error = vi.fn()
    vi.spyOn(WebhookDelivery, 'updateMany').mockRejectedValueOnce(new Error('mongo blip'))
    const relay = startRelay({ pollMs: 20, log: { error }, ...opts })
    expect(await waitFor(() => error.mock.calls.length === 1)).toBe(true)
    await relay.stop()
    vi.restoreAllMocks()
  })

  it('a delivery whose endpoint was deleted fails without sending anything', async () => {
    const { endpoint } = await makeEndpoint()
    await createLead()
    await fanOut(opts)
    await WebhookEndpoint.deleteOne({ _id: endpoint._id })
    await drain({ ...opts, maxAttempts: 1 })
    expect(received).toHaveLength(0)
    const [d] = await WebhookDelivery.find({}).lean()
    expect(d.state).toBe('dead')
    expect(d.lastError).toMatch(/deleted/)
  })

  it('a slow receiver keeps its lease: the heartbeat renews it while the request is open', async () => {
    await makeEndpoint()
    await createLead()
    behave = (_req, res) => setTimeout(() => res.writeHead(200).end(), 400)
    await fanOut(opts)
    const before = Date.now()
    const claimed = await claimNext('w-slow', { leaseMs: 150 })
    const running = deliver(claimed, { workerId: 'w-slow', leaseMs: 150, ...opts })
    await new Promise((r) => setTimeout(r, 300))
    const mid = await WebhookDelivery.findById(claimed._id).lean()
    expect(mid.lockedUntil.getTime()).toBeGreaterThan(before + 150)
    await running
  })
})
