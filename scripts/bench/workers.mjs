#!/usr/bin/env node
// The worker tier at 1, 2 and 4 worker processes (`node backend/src/worker.js`, the same entry compose runs), against the
// seeded nimbus-bench database: webhook relay deliveries per second (to a local receiver), CSV import rows per second, and
// lead score jobs per second (AI service on its fake provider). Workers are started first and left idle; the work is queued
// when they are ready, and the clock runs until it is all done. Three runs back to back per level: the median and the spread.
//   node scripts/bench/workers.mjs <label> [--workers 1,2,4] [--runs 3]
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'

import { assertBenchUri, BENCH_URI } from './seed.mjs'
import { machineState } from './machine.mjs'

const label = process.argv[2]
if (!/^[\w-]+$/.test(label ?? '')) {
  console.error('usage: node scripts/bench/workers.mjs <label> [--workers 1,2,4] [--runs 3]')
  process.exit(2)
}
const flag = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at > -1 ? process.argv[at + 1] : fallback
}
const LEVELS = flag('workers', '1,2,4').split(',').map(Number)
const RUNS = Number(flag('runs', '3'))
const EVENTS = Number(flag('events', '3000'))
const IMPORT_ORGS = 8
const IMPORT_ROWS = Number(flag('import-rows', '2000'))
const SCORES = Number(flag('scores', '3000'))
assertBenchUri(BENCH_URI)

const root = new URL('../../', import.meta.url)
const backend = createRequire(new URL('backend/package.json', root))
const mongoose = backend('mongoose')
const RECEIVER_PORT = 5190
const AI_PORT = 8001
const AI_TOKEN = 'workers-bench-ai-token-0123456789'
const baseEnv = {
  ...process.env,
  // Development, not production: the bench receiver is on 127.0.0.1, which the SSRF guard refuses in production.
  NODE_ENV: 'development',
  MONGO_URI: BENCH_URI,
  JWT_ACCESS_SECRET: 'bench-only-secret-not-used-for-anything-0123456789',
  CLIENT_ORIGIN: 'http://localhost:5173',
  WEBHOOK_ALLOW_PRIVATE: 'true',
  AI_ENABLED: 'true',
  AI_SERVICE_URL: `http://127.0.0.1:${AI_PORT}`,
  AI_INTERNAL_TOKEN: AI_TOKEN,
  WORKER_METRICS_PORT: '0',
  SCORE_BATCH_INTERVAL_MS: '0', // the batch would queue every unscored lead of the 110k seed behind the bench's own jobs
  LOG_LEVEL: 'silent',
}
Object.assign(process.env, baseEnv)

const children = []
const stopAll = () => children.forEach((c) => c.kill())
process.on('exit', stopAll)
const start = (cmd, args, options) => {
  const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'inherit'], ...options })
  children.push(child)
  return child
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(url) {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // not up yet
    }
    await sleep(200)
  }
  throw new Error(`bench: ${url} did not come up`)
}

start(process.execPath, [new URL('scripts/bench/receiver.mjs', root).pathname.slice(1), String(RECEIVER_PORT)])
start(
  new URL('AI/.venv/Scripts/python.exe', root).pathname.slice(1),
  ['-m', 'uvicorn', 'app.main:app', '--port', String(AI_PORT), '--log-level', 'warning'],
  {
    cwd: new URL('AI/', root),
    env: { ...baseEnv, AI_INTERNAL_TOKEN: AI_TOKEN, AI_PROVIDER: 'fake', AI_EMBEDDER: 'fake' },
  },
)
await waitFor(`http://127.0.0.1:${RECEIVER_PORT}/count`)
await waitFor(`http://127.0.0.1:${AI_PORT}/health`)

