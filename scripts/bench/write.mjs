#!/usr/bin/env node
// Latency of one CRM write against the seeded nimbus-bench database (scripts/bench/seed.mjs): PATCH /leads/:id, each
// request on a different lead of the big org. Run with 1 connection (the latency of a single write, which is what an
// extra transaction round trip shows up in) and with 10 (throughput). Same method as run.mjs: one discarded 5 s warm-up,
// then 3 runs of 10 s; the median and the spread of the 3.
//   node scripts/bench/write.mjs <label>          e.g. s2-3-write-before, s2-3-write-after
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'

import { assertBenchUri, BENCH_EMAIL, BENCH_PASSWORD, BENCH_URI } from './seed.mjs'

const require = createRequire(import.meta.url)
const autocannon = require('autocannon')
const hdr = require('hdr-histogram-js')
const mongoose = createRequire(new URL('../../backend/package.json', import.meta.url))('mongoose')

const label = process.argv[2]
if (!/^[\w-]+$/.test(label ?? '')) {
  console.error('usage: node scripts/bench/write.mjs <label>   (after node scripts/bench/seed.mjs)')
  process.exit(2)
}
assertBenchUri(BENCH_URI)

const PORT = 5098
const API = `http://localhost:${PORT}/api/v1`
const WARMUP_S = 5
const RUN_S = 10
const RUNS = 3
// BENCH_CONNECTIONS=10 runs only the concurrent case (a comma list is fine).
const CONNECTIONS = (process.env.BENCH_CONNECTIONS ?? '1,10').split(',').map(Number)
const LEADS = 5000 // distinct leads to cycle through, so concurrent writes never meet on one document

await mongoose.connect(BENCH_URI, { autoIndex: false })
const db = mongoose.connection.db
const owner = await db.collection('users').findOne({ email: BENCH_EMAIL })
if (!owner) throw new Error('bench: run scripts/bench/seed.mjs first')
const ids = (
  await db
    .collection('leads')
    .find({ orgId: owner.orgId }, { projection: { _id: 1 } })
    .limit(LEADS)
    .toArray()
).map((l) => String(l._id))

const api = spawn(process.execPath, ['src/server.js'], {
  cwd: new URL('../../backend/', import.meta.url),
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(PORT),
    MONGO_URI: BENCH_URI,
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'), // per run; never written anywhere
    LOGIN_THROTTLE_KEY: randomBytes(32).toString('hex'), // production boots refuse a missing one
    ACCESS_TOKEN_TTL: '2h',
    CLIENT_ORIGIN: 'http://localhost:5173',
    RATE_LIMIT_MAX: '1000000000',
    LOG_LEVEL: 'silent',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
})
process.on('exit', () => api.kill())

for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${API}/health`)).ok) break
  } catch {
    // not listening yet
  }
  if (i > 100) throw new Error('bench: the API did not start')
  await new Promise((resolve) => setTimeout(resolve, 200))
}

const login = await fetch(`${API}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: BENCH_EMAIL, password: BENCH_PASSWORD }),
})
const token = (await login.json()).data?.accessToken
if (!token) throw new Error(`bench: sign-in failed (${login.status}); run scripts/bench/seed.mjs first`)

/** One autocannon run of PATCH /leads/:id over `connections`; any non-2xx response fails the run. */
async function load(connections, seconds) {
  let n = 0
  const raw = await autocannon({
    url: API,
    connections,
    duration: seconds,
    skipAggregateResult: true,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    requests: [
      {
        method: 'PATCH',
        setupRequest: (req) => {
          const i = n++
          return { ...req, path: `/api/v1/leads/${ids[i % ids.length]}`, body: JSON.stringify({ score: i % 101 }) }
        },
      },
    ],
  })
  if (raw.non2xx || raw.errors || raw.timeouts) {
    throw new Error(`bench: ${raw.non2xx} non-2xx, ${raw.errors} errors, ${raw.timeouts} timeouts`)
  }
  const latencies = hdr.decodeFromCompressedBase64(raw.latencies)
  const result = {
    p50: latencies.getValueAtPercentile(50),
    p95: latencies.getValueAtPercentile(95),
    mean: Math.round(latencies.mean * 100) / 100,
    reqPerSec: Math.round(raw.totalCompletedRequests / raw.duration),
  }
  latencies.destroy()
  return result
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const spread = (values) => `${Math.min(...values)}-${Math.max(...values)}`

const results = []
for (const connections of CONNECTIONS) {
  await load(connections, WARMUP_S)
  const runs = []
  for (let i = 0; i < RUNS; i++) runs.push(await load(connections, RUN_S))
  const pick = (key) => runs.map((r) => r[key])
  results.push({
    name: `PATCH /leads/:id, ${connections} connection${connections > 1 ? 's' : ''}`,
    connections,
    runs,
    p50: median(pick('p50')),
    p95: median(pick('p95')),
    mean: median(pick('mean')),
    reqPerSec: median(pick('reqPerSec')),
    spread: {
      p50: spread(pick('p50')),
      p95: spread(pick('p95')),
      mean: spread(pick('mean')),
      reqPerSec: spread(pick('reqPerSec')),
    },
  })
  console.error(`${results.at(-1).name}: p50 ${results.at(-1).p50} ms, p95 ${results.at(-1).p95} ms`)
}

const machine = {
  cpu: os.cpus()[0].model.trim(),
  threads: os.cpus().length,
  ramGb: Math.round(os.totalmem() / 2 ** 30),
  os: `${os.type()} ${os.release()}`,
  node: process.version,
  mongo: (await db.admin().serverInfo()).version,
}
const method = { warmupSeconds: WARMUP_S, runs: RUNS, runSeconds: RUN_S, leads: ids.length }
mkdirSync(new URL('../../bench/results/', import.meta.url), { recursive: true })
const file = new URL(`../../bench/results/${label}.json`, import.meta.url)
writeFileSync(file, `${JSON.stringify({ label, date: new Date().toISOString(), machine, method, results }, null, 2)}\n`)

console.log('| Endpoint | p50 ms | p95 ms | mean ms | req/s | spread p50 / p95 / mean / req/s (3 runs) |')
console.log('|---|---|---|---|---|---|')
for (const r of results) {
  console.log(
    `| ${r.name} | ${r.p50} | ${r.p95} | ${r.mean} | ${r.reqPerSec} | ${r.spread.p50} / ${r.spread.p95} / ${r.spread.mean} / ${r.spread.reqPerSec} |`,
  )
}
console.error(`saved ${file.pathname}`)

await mongoose.disconnect()
api.kill()
