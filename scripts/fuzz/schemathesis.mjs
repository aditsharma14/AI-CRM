#!/usr/bin/env node
// Fuzzes the API from docs/openapi.json with Schemathesis, authenticated as a seeded owner, against the LOCAL bench database
// only (writes and deletes are part of the point). Checks: not_a_server_error (no 5xx) and response_schema_conformance (every
// answer, success or error, matches the envelope the spec promises). Starts and stops its own API.
//   node scripts/bench/seed.mjs                  (once; BENCH_USERS=500 is fine)
//   SCHEMATHESIS_BIN=<path to schemathesis> BENCH_MONGO_URI=... node scripts/fuzz/schemathesis.mjs [max-examples] [extra schemathesis args]
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'

import { assertBenchUri, BENCH_EMAIL, BENCH_PASSWORD, BENCH_URI } from '../bench/seed.mjs'

assertBenchUri(BENCH_URI)
const BIN = process.env.SCHEMATHESIS_BIN ?? 'schemathesis'
const maxExamples = process.argv[2] ?? '25'
const PORT = 5098
const root = new URL('../../', import.meta.url)
const api = spawn(process.execPath, ['src/server.js'], {
  cwd: new URL('backend/', root),
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(PORT),
    MONGO_URI: BENCH_URI,
    JWT_ACCESS_SECRET: randomBytes(24).toString('hex'),
    CLIENT_ORIGIN: 'http://localhost:5173',
    ACCESS_TOKEN_TTL: '12h',
    RATE_LIMIT_MAX: '1000000000',
    LOG_LEVEL: 'warn',
    AI_ENABLED: 'false',
  },
})
const stop = () => api.kill()
process.on('exit', stop)
const base = `http://127.0.0.1:${PORT}`
for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${base}/health`)).ok) break
  } catch {
    // not up yet
  }
  if (i > 100) throw new Error('the API did not start')
  await new Promise((r) => setTimeout(r, 200))
}
const login = await fetch(`${base}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: BENCH_EMAIL, password: BENCH_PASSWORD }),
})
const token = (await login.json()).data.accessToken
const result = spawnSync(
  BIN,
  [
    'run',
    new URL('docs/openapi.json', root).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    '--url',
    base,
    '--checks',
    'not_a_server_error,response_schema_conformance',
    '--header',
    `Authorization: Bearer ${token}`,
    '--max-examples',
    maxExamples,
    '--workers',
    '1',
    // With AI off these two answer 503 AI_UNAVAILABLE on purpose (CLAUDE.md §3); the AI-down behaviour is in the chaos tests.
    '--exclude-path-regex',
    '^/api/v1/ai/(chat|leads/\\{id\\}/brief)$',
    ...process.argv.slice(3),
  ],
  { stdio: 'inherit' },
)
stop()
process.exit(result.status ?? 1)
