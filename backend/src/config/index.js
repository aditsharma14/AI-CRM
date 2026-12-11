// Validates required env vars at boot; exports env and connectDB().
import 'dotenv/config'

import { tmpdir } from 'node:os'
import { join } from 'node:path'

import mongoose from 'mongoose'

import { ttlToMs } from '../utils/duration.js'

// AI_SERVICE_URL joins this list with the AI proxy (S2.2).
const REQUIRED = ['MONGO_URI', 'JWT_ACCESS_SECRET', 'CLIENT_ORIGIN']

const missing = REQUIRED.filter((key) => !process.env[key])
if (missing.length) {
  // Fail fast at boot — a misconfigured deploy should never take its first
  // request before dying.
  throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
}

// How many proxy hops of X-Forwarded-For to believe. 0 (the default) for `npm run dev`, where nothing sits in front
// of the API; 1 in docker compose (the client's nginx), so req.ip is the visitor.
function parseTrustProxy(raw) {
  if (raw === undefined || raw === '') return 0
  if (!/^\d+$/.test(raw) || Number(raw) > 10) {
    throw new Error(`TRUST_PROXY must be a hop count from 0 to 10, got ${JSON.stringify(raw)}.`)
  }
  return Number(raw)
}

// No email provider until S2.6. While off, the frontend hides password reset and an invite's link goes back to
// the admin who created it (orgAdminService.inviteMember).
// A local model on a CPU is slow: 1 s to 5 min, default 90 s (llama3.2:3b's measured p95 is 52,277 ms; docs/ai.md).
function parseTimeoutMs(raw) {
  if (raw === undefined || raw === '') return 90_000
  const ms = Number(raw)
  if (!Number.isInteger(ms) || ms < 1000 || ms > 300_000) {
    throw new Error(
      `AI_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 300000, got ${JSON.stringify(raw)}.`,
    )
  }
  return ms
}

// The lead-brief worker (src/worker.js): how long a claimed job is held before another worker may take it over (a
// heartbeat renews it while the call runs), and how long an idle worker waits before looking again.
function parseMs(name, raw, fallback, min, max) {
  if (raw === undefined || raw === '') return fallback
  const ms = Number(raw)
  if (!Number.isInteger(ms) || ms < min || ms > max) {
    throw new Error(`${name} must be a whole number of milliseconds from ${min} to ${max}, got ${JSON.stringify(raw)}.`)
  }
  return ms
}

// OTEL_TRACES_SAMPLER_ARG: the share of new traces kept (1 = all, 0.1 = one in ten); a trace that arrives with a
// sampled parent is kept whatever this says, so a request and its job stay in one trace.
function parseRatio(name, raw, fallback) {
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || n > 1)
    throw new Error(`${name} must be a number from 0 to 1, got ${JSON.stringify(raw)}.`)
  return n
}

// A TCP port for the internal /metrics listener; 0 turns it off.
function parsePort(name, raw, fallback) {
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0 || n > 65535)
    throw new Error(`${name} must be a port from 0 to 65535, got ${JSON.stringify(raw)}.`)
  return n
}

function parseBoolean(name, raw) {
  if (raw === undefined || raw === '') return false
  if (raw !== 'true' && raw !== 'false')
    throw new Error(`${name} must be "true" or "false", got ${JSON.stringify(raw)}.`)
  return raw === 'true'
}

