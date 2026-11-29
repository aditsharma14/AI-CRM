#!/usr/bin/env node
// Login under a burst: CONCURRENCY different accounts log in at the same instant, ROUNDS times (after one warm-up
// round), against the real Express app on a throwaway in-memory replica set. Reports each login's latency (p50, p95, max)
// and the server's event-loop delay during the burst (p99, max), for one password hasher. The load comes from a
// separate process (login-client.mjs); the server and the loop-delay monitor share this one.
//   node scripts/bench/login.mjs <label>                                           (the hasher the app ships with)
//   HASHER=bcryptjs HASHER_DIR=<dir with bcryptjs installed> node scripts/bench/login.mjs <label>
//   HASHER=argon2   HASHER_DIR=<dir with argon2 installed>   node scripts/bench/login.mjs <label>
// CONCURRENCY (default 50) and ROUNDS (default 5) are optional. Writes bench/results/<label>.json, prints one table row.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import os from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'

const label = process.argv[2]
if (!/^[\w-]+$/.test(label ?? '')) {
  console.error('usage: [HASHER=bcryptjs|argon2 HASHER_DIR=...] node scripts/bench/login.mjs <label>')
  process.exit(2)
}
const HASHER = process.env.HASHER ?? 'shipped'
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 50)
const ROUNDS = Number(process.env.ROUNDS ?? 5)
const PASSWORD = 'bench-password-123'

// The backend's config reads these at import.
Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: 'mongodb://unused',
  JWT_ACCESS_SECRET: 'bench-secret',
  CLIENT_ORIGIN: 'http://localhost:5173',
  RATE_LIMIT_MAX: '1000000000',
  TRUST_PROXY: '1',
})

const backend = createRequire(new URL('../../backend/package.json', import.meta.url))
const { MongoMemoryReplSet } = backend('mongodb-memory-server')
const mongoose = backend('mongoose')
const src = (file) => import(pathToFileURL(fileURLToPath(new URL(`../../backend/src/${file}`, import.meta.url))).href)

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
await mongoose.connect(replSet.getUri())
const { default: app } = await src('app.js')
const { default: User } = await src('models/User.js')
const { default: Organization } = await src('models/Organization.js')

// What a stored password is made with and checked with. The shipped hasher is the app's own; another one replaces
// comparePassword for this run (and seeds pre-hashed users, since the model's save hook hashes with the shipped one).
let hash = null
if (HASHER !== 'shipped') {
  const hasher = createRequire(`${process.env.HASHER_DIR}/package.json`)(HASHER)
  if (HASHER === 'bcryptjs') {
    hash = (pw) => hasher.hash(pw, 10)
    User.prototype.comparePassword = function comparePassword(candidate) {
      return hasher.compare(candidate, this.password)
    }
  } else {
    hash = (pw) => hasher.hash(pw)
    User.prototype.comparePassword = function comparePassword(candidate) {
      return hasher.verify(this.password, candidate)
    }
  }
}

const org = await Organization.create({ name: 'Bench' })
const accounts = Array.from({ length: CONCURRENCY }, (_, i) => ({ email: `bench${i}@bench.test`, password: PASSWORD }))
if (hash) {
  const stored = await hash(PASSWORD)
  await User.collection.insertMany(
    accounts.map((a) => ({
      orgId: org._id,
      name: 'Bench',
      email: a.email,
      password: stored,
      role: 'member',
      refreshTokens: [],
    })),
  )
} else {
  for (const a of accounts)
    await User.create({ orgId: org._id, name: 'Bench', email: a.email, password: a.password, role: 'member' })
}

const server = createServer(app)
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const histogram = monitorEventLoopDelay({ resolution: 1 })
const toMs = (ns) => ns / 1e6

/** One burst: a client process sends every login at once; returns its latencies and the loop delay during it. */
async function burst() {
  const client = spawn(
    process.execPath,
    [fileURLToPath(new URL('./login-client.mjs', import.meta.url)), String(port), JSON.stringify(accounts)],
    {
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  let out = ''
  client.stdout.on('data', (chunk) => (out += chunk))
  await new Promise((resolve) => {
    const check = setInterval(() => {
      if (out.includes('ready')) {
        clearInterval(check)
        resolve()
      }
    }, 5)
  })
  histogram.reset()
  histogram.enable()
  const start = performance.now()
  client.stdin.write('go\n')
  await new Promise((resolve, reject) => {
    client.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`client exited ${code}: ${out}`))))
  })
  const wallMs = performance.now() - start
  histogram.disable()
  const latencies = JSON.parse(out.split('\n').filter((l) => l.startsWith('['))[0])
  return { latencies, wallMs, lagP99: toMs(histogram.percentile(99)), lagMax: toMs(histogram.max) }
}

/** A burst, tried again if the load-generator process itself dies (a crash in the tool, not a slow or failed login). */
let clientRetries = 0
async function steadyBurst() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await burst()
    } catch (err) {
      if (attempt === 2 || !String(err.message).startsWith('client exited')) throw err
      clientRetries += 1
    }
  }
}

await steadyBurst() // warm-up
const rounds = []
for (let i = 0; i < ROUNDS; i += 1) rounds.push(await steadyBurst())

const all = rounds.flatMap((r) => r.latencies).sort((a, b) => a - b)
const pct = (p) => all[Math.min(all.length - 1, Math.ceil((p / 100) * all.length) - 1)]
const result = {
  label,
  hasher: HASHER,
  concurrency: CONCURRENCY,
  rounds: ROUNDS,
  clientRetries,
  p50Ms: Math.round(pct(50)),
  p95Ms: Math.round(pct(95)),
  maxMs: Math.round(all[all.length - 1]),
  burstWallMs: Math.round(rounds.reduce((s, r) => s + r.wallMs, 0) / ROUNDS),
  lagP99Ms: Math.round(Math.max(...rounds.map((r) => r.lagP99))),
  lagMaxMs: Math.round(Math.max(...rounds.map((r) => r.lagMax))),
  machine: `${os.cpus()[0].model.trim()}, ${os.cpus().length} threads, ${Math.round(os.totalmem() / 2 ** 30)} GB, ${os.platform()} ${os.release()}, node ${process.version}`,
}
mkdirSync(new URL('../../bench/results/', import.meta.url), { recursive: true })
writeFileSync(new URL(`../../bench/results/${label}.json`, import.meta.url), `${JSON.stringify(result, null, 2)}\n`)
console.log('| hasher | p50 | p95 | max | burst wall | loop delay p99 | loop delay max |')
console.log('|---|---:|---:|---:|---:|---:|---:|')
console.log(
  `| ${HASHER} | ${result.p50Ms} ms | ${result.p95Ms} ms | ${result.maxMs} ms | ${result.burstWallMs} ms | ${result.lagP99Ms} ms | ${result.lagMaxMs} ms |`,
)
console.log(result.machine)

server.close()
await mongoose.disconnect()
await replSet.stop()
process.exit(0)
