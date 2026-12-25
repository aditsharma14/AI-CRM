// Dev-only: boots the API against a throwaway in-memory MongoDB for Playwright (frontend/e2e), and a lead-brief worker
// as its own process on the same database, as compose runs it. Never used in production.
import { spawn } from 'node:child_process'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

import { MongoMemoryReplSet } from 'mongodb-memory-server'

// This script plants auth tokens on request (the control port below); refuse outright where that could ever matter.
if (process.env.NODE_ENV === 'production') {
  console.error('e2e-server.js refuses to start with NODE_ENV=production.')
  process.exit(1)
}

// A one-node replica set: lead conversion uses a transaction, which standalone MongoDB can't run.
const mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })

// Set before config/index.js loads; dotenv never overrides a var that's
// already set, so a developer's backend/.env can't point e2e at real data.
Object.assign(process.env, {
  NODE_ENV: 'test',
  PORT: process.env.E2E_API_PORT ?? '5055',
  MONGO_URI: mongod.getUri('nimbus-e2e'),
  JWT_ACCESS_SECRET: 'e2e-access-secret',
  CLIENT_ORIGIN: process.env.E2E_CLIENT_ORIGIN ?? 'http://localhost:5175',
  RATE_LIMIT_MAX: '1000000',
  // The reset spec walks Forgot password, which the UI offers only with email on. (Email off: frontend unit tests.)
  EMAIL_ENABLED: 'true',
  // Reset and invite by mail, but sign-up is not gated: every spec registers through the UI and expects to land in the app.
  // Verification itself is covered by the component tests and scripts/smoke-mail.mjs against Mailpit (ADR 0035).
  EMAIL_REQUIRE_VERIFICATION: 'false',
  // The AI lead brief against the AI service Playwright starts (scripts/ai-serve.mjs, fake provider).
  AI_ENABLED: 'true',
  AI_SERVICE_URL: `http://127.0.0.1:${process.env.E2E_AI_PORT ?? '5057'}`,
  AI_INTERNAL_TOKEN: process.env.E2E_AI_TOKEN ?? 'e2e-internal-token-0123456789',
  AI_TIMEOUT_MS: '15000',
  // A queued brief is picked up within 100 ms (compose: 500).
  AI_WORKER_POLL_MS: '100',
  // The chat's tools (the keyboard-only spec confirms a proposed change); the fake provider plans them deterministically.
  AGENT_ENABLED: 'true',
  // The demo sign-in (frontend/e2e/demo-login.spec.js): the two demo organisations are seeded below with these throwaway
  // passwords, which exist only in this script. Other specs register their own organisations and never see them.
  DEMO_MODE: 'true',
  DEMO_PASSWORD_OWNER: 'e2e-demo-owner-pw',
  DEMO_PASSWORD_ADMIN: 'e2e-demo-admin-pw',
  DEMO_PASSWORD_MANAGER: 'e2e-demo-manager-pw',
  DEMO_PASSWORD_MEMBER: 'e2e-demo-member-pw',
  DEMO_PASSWORD_NORTHWIND_OWNER: 'e2e-demo-nw-owner-pw',
  DEMO_PASSWORD_NORTHWIND_MANAGER: 'e2e-demo-nw-manager-pw',
  DEMO_PASSWORD_NORTHWIND_MEMBER: 'e2e-demo-nw-member-pw',
})

// The worker: a separate process, like compose's `worker` service. Stopped with this script.
let stopping = false
/** @type {import('node:child_process').ChildProcess} */
let worker
/** The worker, started (again) by /worker on the control port: a journey stops it, asks for a brief and brings it back. */
function startWorker() {
  worker = spawn(process.execPath, ['src/worker.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: process.env,
    stdio: 'inherit',
  })
  const mine = worker
  mine.on('exit', (code, signal) => {
    if (!stopping && !mine.stoppedOnPurpose) console.error(`e2e-server.js: the worker exited (${code ?? signal}).`)
  })
}
startWorker()

// Playwright stops this process when the run ends; take mongod down with it.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    stopping = true
    worker.kill()
    await mongod.stop()
    process.exit(0)
  })
}

await import('../src/server.js')

// Small volumes: the spec only signs in.
const { seedDemo } = await import('../src/services/demoSeedService.js')
await seedDemo({ counts: { leads: 8, companies: 4, contacts: 6, deals: 6, activities: 6, notes: 4 } })

// The control port: lets a spec plant a reset token the way the backend tests do (hash stored, raw token returned,
// via tests/factories.js), so no test ever reads the dev-only reset-link log. It exists only in this script, is not
// part of the app, and listens on loopback only.
//   POST /reset-token { "email": "…" } → 200 { "token": "<raw>" } | 404
//   POST /worker { "action": "stop" | "start" } → 200 { "running": boolean } (the lead-brief worker, for the journey where it is down)
//   POST /issue-invite { "ownerEmail": "…", "email": "…", "role"?: "member" } → 200 { "token": "<raw>" } | 404
//     a known token for an invite the owner made in the UI (the mail carries the real one; no spec reads a mailbox)
//   POST /seed-member { "ownerEmail": "…", "name"?: "…", "role"?: "member" | "manager" } → 200 { "email", "name" } | 404
//     adds a member to that user's org straight in the database (a second member needs an invite link otherwise, and
//     with email on the API doesn't return one). The member can log in with the password `password123`.
const { createUserWithPassword, issueInvite, issueResetToken } = await import('../tests/factories.js')
const { default: User } = await import('../src/models/User.js')

const CONTROL_PORT = Number(process.env.E2E_CONTROL_PORT ?? 5056)

const control = http.createServer(async (req, res) => {
  const reply = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  try {
    if (
      req.method !== 'POST' ||
      !['/reset-token', '/seed-member', '/worker', '/issue-invite'].includes(req.url ?? '')
    ) {
      return reply(404, { error: 'not found' })
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    if (req.url === '/worker') {
      const running = () => worker.exitCode === null && worker.signalCode === null
      if (body.action === 'stop' && running()) {
        worker.stoppedOnPurpose = true
        const gone = new Promise((resolve) => worker.once('exit', resolve))
        worker.kill()
        await gone
      } else if (body.action === 'start' && !running()) startWorker()
      return reply(200, { running: running() })
    }
    if (req.url === '/issue-invite') {
      const owner = await User.findOne({ email: body.ownerEmail })
      if (!owner) return reply(404, { error: 'no such user' })
      return reply(200, { token: await issueInvite(owner.orgId, { email: body.email, role: body.role ?? 'member' }) })
    }
    if (req.url === '/seed-member') {
      const owner = await User.findOne({ email: body.ownerEmail })
      if (!owner) return reply(404, { error: 'no such user' })
      const { user } = await createUserWithPassword({ _id: owner.orgId }, { role: body.role ?? 'member' })
      if (body.name) await User.updateOne({ _id: user._id }, { name: body.name })
      return reply(200, { email: user.email, name: body.name ?? user.name })
    }
    const user = await User.findOne({ email: body.email })
    if (!user) return reply(404, { error: 'no such user' })
    reply(200, { token: await issueResetToken(user._id) })
  } catch (err) {
    reply(500, { error: String(err) })
  }
})
control.listen(CONTROL_PORT, '127.0.0.1')
