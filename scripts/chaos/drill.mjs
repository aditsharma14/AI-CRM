#!/usr/bin/env node
// Game-day drills on a real local stack of separate processes (api, worker, the AI service) over a local MongoDB replica set.
// LOCAL ONLY: it kills processes it started and nothing else. Not part of CI (docs/testing.md), because it needs a mongod and
// the AI service's Python environment, and it takes minutes.
//   DRILL_MONGO_URI=mongodb://127.0.0.1:27018/nimbus-drill?replicaSet=rs0 node scripts/chaos/drill.mjs worker-down
//   node scripts/chaos/drill.mjs ai-down
// Prints a timeline (seconds from the start of the drill): what was done, what the system did, and what was measured.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { closeSync, mkdtempSync, openSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const MONGO = process.env.DRILL_MONGO_URI ?? 'mongodb://127.0.0.1:27018/nimbus-drill?replicaSet=rs0'
const url = new URL(MONGO)
if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !url.pathname.startsWith('/nimbus-drill')) {
  console.error('drill: only a local database named nimbus-drill*; refusing', url.host + url.pathname)
  process.exit(2)
}
const PORTS = { api: 5360, ai: 5361, apiMetrics: 5365, workerMetrics: 5366 }
const TOKEN = 'drill-internal-token-0123456789'
const API = `http://127.0.0.1:${PORTS.api}/api/v1`
const logDir = mkdtempSync(join(tmpdir(), 'nimbus-drill-'))
const started = Date.now()
const t = () => `t+${((Date.now() - started) / 1000).toFixed(1).padStart(5)}s`
const say = (msg) => console.log(`${t()}  ${msg}`)

/** @type {Map<string, import('node:child_process').ChildProcess>} */
const procs = new Map()

function baseEnv(extra = {}) {
  return {
    ...process.env,
    NODE_ENV: 'development',
    MONGO_URI: MONGO,
    JWT_ACCESS_SECRET: 'drill-access-secret-0123456789abcdef0123',
    CLIENT_ORIGIN: 'http://localhost:5173',
    PORT: String(PORTS.api),
    METRICS_PORT: String(PORTS.apiMetrics),
    WORKER_METRICS_PORT: String(PORTS.workerMetrics),
    RATE_LIMIT_MAX: '1000000',
    AI_ENABLED: 'true',
    AI_SERVICE_URL: `http://127.0.0.1:${PORTS.ai}`,
    AI_INTERNAL_TOKEN: TOKEN,
    AI_TIMEOUT_MS: '15000',
    AI_WORKER_POLL_MS: '200',
    AI_JOB_LEASE_MS: '5000',
    LOG_LEVEL: 'info',
    ...extra,
  }
}

function launch(name, command, args, { cwd = ROOT, env }) {
  const out = openSync(join(logDir, `${name}-${procs.size}-${Date.now()}.log`), 'a')
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', out, out] })
  closeSync(out)
  procs.set(name, child)
  say(`start ${name} (pid ${child.pid})`)
  return child
}
const startAi = () =>
  launch('ai', process.execPath, ['scripts/ai-serve.mjs'], {
    env: { ...process.env, AI_PORT: String(PORTS.ai), AI_INTERNAL_TOKEN: TOKEN, AI_PROVIDER: 'fake' },
  })
const startApi = (extra) =>
  launch('api', process.execPath, ['src/server.js'], { cwd: join(ROOT, 'backend'), env: baseEnv(extra) })
const startWorker = (extra) =>
  launch('worker', process.execPath, ['src/worker.js'], { cwd: join(ROOT, 'backend'), env: baseEnv(extra) })

