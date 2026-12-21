// @ts-check
// Validates required env vars at boot; exports env and connectDB().
import 'dotenv/config'

import { tmpdir } from 'node:os'
import { join } from 'node:path'

import mongoose from 'mongoose'

import { ttlToMs } from '../utils/duration.js'
import { assertEmailReadyForProduction } from './email.js'
import { resolveJwtSecret } from './jwtSecret.js'

// AI_SERVICE_URL joins this list with the AI proxy (S2.2).
const REQUIRED = ['MONGO_URI', 'CLIENT_ORIGIN']

const missing = REQUIRED.filter((key) => !process.env[key])
if (missing.length) {
  // Fail fast at boot — a misconfigured deploy should never take its first
  // request before dying.
  throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
}

// How many proxy hops of X-Forwarded-For to believe. 0 (the default) for `npm run dev`, where nothing sits in front
// of the API; 1 in docker compose (the client's nginx), so req.ip is the visitor.
/**
 * @param {string | undefined} raw
 * @returns {number}
 */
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
/**
 * @param {string | undefined} raw
 * @returns {number}
 */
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
/**
 * @param {string} name
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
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
/**
 * @param {string} name
 * @param {string | undefined} raw
 * @param {number} fallback
 * @returns {number}
 */
function parseRatio(name, raw, fallback) {
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || n > 1)
    throw new Error(`${name} must be a number from 0 to 1, got ${JSON.stringify(raw)}.`)
  return n
}

// A TCP port for the internal /metrics listener; 0 turns it off.
/**
 * @param {string} name
 * @param {string | undefined} raw
 * @param {number} fallback
 * @returns {number}
 */
function parsePort(name, raw, fallback) {
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0 || n > 65535)
    throw new Error(`${name} must be a port from 0 to 65535, got ${JSON.stringify(raw)}.`)
  return n
}

/**
 * @param {string} name
 * @param {string | undefined} raw
 * @returns {boolean}
 */
function parseBoolean(name, raw) {
  if (raw === undefined || raw === '') return false
  if (raw !== 'true' && raw !== 'false')
    throw new Error(`${name} must be "true" or "false", got ${JSON.stringify(raw)}.`)
  return raw === 'true'
}

const DEV_LOGIN_THROTTLE_KEY = 'dev-only-login-throttle-key'
// 32 bytes as 64 hex characters; the error never includes the key. A key id travels with every secret it encrypts, so a
// new key can be introduced while the old one (WEBHOOK_SECRET_KEY_PREVIOUS) still opens what it sealed.
// Development and tests only: a fixed key, so a fresh checkout works. Production refuses to start without its own.
const DEV_WEBHOOK_KEY = '00'.repeat(32)
/**
 * @param {string} name
 * @param {string | undefined} raw
 * @returns {Buffer | null}
 */
function parseKey(name, raw) {
  if (raw === undefined || raw === '') return null
  const key = Buffer.from(raw, 'hex')
  if (raw.length !== 64 || key.length !== 32) throw new Error(`${name} must be 64 hexadecimal characters (32 bytes).`)
  return key
}
/**
 * @param {string} name
 * @param {string | undefined} raw
 * @param {string} fallback
 * @returns {string}
 */
