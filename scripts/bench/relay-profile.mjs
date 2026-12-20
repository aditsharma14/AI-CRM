#!/usr/bin/env node
// Where does a webhook delivery's time go? Runs the relay's own functions in one process against the bench database and a
// local receiver, timing each phase from the client (reap, fan-out, claim, deliver) and reading the server's view from the
// MongoDB profiler (every command's millis, grouped by collection and operation, with COLLSCAN flagged).
//   node scripts/bench/receiver.mjs 5190 &   BENCH_MONGO_URI=... node scripts/bench/relay-profile.mjs [events]
import { createRequire } from 'node:module'

import { machineState } from './machine.mjs'
import { assertBenchUri, BENCH_URI } from './seed.mjs'

assertBenchUri(BENCH_URI)
const EVENTS = Number(process.argv[2] ?? 300)
const mongoose = createRequire(new URL('../../backend/package.json', import.meta.url))('mongoose')
Object.assign(process.env, {
  MONGO_URI: BENCH_URI,
  JWT_ACCESS_SECRET: 'bench-only-secret-0123456789abcdef0123456789',
  CLIENT_ORIGIN: 'http://localhost:5173',
  NODE_ENV: 'development',
  WEBHOOK_ALLOW_PRIVATE: 'true',
  LOG_LEVEL: 'silent',
})
const { connectDB } = await import('../../backend/src/config/index.js')
await connectDB()
const relay = await import('../../backend/src/services/webhookRelayService.js')
const outbox = await import('../../backend/src/services/outboxService.js')
const wh = await import('../../backend/src/services/webhookService.js')
const { default: Organization } = await import('../../backend/src/models/Organization.js')
const { default: User } = await import('../../backend/src/models/User.js')
const { default: OutboxEvent } = await import('../../backend/src/models/OutboxEvent.js')
const { default: WebhookDelivery } = await import('../../backend/src/models/WebhookDelivery.js')
const { default: WebhookEndpoint } = await import('../../backend/src/models/WebhookEndpoint.js')

const db = mongoose.connection.db
const models = [OutboxEvent, WebhookDelivery, WebhookEndpoint]
await Promise.all(models.map((m) => m.deleteMany({})))
const org = await Organization.findOne({ name: 'Bench Big Org' }).lean()
const owner = await User.findOne({ orgId: org._id, role: 'owner' }).lean()
await wh.create(
  { id: String(owner._id), orgId: String(org._id), role: 'owner' },
  { url: 'http://127.0.0.1:5190/hook', events: ['*'] },
)
for (let i = 0; i < EVENTS; i++) {
  await outbox.emitEvent({
    orgId: org._id,
    type: 'lead.created',
    aggregateType: 'lead',
    aggregateId: new mongoose.Types.ObjectId(),
    version: 1,
    payload: { n: i },
  })
}

const t = {}
const time = async (name, fn) => {
  const t0 = performance.now()
  const out = await fn()
  ;(t[name] ??= []).push(performance.now() - t0)
  return out
}
await db.command({ profile: 0 })
await db
  .collection('system.profile')
  .drop()
  .catch(() => {})
await db.command({ profile: 2 })
const log = { info() {}, warn() {}, error() {} }
const wall0 = performance.now()
let delivered = 0
for (;;) {
  await time('reap', () => relay.reapExpired({}))
  const n = await time('fanOut', () => relay.fanOut({}))
  const d = await time('claim', () => relay.claimNext('profile'))
  if (d) {
    await time('deliver', () => relay.deliver(d, { workerId: 'profile', log }))
    delivered++
  } else if (!n) break
}
const wall = (performance.now() - wall0) / 1000
await db.command({ profile: 0 })
const recv = []
for (let i = 0; i < 50; i++) {
  const t0 = performance.now()
  await fetch('http://127.0.0.1:5190/hook', { method: 'POST', body: '{}' })
  recv.push(performance.now() - t0)
}
const avg = (a) => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1)
const sum = (a) => a.reduce((x, y) => x + y, 0)
console.log(JSON.stringify(machineState()))
console.log(
  `\n${delivered} deliveries in ${wall.toFixed(1)} s = ${(delivered / wall).toFixed(1)}/s (one process, sequential, like one worker)\n`,
)
console.log('| Phase (client side) | Calls | Mean ms | Total s | Share of wall |\n|---|---|---|---|---|')
for (const [k, v] of Object.entries(t))
  console.log(
    `| ${k} | ${v.length} | ${avg(v)} | ${(sum(v) / 1000).toFixed(2)} | ${((sum(v) / 1000 / wall) * 100).toFixed(0)}% |`,
  )
console.log(`| receiver round trip alone (POST, no relay) | 50 | ${avg(recv)} | | |`)
const prof = await db
  .collection('system.profile')
  .aggregate([
    { $match: { ns: { $regex: /(outboxevents|webhookdeliveries|webhookendpoints)$/ } } },
    {
      $group: {
        _id: { ns: '$ns', op: '$op' },
        n: { $sum: 1 },
        ms: { $sum: '$millis' },
        max: { $max: '$millis' },
        plans: { $addToSet: '$planSummary' },
        keys: { $sum: '$keysExamined' },
        docs: { $sum: '$docsExamined' },
      },
    },
    { $sort: { ms: -1 } },
  ])
  .toArray()
console.log(
  '\n| Server side (profiler) | Commands | Server ms total | Max ms | Keys / docs examined | Plans |\n|---|---|---|---|---|---|',
)
for (const p of prof)
  console.log(
    `| ${p._id.ns.split('.')[1]} ${p._id.op} | ${p.n} | ${p.ms} | ${p.max} | ${p.keys} / ${p.docs} | ${p.plans.filter(Boolean).join('; ')} |`,
  )
await Promise.all(models.map((m) => m.deleteMany({})))
await mongoose.disconnect()