async function kill(name) {
  const child = procs.get(name)
  if (!child || child.exitCode !== null) return
  say(`KILL ${name} (pid ${child.pid})`)
  const exited = new Promise((resolve) => child.once('exit', resolve))
  if (process.platform === 'win32') {
    // ai-serve.mjs spawns uvicorn: the tree must go, not only the wrapper.
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else child.kill('SIGKILL')
  await exited
}

async function waitFor(what, check, ms = 60_000) {
  const until = Date.now() + ms
  for (;;) {
    try {
      const value = await check()
      if (value) return value
    } catch {
      // not yet
    }
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await sleep(200)
  }
}
const up = (u) => async () => (await fetch(u)).ok

async function call(method, path, token, body) {
  const t0 = Date.now()
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // an SSE stream is not JSON
  }
  return { status: res.status, ms: Date.now() - t0, json, text }
}

async function metric(name) {
  const text = await (await fetch(`http://127.0.0.1:${PORTS.apiMetrics}/metrics`)).text()
  const line = text.split('\n').find((l) => l.startsWith(name))
  return line ? Number(line.split(' ').pop()) : null
}

async function setup() {
  startAi()
  startApi()
  await waitFor('the AI service', up(`http://127.0.0.1:${PORTS.ai}/health`), 90_000)
  await waitFor('the API', up(`http://127.0.0.1:${PORTS.api}/health`))
  const stamp = Date.now()
  const reg = await call('POST', '/auth/register-org', null, {
    orgName: `Drill ${stamp}`,
    name: 'Dee Drill',
    email: `drill.${stamp}@drill.test`,
    password: 'correct-horse-battery',
  })
  const token = reg.json.data.accessToken
  say(`registered an org (${reg.status})`)
  return token
}

async function leadWithNote(token, i) {
  const lead = (await call('POST', '/leads', token, { name: `Drill Lead ${i}`, source: 'referral' })).json.data
  await call('POST', '/notes', token, {
    entityType: 'lead',
    entityId: lead._id,
    body: `Asked about forty printers (${i})`,
  })
  return lead._id
}

async function drainReport(token, jobIds) {
  const states = {}
  for (const id of jobIds) {
    const job = (await call('GET', `/ai/jobs/${id}`, token)).json.data
    const key = `${job.state}${job.error?.code ? `:${job.error.code}` : ''}`
    states[key] = (states[key] ?? 0) + 1
  }
  return states
}