function parseKeyId(name, raw, fallback) {
  const id = raw || fallback
  if (id.length > 16 || [...id].some((c) => !'abcdefghijklmnopqrstuvwxyz0123456789-_'.includes(c))) {
    throw new Error(`${name} must be 1 to 16 characters of a-z, 0-9, - or _.`)
  }
  return id
}
/**
 * @param {string} name
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function parseCount(name, raw, fallback, min, max) {
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`)
  return n
}

// Refuses a short or published secret outside tests; development with none gets a random one (config/jwtSecret.js).
const jwt = resolveJwtSecret(process.env.NODE_ENV || 'development', process.env.JWT_ACCESS_SECRET)

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  // REQUIRED above has already refused a missing one.
  mongoUri: /** @type {string} */ (process.env.MONGO_URI),
  jwtAccessSecret: jwt.secret,
  // True when development had none set and made one up: sessions end on restart, and a second api process would not accept the first's tokens.
  jwtSecretGenerated: jwt.generated,
  // Keys the login throttle's account hash (loginThrottleService.js). Its own secret, so the key that signs tokens is
  // used for nothing else; rotating it only resets the 15-minute counters.
  loginThrottleKey: process.env.LOGIN_THROTTLE_KEY || DEV_LOGIN_THROTTLE_KEY,
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL || '15m',
  refreshTokenTtl: process.env.REFRESH_TOKEN_TTL || '7d',
  clientOrigin: process.env.CLIENT_ORIGIN,
  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000,
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX) || 100,
  rateLimitMaxTracked: Number(process.env.RATE_LIMIT_MAX_TRACKED) || 10_000,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  emailEnabled: parseBoolean('EMAIL_ENABLED', process.env.EMAIL_ENABLED),
  // The AI lead brief (docs/ai.md). Off unless AI_ENABLED=true; then the internal service's URL and shared token.
  aiEnabled: parseBoolean('AI_ENABLED', process.env.AI_ENABLED),
  // The public demo (docs/adr/0032): organisations flagged `isDemo` are read-only where it matters, with stricter limits.
  // Read per request (tests flip it), so nothing may copy these at import time.
  demoMode: parseBoolean('DEMO_MODE', process.env.DEMO_MODE),
  demoRateLimitMax: parseCount('DEMO_RATE_LIMIT_MAX', process.env.DEMO_RATE_LIMIT_MAX, 40, 1, 100_000),
  demoChatUserPerHour: parseCount('DEMO_CHAT_USER_PER_HOUR', process.env.DEMO_CHAT_USER_PER_HOUR, 10, 1, 1000),
  demoChatOrgPerHour: parseCount('DEMO_CHAT_ORG_PER_HOUR', process.env.DEMO_CHAT_ORG_PER_HOUR, 40, 1, 10_000),
  demoBriefOrgPerHour: parseCount('DEMO_BRIEF_ORG_PER_HOUR', process.env.DEMO_BRIEF_ORG_PER_HOUR, 8, 1, 1000),
  // The worker's nightly reset of the demo data, at 03:00 India time (21:30 UTC the day before). Only with DEMO_MODE.
  demoNightlyReset: parseBoolean('DEMO_NIGHTLY_RESET', process.env.DEMO_NIGHTLY_RESET ?? 'true'),
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://localhost:8000',
  aiInternalToken: process.env.AI_INTERNAL_TOKEN,
  // What the AI service gets per brief (it uses the same value); Express gives up a little later.
  aiTimeoutMs: parseTimeoutMs(process.env.AI_TIMEOUT_MS),
  aiJobLeaseMs: parseMs('AI_JOB_LEASE_MS', process.env.AI_JOB_LEASE_MS, 30_000, 1000, 600_000),
  // The chat agent (docs/adr/0025): the AI service plans, Express runs the tools as the user. Off unless AGENT_ENABLED=true
  // (and AI_ENABLED); then the chat tries tools first and falls back to retrieval-only answers.
  agentEnabled: parseBoolean('AGENT_ENABLED', process.env.AGENT_ENABLED),
  agentMaxSteps: parseCount('AGENT_MAX_STEPS', process.env.AGENT_MAX_STEPS, 5, 1, 10),
  agentTokenBudget: parseCount('AGENT_TOKEN_BUDGET', process.env.AGENT_TOKEN_BUDGET, 12_000, 500, 200_000),
  agentTurnTimeoutMs: parseMs('AGENT_TURN_TIMEOUT_MS', process.env.AGENT_TURN_TIMEOUT_MS, 60_000, 2000, 600_000),
  // A proposed change that is not confirmed in this time expires (410).
  agentActionTtlMs: parseMs('AGENT_ACTION_TTL_MS', process.env.AGENT_ACTION_TTL_MS, 900_000, 1000, 86_400_000),
  // Lead scoring: writes within this window share one scoring job; the batch re-scores leads older than the interval.
  scoreDebounceMs: parseMs('SCORE_DEBOUNCE_MS', process.env.SCORE_DEBOUNCE_MS, 30_000, 0, 3_600_000),
  scoreBatchIntervalMs: parseMs(
    'SCORE_BATCH_INTERVAL_MS',
    process.env.SCORE_BATCH_INTERVAL_MS,
    86_400_000,
    0,
    604_800_000,
  ),
  aiWorkerPollMs: parseMs('AI_WORKER_POLL_MS', process.env.AI_WORKER_POLL_MS, 500, 20, 60_000),
  // Touched by the worker on every tick; scripts/worker-health.js (the compose healthcheck) judges it by age.
  workerHeartbeatFile: process.env.WORKER_HEARTBEAT_FILE || join(tmpdir(), 'nimbus-worker-heartbeat'),
  // Observability (docs/observability.md in DESIGN.md): traces are off unless OTEL_ENABLED=true; /metrics is a
  // listener of its own, never the public port. The hosts default to loopback; compose sets 0.0.0.0 (no host port).
  otelEnabled: parseBoolean('OTEL_ENABLED', process.env.OTEL_ENABLED),
  otelEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318',
  otelSampleRatio: parseRatio('OTEL_TRACES_SAMPLER_ARG', process.env.OTEL_TRACES_SAMPLER_ARG, 0.1),
  metricsHost: process.env.METRICS_HOST || '127.0.0.1',
  metricsPort: parsePort('METRICS_PORT', process.env.METRICS_PORT, 9464),
  workerMetricsPort: parsePort('WORKER_METRICS_PORT', process.env.WORKER_METRICS_PORT, 9465),
  // Webhooks (docs/adr/0023): secrets are sealed with AES-256-GCM under this key; the relay's limits.
  webhookKey: {
    id: parseKeyId('WEBHOOK_SECRET_KEY_ID', process.env.WEBHOOK_SECRET_KEY_ID, 'k1'),
    key: parseKey('WEBHOOK_SECRET_KEY', process.env.WEBHOOK_SECRET_KEY) ?? Buffer.from(DEV_WEBHOOK_KEY, 'hex'),
  },
  webhookPreviousKey: parseKey('WEBHOOK_SECRET_KEY_PREVIOUS', process.env.WEBHOOK_SECRET_KEY_PREVIOUS)
    ? {
        id: parseKeyId('WEBHOOK_SECRET_KEY_PREVIOUS_ID', process.env.WEBHOOK_SECRET_KEY_PREVIOUS_ID, 'k0'),
        key: /** @type {Buffer} */ (parseKey('WEBHOOK_SECRET_KEY_PREVIOUS', process.env.WEBHOOK_SECRET_KEY_PREVIOUS)),
      }
    : null,
  // Development only (refused in production): let webhooks reach loopback and private addresses.
  webhookAllowPrivate: parseBoolean('WEBHOOK_ALLOW_PRIVATE', process.env.WEBHOOK_ALLOW_PRIVATE),
  webhookMaxAttempts: parseCount('WEBHOOK_MAX_ATTEMPTS', process.env.WEBHOOK_MAX_ATTEMPTS, 6, 1, 20),
  webhookDisableAfter: parseCount('WEBHOOK_DISABLE_AFTER', process.env.WEBHOOK_DISABLE_AFTER, 10, 1, 1000),
  webhookTimeoutMs: parseMs('WEBHOOK_TIMEOUT_MS', process.env.WEBHOOK_TIMEOUT_MS, 10_000, 500, 60_000),
  webhookBackoffBaseMs: parseMs('WEBHOOK_BACKOFF_BASE_MS', process.env.WEBHOOK_BACKOFF_BASE_MS, 30_000, 10, 3_600_000),
  // Silent under the test runner: the role matrix makes hundreds of requests per file.
  logLevel: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
}