await mongoose.connect(BENCH_URI, { autoIndex: false })
const db = mongoose.connection.db
const { default: Organization } = await import('../../backend/src/models/Organization.js')
const { default: User } = await import('../../backend/src/models/User.js')
const webhooks = await import('../../backend/src/services/webhookService.js')
const outbox = await import('../../backend/src/services/outboxService.js')
const imports = await import('../../backend/src/services/importService.js')
const scoring = await import('../../backend/src/services/leadScoreService.js')
const { default: ImportJob } = await import('../../backend/src/models/ImportJob.js')
const { default: LeadScoreJob } = await import('../../backend/src/models/LeadScoreJob.js')
const { default: RagIndexJob } = await import('../../backend/src/models/RagIndexJob.js')
const { default: AiJob } = await import('../../backend/src/models/AiJob.js')
const { default: OutboxEvent } = await import('../../backend/src/models/OutboxEvent.js')
const { default: WebhookDelivery } = await import('../../backend/src/models/WebhookDelivery.js')
const { default: WebhookEndpoint } = await import('../../backend/src/models/WebhookEndpoint.js')
const { Lead } = await import('../../backend/src/models/CRM.js')

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const spread = (xs) => ({ median: median(xs), min: Math.min(...xs), max: Math.max(...xs) })

async function receiverCount() {
  return (await fetch(`http://127.0.0.1:${RECEIVER_PORT}/count`)).json()
}

/** Starts n workers and returns once they are idle and connected. */
async function startWorkers(n, aiEnabled) {
  const workers = Array.from({ length: n }, (_, i) =>
    start(process.execPath, ['src/worker.js'], {
      cwd: new URL('backend/', root),
      env: {
        ...baseEnv,
        AI_ENABLED: String(aiEnabled),
        WORKER_HEARTBEAT_FILE: `${os.tmpdir()}/nimbus-bench-worker-${i}`,
      },
    }),
  )
  await sleep(4000)
  return workers
}
async function stopWorkers(workers) {
  for (const w of workers) w.kill()
  await sleep(500)
}

async function clean() {
  await Promise.all(
    [OutboxEvent, WebhookDelivery, WebhookEndpoint, ImportJob, LeadScoreJob, RagIndexJob, AiJob].map((m) =>
      m.deleteMany({}),
    ),
  )
  await Lead.deleteMany({ source: 'bench-import' })
  await fetch(`http://127.0.0.1:${RECEIVER_PORT}/count`) // keeps the receiver warm
}

const bigOrg = await Organization.findOne({ name: 'Bench Big Org' }).lean()
const smallOrgs = await Organization.find({ name: /^Bench Org / })
  .sort({ name: 1 })
  .limit(IMPORT_ORGS)
  .lean()
const actorOf = async (org) => {
  const u = await User.findOne({ orgId: org._id, role: 'owner' }).lean()
  return { id: String(u._id), orgId: String(org._id), role: 'owner' }
}
const bigActor = await actorOf(bigOrg)

/** Webhook deliveries are ordered per endpoint, so one endpoint is serial by design; several endpoints spread over workers. */
const webhookRun = (endpoints) => async () => {
  await clean()
  const orgs = [bigOrg, ...smallOrgs].slice(0, endpoints)
  for (const org of orgs) {
    await webhooks.create(await actorOf(org), { url: `http://127.0.0.1:${RECEIVER_PORT}/hook`, events: ['*'] })
  }
  const before = (await receiverCount()).count
  const t0 = Date.now()
  for (let i = 0; i < EVENTS; i += 500) {
    await Promise.all(
      Array.from({ length: Math.min(500, EVENTS - i) }, (_, k) =>
        outbox.emitEvent({
          orgId: orgs[(i + k) % orgs.length]._id,
          type: 'lead.created',
          aggregateType: 'lead',
          aggregateId: new mongoose.Types.ObjectId(),
          version: 1,
          payload: { name: `bench ${i + k}`, status: 'new' },
        }),
      ),
    )
  }
  let relayedAt = 0
  for (;;) {
    if (!relayedAt && (await OutboxEvent.countDocuments({ relayed: false })) === 0) {
      relayedAt = Date.now() - t0
      console.error(`    (all ${EVENTS} events fanned out into deliveries after ${(relayedAt / 1000).toFixed(1)} s)`)
    }
    const { count, last } = await receiverCount()
    if (count - before >= EVENTS) return EVENTS / ((last - t0) / 1000)
    if (Date.now() - t0 > 300_000) throw new Error(`webhooks: only ${count - before} of ${EVENTS} delivered`)
    await sleep(100)
  }
}

