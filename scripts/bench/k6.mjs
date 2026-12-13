#!/usr/bin/env node
// k6 load runs against the seeded nimbus-bench database (scripts/bench/seed.mjs; BENCH_USERS=500, BENCH_DEALS=20000):
// starts the API (and, for the chat scenario, the AI service on its fake provider), then for each scenario and each VU
// level runs k6 three times back to back and reports the median and the spread (min-max) of the three.
//   node scripts/bench/k6.mjs <label> [--scenarios reads,writes,mixed,login,chat] [--vus 1,10,50] [--runs 3]
// Needs k6 (K6_BIN, or `k6` on the PATH), the seed in BENCH_MONGO_URI (a local replica set: lead writes use transactions),
// and for chat the AI venv. The API runs with a RAISED /api limit (RATE_LIMIT_MAX) and TRUST_PROXY=1 so k6 can forge
// an address per login: bench-only settings, and the reason the throttles do not decide the numbers.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'

import { assertBenchUri, BENCH_URI } from './seed.mjs'
import { machineState } from './machine.mjs'

const mongoose = createRequire(new URL('../../backend/package.json', import.meta.url))('mongoose')
const label = process.argv[2]
if (!/^[\w-]+$/.test(label ?? '')) {
  console.error('usage: node scripts/bench/k6.mjs <label> [--scenarios a,b] [--vus 1,10,50] [--runs 3]')
  process.exit(2)
}
const flag = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at > -1 ? process.argv[at + 1] : fallback
}
const SCENARIOS = flag('scenarios', 'reads,writes,mixed,login,chat').split(',')
const VUS = flag('vus', '1,10,50').split(',').map(Number)
const RUNS = Number(flag('runs', '3'))
const DURATION = flag('duration', '20s')
const K6 = process.env.K6_BIN ?? 'k6'
// Fixed work per run where a duration would break a limit: logins (20 per account per 15 min) and chat (30 per user and
// 100 per org per hour; the chat counters are cleared before each run).
const ITERATIONS = { login: { 1: 100, 10: 300, 50: 300 }, chat: { 1: 25, 10: 90 } }
const PORT = 5099
const AI_PORT = 8000
assertBenchUri(BENCH_URI)
const root = new URL('../../', import.meta.url)
const results = new URL(`../../bench/results/`, import.meta.url)
mkdirSync(results, { recursive: true })

const children = []
const stopAll = () => children.forEach((c) => c.kill())
process.on('exit', stopAll)

const token = 'k6-bench-ai-token-0123456789'
const needChat = SCENARIOS.includes('chat')
if (needChat) {
  children.push(
    spawn(
      new URL('AI/.venv/Scripts/python.exe', root).pathname.slice(1),
      ['-m', 'uvicorn', 'app.main:app', '--port', String(AI_PORT), '--log-level', 'warning'],
      {
        cwd: new URL('AI/', root),
        env: { ...process.env, AI_INTERNAL_TOKEN: token, AI_PROVIDER: 'fake', AI_EMBEDDER: 'fake' },
        stdio: ['ignore', 'ignore', 'inherit'],
      },
    ),
  )
}
const api = spawn(process.execPath, ['--import', './src/telemetry/register.js', 'src/server.js'], {
  cwd: new URL('backend/', root),
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(PORT),
    MONGO_URI: BENCH_URI,
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    LOGIN_THROTTLE_KEY: randomBytes(32).toString('hex'),
    WEBHOOK_SECRET_KEY: randomBytes(32).toString('hex'),
    ACCESS_TOKEN_TTL: '2h',
    CLIENT_ORIGIN: 'http://localhost:5173',
    RATE_LIMIT_MAX: process.env.RATE_LIMIT_MAX ?? '1000000000', // bench-only: the limiter is not what is measured
    TRUST_PROXY: '1', // bench-only: k6 forges an address per login
    ...(needChat
      ? { AI_ENABLED: 'true', AI_SERVICE_URL: `http://127.0.0.1:${AI_PORT}`, AI_INTERNAL_TOKEN: token }
      : {}),
    LOG_LEVEL: 'silent',
    METRICS_PORT: '0',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
})
children.push(api)

async function waitFor(url) {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(url)).ok) return
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`bench: ${url} did not come up`)
}
await waitFor(`http://127.0.0.1:${PORT}/health`)
if (needChat) await waitFor(`http://127.0.0.1:${AI_PORT}/health`)

await mongoose.connect(BENCH_URI, { autoIndex: false })
const db = mongoose.connection.db

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const NAMES = {
  reads: ['lead list', 'lead list status', 'lead search', 'deal list', 'deal board', 'dashboard'],
  writes: ['lead create', 'lead update'],
  mixed: [
    'lead list',
    'lead list status',
    'lead search',
    'deal list',
    'deal board',
    'dashboard',
    'lead create',
    'lead update',
  ],
  login: ['login'],
  chat: ['chat'],
}