// Same fail-fast rule for a lifetime the cookie code couldn't read.
ttlToMs(env.refreshTokenTtl)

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

if (env.nodeEnv === 'production') {
  if (!process.env.WEBHOOK_SECRET_KEY) throw new Error('WEBHOOK_SECRET_KEY is required when NODE_ENV=production.')
  if (env.webhookAllowPrivate) throw new Error('WEBHOOK_ALLOW_PRIVATE must not be set when NODE_ENV=production.')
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

// Fail at boot, not at the first email, when the mail settings are wrong (docs/adr/0035).
assertEmailReadyForProduction(process.env, env)

/**
 * How the client treats a database that is slow or hung rather than gone (audit N4-02): a read or write that gets no answer
 * fails after `socketTimeoutMS`, and the retry the driver makes opens a connection that must answer within `connectTimeoutMS`
 * (with the defaults the first request waited 45 s); the server stops a query after `maxTimeMS`, a second before the socket gives up.
 */
export const mongoClientOptions = { serverSelectionTimeoutMS: 3000, connectTimeoutMS: 3000, socketTimeoutMS: 5000 }
export const QUERY_MAX_TIME_MS = 4000

export async function connectDB() {
  mongoose.set('strictQuery', true)
  // Fail fast when the database is gone (drilled 2026-12-20): the defaults waited 10 s to fail a write and a read never answered.
  mongoose.set('bufferTimeoutMS', 3000)
  mongoose.set('maxTimeMS', QUERY_MAX_TIME_MS)
  await mongoose.connect(env.mongoUri, mongoClientOptions)
  return mongoose.connection
}
