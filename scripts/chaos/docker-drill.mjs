#!/usr/bin/env node
// Game-day drills against the real compose stack (docs/runbooks/drills/): a dependency is taken away with `docker compose`
// and the answers a user would get are timed, then it is given back WITHOUT restarting the api, to see whether the system
// recovers by itself. Writes a timeline to stdout; the write-ups cite it from docs/evidence/drills/.
//   node scripts/chaos/docker-drill.mjs <mongo-down|qdrant-down|ai-hung|groq-down> [override.yml]
// Uses only the base compose file (a local mongod may own :27017). An optional override file raises the /api rate limit
// and shortens AI_TIMEOUT_MS for the hung-service drill; the Groq drill adds its own.
import { spawnSync } from 'node:child_process'

const drill = process.argv[2]
const override = process.argv[3]
const BASE = 'http://localhost:8080/api/v1'
const files = ['-f', 'docker-compose.yml', ...(override ? ['-f', override] : [])]
const t0 = Date.now()
const stamp = () => `t+${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s`
const log = (msg) => console.log(`${stamp()}  ${msg}`)
const compose = (...args) => {
  const r = spawnSync('docker', ['compose', ...files, ...args], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`docker compose ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** One timed call. Never throws: a hang is a result too. */
async function call(method, path, { body, token, timeoutMs = 20_000 } = {}) {
  const started = Date.now()
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      signal: ctl.signal,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let code = ''
    try {
      code = JSON.parse(text)?.error?.code ?? ''
    } catch {
      code = text.includes('event: done') ? 'stream done' : text.includes('event: error') ? 'stream error' : ''
    }
    return { status: res.status, code, ms: Date.now() - started }
  } catch (err) {
    return {
      status: 0,
      code: err.name === 'AbortError' ? `no answer in ${timeoutMs} ms` : String(err.cause?.code ?? err.message),
      ms: Date.now() - started,
    }
  } finally {
    clearTimeout(timer)
  }
}
const show = (r) => `${r.status || 'none'} ${r.code} in ${r.ms} ms`

async function session() {
  const email = `drill${Date.now()}@example.com`
  const res = await call('POST', '/auth/register-org', {
    body: { orgName: 'Drill Org', name: 'Drill Owner', email, password: 'drill-pass-12345' },
  })
  if (res.status !== 201 && res.status !== 200) throw new Error(`could not register: ${show(res)}`)
  const login = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'drill-pass-12345' }),
  })
  return (await login.json()).data.accessToken
}

/** The probes a user would trigger. */
async function probes(token, label) {
  const health = await call('GET', '/health')
  const list = await call('GET', '/leads?limit=5', { token })
  const write = await call('POST', '/leads', { token, body: { name: `Lead ${label} ${Date.now()}` } })
  // The api's own port (the base compose file publishes it): /ready is not under /api, so nginx does not carry it.
  const readyStarted = Date.now()
  const ready = await fetch('http://localhost:5000/ready', { signal: AbortSignal.timeout(10_000) }).then(
    (r) => `${r.status} in ${Date.now() - readyStarted} ms`,
    () => 'no answer',
  )
  log(`${label}: health ${show(health)} | ready ${ready} | list ${show(list)} | create lead ${show(write)}`)
  return { health, list, write }
}
const chat = async (token, label, timeoutMs) => {
  const r = await call('POST', '/ai/chat', { token, body: { message: 'Which leads do I have?' }, timeoutMs })
  log(`${label}: chat ${show(r)}`)
  return r
}
const brief = async (token, leadId, label) => {
  const r = await call('POST', `/ai/leads/${leadId}/brief`, { token, body: {}, timeoutMs: 20_000 })
  log(`${label}: brief ${show(r)}`)
  return r
}
async function firstLead(token) {
  const res = await fetch(`${BASE}/leads?limit=1`, { headers: { authorization: `Bearer ${token}` } })
  return (await res.json()).data[0]?._id
}
async function recovers(token, label, what, ok, budgetMs = 120_000) {
  const from = Date.now()
  for (;;) {
    const r = await what()
    if (ok(r)) {
      log(
        `${label}: recovered ${((Date.now() - from) / 1000).toFixed(1)} s after the first probe, no api restart (${show(r)})`,
      )
      return Date.now() - from
    }
    if (Date.now() - from > budgetMs) {
      log(`${label}: NOT recovered after ${budgetMs / 1000} s (${show(r)})`)
      return null
    }
    await sleep(2000)
  }
}

const token = await session()
await call('POST', '/leads', { token, body: { name: 'Baseline lead' } })
log(`drill ${drill}: baseline`)
await probes(token, 'baseline')
await chat(token, 'baseline', 60_000)

if (drill === 'mongo-down') {
  log('STOP mongo (the single-node replica set: the primary is gone)')
  compose('stop', 'mongo')
  for (let i = 0; i < 3; i++) {
    await probes(token, `down+${i * 5}s`)
    await sleep(3000)
  }
  log('START mongo')
  compose('start', 'mongo')
  await recovers(
    token,
    'list',
    () => call('GET', '/leads?limit=5', { token }),
    (r) => r.status === 200,
  )
  await probes(token, 'after')
} else if (drill === 'qdrant-down') {
  log('STOP qdrant (the search index)')
  compose('stop', 'qdrant')
  await probes(token, 'down')
  await chat(token, 'down', 60_000)
  await sleep(3000)
  await chat(token, 'down again', 60_000)
  log('START qdrant')
  compose('start', 'qdrant')
  await recovers(
    token,
    'chat',
    () => chat(token, 'poll', 60_000),
    (r) => r.status === 200 && r.code === 'stream done',
  )
} else if (drill === 'ai-hung') {
  const lead = await firstLead(token)
  log('PAUSE ai (it accepts connections at the kernel and never answers)')
  compose('pause', 'ai')
  await probes(token, 'hung')
  await chat(token, 'hung', 120_000)
  await brief(token, lead, 'hung')
  log('UNPAUSE ai')
  compose('unpause', 'ai')
  await recovers(
    token,
    'chat',
    () => chat(token, 'poll', 60_000),
    (r) => r.status === 200 && r.code === 'stream done',
  )
} else if (drill === 'groq-down') {
  const lead = await firstLead(token)
  log('the ai service runs with AI_PROVIDER=groq (its URL refuses connections) and AI_FALLBACK_PROVIDER=ollama')
  await chat(token, 'groq down, ollama fallback', 180_000)
  await brief(token, lead, 'groq down, ollama fallback')
  const metrics = spawnSync(
    'docker',
    [
      'compose',
      ...files,
      'exec',
      '-T',
      'ai',
      'python',
      '-c',
      "import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:9466/metrics').read().decode())",
    ],
    { encoding: 'utf8' },
  ).stdout
  log(
    `ai metrics, fallback lines: ${
      metrics
        .split('\n')
        .filter((l) => l.startsWith('provider_fallback_total'))
        .join(' | ') || '(none)'
    }`,
  )
} else {
  console.error('usage: docker-drill.mjs <mongo-down|qdrant-down|ai-hung|groq-down> [override.yml]')
  process.exit(2)
}
log('drill finished')