function oneRun(scenario, vus, run) {
  const out = new URL(`bench-k6-${process.pid}.json`, `file://${os.tmpdir().replace(/\\/g, '/')}/`)
  const iterations = ITERATIONS[scenario]?.[vus]
  const started = performance.now()
  const res = spawnSync(
    K6,
    [
      'run',
      '--quiet',
      '--summary-export',
      out.pathname.slice(1),
      new URL('bench/k6/scenarios.js', root).pathname.slice(1),
    ],
    {
      env: {
        ...process.env,
        SCENARIO: scenario,
        VUS: String(vus),
        DURATION,
        RUN: String(run),
        ...(iterations ? { ITERATIONS: String(iterations) } : {}),
        BASE_URL: `http://127.0.0.1:${PORT}/api/v1`,
      },
      encoding: 'utf8',
    },
  )
  if (res.status !== 0 && res.status !== 99) throw new Error(`k6 failed (${res.status}): ${res.stderr || res.stdout}`)
  const summary = JSON.parse(readFileSync(out, 'utf8'))
  // A timed run is divided by its duration (setup is outside it); a fixed-work run by the whole process time (setup, a
  // second or so, included), so its req/s is slightly low and its latencies are exact.
  const seconds = iterations ? (performance.now() - started) / 1000 : parseFloat(DURATION)
  const per = {}
  for (const name of NAMES[scenario]) {
    const reqs = summary.metrics[`http_reqs{name:${name}}`]
    const dur = summary.metrics[`http_req_duration{name:${name}}`]
    const failed = summary.metrics[`http_req_failed{name:${name}}`]
    const wait = summary.metrics[`http_req_waiting{name:${name}}`]
    if (!reqs?.count) continue
    per[name] = {
      count: reqs.count,
      rate: reqs.count / seconds,
      failedShare: failed?.rate ?? failed?.value ?? 0,
      p50: dur.med,
      p95: dur['p(95)'],
      ttfbP50: wait?.med,
      ttfbP95: wait?.['p(95)'],
    }
  }
  return { per, seconds }
}

const report = {
  label,
  at: new Date().toISOString(),
  machine: machineState(),
  runs: RUNS,
  duration: DURATION,
  results: {},
}
for (const scenario of SCENARIOS) {
  for (const vus of VUS) {
    if (scenario === 'chat' && vus > 10) continue
    const samples = []
    for (let run = 1; run <= RUNS; run++) {
      if (scenario === 'chat') await db.collection('chatcalls').deleteMany({})
      samples.push(oneRun(scenario, vus, run + 10 * VUS.indexOf(vus)))
      if (scenario === 'writes' || scenario === 'mixed') {
        await db.collection('leads').deleteMany({ email: /@k6\.example$/ })
      }
    }
    const names = Object.keys(samples[0].per)
    const per = {}
    for (const name of names) {
      const pick = (key) => samples.map((s) => s.per[name]?.[key]).filter((v) => v !== undefined)
      per[name] = Object.fromEntries(
        ['rate', 'p50', 'p95', 'failedShare', 'ttfbP50', 'ttfbP95'].map((k) => [
          k,
          { median: median(pick(k)), min: Math.min(...pick(k)), max: Math.max(...pick(k)) },
        ]),
      )
    }
    const total = samples.map((s) => Object.values(s.per).reduce((sum, p) => sum + p.rate, 0))
    const reqCount = samples.map((s) => Object.values(s.per).reduce((sum, p) => sum + p.count, 0))
    const failed = samples.map(
      (s) =>
        Object.values(s.per).reduce((sum, p) => sum + p.failedShare * p.count, 0) /
        Math.max(
          1,
          Object.values(s.per).reduce((x, p) => x + p.count, 0),
        ),
    )
    report.results[`${scenario}@${vus}`] = {
      scenario,
      vus,
      reqPerSec: { median: median(total), min: Math.min(...total), max: Math.max(...total) },
      requests: median(reqCount),
      failedShare: { median: median(failed), max: Math.max(...failed) },
      per,
    }
    console.log(
      `${scenario} @${vus} VUs: ${median(total).toFixed(0)} req/s (${Math.min(...total).toFixed(0)}-${Math.max(...total).toFixed(0)}), failed ${(median(failed) * 100).toFixed(2)}%`,
    )
  }
}
writeFileSync(new URL(`k6-${label}.json`, results), JSON.stringify(report, null, 1))
console.log(`wrote bench/results/k6-${label}.json`)
rmSync(new URL(`bench-k6-${process.pid}.json`, `file://${os.tmpdir().replace(/\\/g, '/')}/`), { force: true })
await mongoose.disconnect()
stopAll()