async function importRun() {
  await clean()
  const csv = (n) =>
    [
      'name,email,source',
      ...Array.from(
        { length: IMPORT_ROWS },
        (_, i) => `Bench ${n}-${i},imp.${n}.${i}.${Date.now()}@bench-import.example,bench-import`,
      ),
    ].join('\n')
  const ids = []
  for (const [n, org] of smallOrgs.entries()) {
    const actor = await actorOf(org)
    const up = await imports.createUpload(actor, { resource: 'lead', filename: `bench-${n}.csv`, text: csv(n) })
    const queued = await imports.apply(actor, String(up._id), { name: 'name', email: 'email', source: 'source' }, false)
    ids.push(queued.job._id)
  }
  const t0 = Date.now()
  for (;;) {
    const states = await ImportJob.find({ _id: { $in: ids } })
      .select('state')
      .lean()
    if (states.every((j) => ['done', 'failed'].includes(j.state))) {
      if (states.some((j) => j.state === 'failed')) throw new Error('imports: a job failed')
      return (IMPORT_ROWS * IMPORT_ORGS) / ((Date.now() - t0) / 1000)
    }
    if (Date.now() - t0 > 600_000) throw new Error('imports: timed out')
    await sleep(100)
  }
}

async function scoreRun() {
  await clean()
  const leads = await Lead.find({ orgId: bigOrg._id, status: { $in: ['new', 'contacted', 'qualified'] } })
    .select('_id')
    .limit(SCORES)
    .lean()
  await Lead.updateMany({ _id: { $in: leads.map((l) => l._id) } }, { $unset: { prediction: 1 } }, { timestamps: false })
  for (const l of leads) await scoring.enqueueScore(bigOrg._id, l._id, { delayMs: 0 })
  const t0 = Date.now()
  for (;;) {
    const open = await LeadScoreJob.countDocuments({ state: { $in: ['queued', 'running'] } })
    if (open === 0) {
      const failed = await LeadScoreJob.countDocuments({ state: 'failed' })
      if (failed) throw new Error(`scores: ${failed} failed`)
      return leads.length / ((Date.now() - t0) / 1000)
    }
    if (Date.now() - t0 > 600_000) throw new Error('scores: timed out')
    await sleep(100)
  }
}

const report = {
  label,
  at: new Date().toISOString(),
  machine: machineState(),
  runs: RUNS,
  work: { webhookEvents: EVENTS, importRows: IMPORT_ROWS * IMPORT_ORGS, importOrgs: IMPORT_ORGS, scoreJobs: SCORES },
  results: {},
}
const jobs = { webhooks1: webhookRun(1), webhooks8: webhookRun(8), imports: importRun, scores: scoreRun }
const ONLY = flag('only', 'webhooks1,webhooks8,imports,scores').split(',')
for (const [kind, run] of Object.entries(jobs).filter(([k]) => ONLY.includes(k))) {
  for (const n of LEVELS) {
    const samples = []
    for (let r = 0; r < RUNS; r++) {
      // AI is on only for the score jobs: with it on, every imported lead queues a search-index job (Qdrant is not part of this bench).
      const workers = await startWorkers(n, kind === 'scores')
      try {
        samples.push(await run(workers))
        console.error(`  ${kind} @${n} run ${r + 1}: ${samples.at(-1).toFixed(0)}/s`)
      } finally {
        await stopWorkers(workers)
      }
    }
    report.results[`${kind}@${n}`] = { kind, workers: n, perSec: spread(samples) }
    console.log(
      `${kind} @${n} workers: ${median(samples).toFixed(0)}/s (${Math.min(...samples).toFixed(0)}-${Math.max(...samples).toFixed(0)})`,
    )
  }
}
await clean()
mkdirSync(new URL('bench/results/', root), { recursive: true })
writeFileSync(new URL(`bench/results/workers-${label}.json`, root), JSON.stringify(report, null, 1))
console.log(`wrote bench/results/workers-${label}.json`)
await mongoose.disconnect()
stopAll()