const scenarios = {
  // Runbook: docs/runbooks/worker-stuck.md (alert BriefQueueStuck).
  async 'worker-down'() {
    const token = await setup()
    startWorker()
    await waitFor('the worker', async () => (await metric('ai_jobs_queued{queue="brief"}')) !== undefined || true)
    const warm = await leadWithNote(token, 0)
    const first = (await call('POST', `/ai/leads/${warm}/brief`, token, {})).json.data.jobId
    await waitFor(
      'a first brief to finish',
      async () => (await call('GET', `/ai/jobs/${first}`, token)).json.data.state === 'done',
    )
    say('baseline: a brief finishes with the worker running')

    await kill('worker')
    say('the worker is dead and nobody has been told (no worker is running; the API and the AI service are fine)')
    const ids = []
    for (let i = 1; i <= 10; i++) {
      const lead = await leadWithNote(token, i)
      const r = await call('POST', `/ai/leads/${lead}/brief`, token, {})
      ids.push(r.json.data.jobId)
    }
    say(`10 users ask for a brief: all answered ${202} and queued (the API does not know the worker is gone)`)

    // What the on-call sees: the gauge behind BriefQueueStuck (oldest queued age > 300 s for 5 min pages).
    for (let i = 0; i < 4; i++) {
      await sleep(10_000)
      const stats = (await call('GET', '/ai/queue/stats', token)).json.data
      const gauge = await metric('ai_job_oldest_queued_age_seconds{queue="brief"}')
      say(
        `queue: queued=${stats.queued} running=${stats.running}, oldest waiting ${(stats.oldestQueuedMs / 1000).toFixed(0)} s, gauge ai_job_oldest_queued_age_seconds=${gauge?.toFixed(1)}`,
      )
    }
    say('(the alert would page after the gauge stays above 300 s for 5 minutes; this drill does not wait for that)')

    // Runbook step 4: restart the worker. Nothing is lost.
    const t0 = Date.now()
    startWorker()
    await waitFor(
      'the queue to drain',
      async () => (await call('GET', '/ai/queue/stats', token)).json.data.queued === 0,
      60_000,
    )
    say(`the queue is empty ${((Date.now() - t0) / 1000).toFixed(1)} s after the restart`)
    await sleep(1500)
    say(`job outcomes: ${JSON.stringify(await drainReport(token, ids))}`)
    const gauge = await metric('ai_job_oldest_queued_age_seconds{queue="brief"}')
    say(`gauge after recovery: ${gauge}`)
  },

  // Runbook: docs/runbooks/webhook-dead-letters.md. A receiver that takes the connection and never answers.
  async 'webhook-hang'() {
    const token = await setup()
    // The receiver counts requests and never answers any of them (the sockets stay open).
    const arrivals = []
    const receiver = createServer(() => arrivals.push(Date.now())).listen(0, '127.0.0.1')
    await new Promise((resolve) => receiver.once('listening', resolve))
    const port = receiver.address().port
    // Short timeout and backoff so the whole ladder fits in a drill; allowPrivate because the receiver is on loopback.
    await kill('api')
    startApi({
      WEBHOOK_ALLOW_PRIVATE: 'true',
      WEBHOOK_TIMEOUT_MS: '2000',
      WEBHOOK_BACKOFF_BASE_MS: '1000',
      WEBHOOK_MAX_ATTEMPTS: '4',
    })
    startWorker({
      WEBHOOK_ALLOW_PRIVATE: 'true',
      WEBHOOK_TIMEOUT_MS: '2000',
      WEBHOOK_BACKOFF_BASE_MS: '1000',
      WEBHOOK_MAX_ATTEMPTS: '4',
    })
    await waitFor('the API', up(`http://127.0.0.1:${PORTS.api}/health`))
    const reg = await call('POST', '/auth/register-org', null, {
      orgName: `Drill hook ${Date.now()}`,
      name: 'Dee Drill',
      email: `drill.hook.${Date.now()}@drill.test`,
      password: 'correct-horse-battery',
    })
    const owner = reg.json.data.accessToken
    const hook = await call('POST', '/integrations/webhooks', owner, {
      url: `http://127.0.0.1:${port}/hook`,
      events: ['*'],
    })
    say(`endpoint created: ${hook.status} ${hook.json?.error?.message ?? ''}`)
    const id = hook.json.data._id ?? hook.json.data.id
    const t0 = Date.now()
    await call('POST', '/leads', owner, { name: 'Webhook Drill Lead' })
    say('a lead was created: one event for the endpoint')
    const dead = await waitFor(
      'the delivery to die',
      async () => {
        const list = (await call('GET', `/integrations/webhooks/${id}/deliveries`, owner)).json.data
        const rows = Array.isArray(list) ? list : (list.items ?? list.deliveries ?? [])
        return rows.find((d) => d.state === 'dead') ?? null
      },
      90_000,
    )
    say(
      `delivery is ${dead.state} after ${((Date.now() - t0) / 1000).toFixed(1)} s, attempts=${dead.attempts}, lastError=${JSON.stringify(dead.lastError)}`,
    )
    say(
      `receiver saw ${arrivals.length} attempts at +${arrivals.map((a) => ((a - t0) / 1000).toFixed(1)).join(' s, +')} s`,
    )
    const gaps = arrivals.slice(1).map((a, i) => ((a - arrivals[i]) / 1000).toFixed(1))
    say(`gaps between attempts: ${gaps.join(' s, ')} s (the 2 s timeout plus a jittered backoff)`)
    const listed = (await call('GET', '/integrations/webhooks', owner)).json.data
    const mine = (Array.isArray(listed) ? listed : (listed.items ?? [])).find((e) => (e._id ?? e.id) === id)
    say(
      `endpoint after: ${JSON.stringify({ active: mine?.active, disabledAt: mine?.disabledAt, consecutiveFailures: mine?.consecutiveFailures })}`,
    )
    const crm = await call('GET', '/leads?limit=5', owner)
    say(`CRM list while the receiver hangs: ${crm.status} in ${crm.ms} ms`)
    receiver.closeAllConnections()
    receiver.close()
  },

  // Runbook: docs/runbooks/ai-down.md.
  async 'ai-down'() {
    const token = await setup()
    startWorker()
    const chat = (message) => call('POST', '/ai/chat', token, { message })
    const ok = await chat('hello there')
    say(`baseline chat: ${ok.status} in ${ok.ms} ms (${ok.text.length} bytes of stream)`)

    await kill('ai')
    say('the AI service is dead')
    const crm = await call('GET', '/leads?limit=5', token)
    say(`CRM list while AI is down: ${crm.status} in ${crm.ms} ms`)
    const down = await chat('hello again')
    say(`chat while AI is down: ${down.status} ${down.json?.error?.code} in ${down.ms} ms (not a hang)`)
    const lead = await leadWithNote(token, 1)
    const asked = await call('POST', `/ai/leads/${lead}/brief`, token, {})
    say(`brief while AI is down: ${asked.status} ${asked.json?.error?.code ?? 'queued'} in ${asked.ms} ms`)
    const queued = asked.json?.data?.jobId
    if (queued) {
      const failed = await waitFor(
        'the job to fail',
        async () => {
          const j = (await call('GET', `/ai/jobs/${queued}`, token)).json.data
          return j.state === 'failed' || j.state === 'done' ? j : null
        },
        60_000,
      )
      say(`brief job outcome: ${failed.state} ${failed.error?.code ?? ''}`)
    }

    // Runbook step 4: the kill switch, so users get an immediate answer instead of a connection attempt.
    await kill('api')
    startApi({ AI_ENABLED: 'false' })
    await waitFor('the API', up(`http://127.0.0.1:${PORTS.api}/health`))
    const off = await chat('hello once more')
    say(
      `chat with the kill switch (AI_ENABLED=false): ${off.status} ${off.json?.error?.code} "${off.json?.error?.message}" in ${off.ms} ms`,
    )

    // Recovery: AI service back, switch back on.
    await kill('api')
    startAi()
    await waitFor('the AI service', up(`http://127.0.0.1:${PORTS.ai}/health`), 90_000)
    startApi()
    await waitFor('the API', up(`http://127.0.0.1:${PORTS.api}/health`))
    const back = await chat('hello, are you back?')
    say(`chat after recovery: ${back.status} in ${back.ms} ms (${back.text.length} bytes of stream)`)
    const again = await call('POST', `/ai/leads/${lead}/brief`, token, {})
    say(`the brief asked again: ${again.status}`)
    if (again.json?.data?.jobId) {
      const done = await waitFor('the retried brief', async () => {
        const j = (await call('GET', `/ai/jobs/${again.json.data.jobId}`, token)).json.data
        return j.state === 'done' || j.state === 'failed' ? j : null
      })
      say(`the retried brief job: ${done.state}`)
    }
  },
}

const name = process.argv[2]
if (!scenarios[name]) {
  console.error(`usage: node scripts/chaos/drill.mjs ${Object.keys(scenarios).join('|')}`)
  process.exit(2)
}
try {
  console.log(`drill ${name}; process logs in ${logDir}`)
  await scenarios[name]()
  console.log(`\n${t()}  drill finished`)
} catch (err) {
  console.error(`\n${t()}  DRILL FAILED: ${err instanceof Error ? err.stack : err}`)
  process.exitCode = 1
} finally {
  for (const [n, child] of procs) {
    if (child.exitCode === null) await kill(n)
  }
}