const DEV_LOGIN_THROTTLE_KEY = 'dev-only-login-throttle-key'

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGO_URI,
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET,
  // Keys the login throttle's account hash (loginThrottleService.js). Its own secret, so the key that signs tokens is
  // used for nothing else; rotating it only resets the 15-minute counters.
  loginThrottleKey: process.env.LOGIN_THROTTLE_KEY || DEV_LOGIN_THROTTLE_KEY,
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL || '15m',
  refreshTokenTtl: process.env.REFRESH_TOKEN_TTL || '7d',
  clientOrigin: process.env.CLIENT_ORIGIN,
  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000,
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX) || 100,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  emailEnabled: parseBoolean('EMAIL_ENABLED', process.env.EMAIL_ENABLED),
  // The AI lead brief (docs/ai.md). Off unless AI_ENABLED=true; then the internal service's URL and shared token.
  aiEnabled: parseBoolean('AI_ENABLED', process.env.AI_ENABLED),
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://localhost:8000',
  aiInternalToken: process.env.AI_INTERNAL_TOKEN,
  // What the AI service gets per brief (it uses the same value); Express gives up a little later.
  aiTimeoutMs: parseTimeoutMs(process.env.AI_TIMEOUT_MS),
  aiJobLeaseMs: parseMs('AI_JOB_LEASE_MS', process.env.AI_JOB_LEASE_MS, 30_000, 1000, 600_000),
  aiWorkerPollMs: parseMs('AI_WORKER_POLL_MS', process.env.AI_WORKER_POLL_MS, 500, 20, 60_000),
  // Touched by the worker on every tick; scripts/worker-health.js (the compose healthcheck) judges it by age.
  workerHeartbeatFile: process.env.WORKER_HEARTBEAT_FILE || join(tmpdir(), 'nimbus-worker-heartbeat'),
  // Observability (docs/observability.md in DESIGN.md): traces are off unless OTEL_ENABLED=true; /metrics is a
  // listener of its own, never the public port. The hosts default to loopback; compose sets 0.0.0.0 (no host port).
  otelEnabled: parseBoolean('OTEL_ENABLED', process.env.OTEL_ENABLED),
  otelEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318',
  otelSampleRatio: parseRatio('OTEL_TRACES_SAMPLER_ARG', process.env.OTEL_TRACES_SAMPLER_ARG, 1),
  metricsHost: process.env.METRICS_HOST || '127.0.0.1',
  metricsPort: parsePort('METRICS_PORT', process.env.METRICS_PORT, 9464),
  workerMetricsPort: parsePort('WORKER_METRICS_PORT', process.env.WORKER_METRICS_PORT, 9465),
  // Silent under the test runner: the role matrix makes hundreds of requests per file.
  logLevel: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
}

// Same fail-fast rule for a lifetime the cookie code couldn't read.
ttlToMs(env.refreshTokenTtl)

// The placeholders in .env.example and docker-compose.yml are fine for development, never for production:
// anyone who has read the repo could sign tokens. (The error never includes the secret.)
const PLACEHOLDER_SECRETS = ['change-me-access-secret', 'dev-only-compose-secret-change-me']
if (env.nodeEnv === 'production') {
  const secret = env.jwtAccessSecret ?? ''
  if (secret.length < 32 || PLACEHOLDER_SECRETS.includes(secret)) {
    throw new Error(
      'JWT_ACCESS_SECRET must be at least 32 characters, and not a placeholder, when NODE_ENV=production.',
    )
  }
}

// The throttle key follows the same rule, and must differ from the JWT secret (one secret, one purpose). Production
// has no default: an unset or placeholder key is refused. (The error never includes the key.)
const PLACEHOLDER_THROTTLE_KEYS = ['change-me-throttle-key', 'dev-only-compose-throttle-key-change-me']
if (env.nodeEnv === 'production') {
  const key = process.env.LOGIN_THROTTLE_KEY ?? ''
  if (key.length < 32 || PLACEHOLDER_THROTTLE_KEYS.includes(key) || key === env.jwtAccessSecret) {
    throw new Error(
      'LOGIN_THROTTLE_KEY must be at least 32 characters, not a placeholder, and not the JWT_ACCESS_SECRET, when NODE_ENV=production.',
    )
  }
}

// With AI on, Express must authenticate to the AI service. The token is required whenever AI_ENABLED=true, and in
// production a known placeholder is refused like a weak JWT secret. (The error never includes the token.)
const PLACEHOLDER_AI_TOKENS = ['dev-only-internal-token-change-me', 'dev-only-compose-ai-token-change-me']
if (env.aiEnabled) {
  const token = env.aiInternalToken ?? ''
  if (token.length < 16)
    throw new Error('AI_ENABLED=true needs AI_INTERNAL_TOKEN (16+ characters, the same as the AI service).')
  if (env.nodeEnv === 'production' && PLACEHOLDER_AI_TOKENS.includes(token)) {
    throw new Error('AI_INTERNAL_TOKEN must not be a placeholder when NODE_ENV=production.')
  }
}

export async function connectDB() {
  mongoose.set('strictQuery', true)
  await mongoose.connect(env.mongoUri)
  return mongoose.connection
}
