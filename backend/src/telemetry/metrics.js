// @ts-check
// Prometheus metrics for the api and the worker. Every label is a closed set (a route template, a status, a fixed
// word): never a URL, an id, an email or any text from a request. tests/telemetry-leaks.test.js fails if one isn't.
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client'

export const registry = new Registry()
collectDefaultMetrics({ register: registry })

const SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120]

export const httpRequests = new Counter({
  name: 'http_requests_total',
  help: 'Requests by method, route template and status.',
  labelNames: ['method', 'route', 'status'],
  registers: [registry],
})
export const httpDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'Request duration by method, route template and status class.',
  labelNames: ['method', 'route', 'status'],
  buckets: SECONDS,
  registers: [registry],
})
export const aiJobsQueued = new Gauge({
  name: 'ai_jobs_queued',
  help: 'Jobs waiting for a worker, by queue.',
  labelNames: ['queue'],
  registers: [registry],
})
export const aiJobOldestAge = new Gauge({
  name: 'ai_job_oldest_queued_age_seconds',
  help: 'Age of the oldest waiting job, by queue (0 when none).',
  labelNames: ['queue'],
  registers: [registry],
})
export const aiJobDuration = new Histogram({
  name: 'ai_job_duration_seconds',
  help: 'Time from queued to finished, by outcome.',
  labelNames: ['outcome'],
  buckets: SECONDS,
  registers: [registry],
})
export const aiJobLeaseExpiries = new Counter({
  name: 'ai_job_lease_expiries_total',
  help: 'Jobs whose worker lost the lease (lost) or died twice and were failed (reaped).',
  labelNames: ['kind'],
  registers: [registry],
})
export const aiCallDuration = new Histogram({
  name: 'ai_call_duration_seconds',
  help: 'Express-side calls to the AI service, by operation and outcome.',
  labelNames: ['operation', 'outcome'],
  buckets: SECONDS,
  registers: [registry],
})
export const chatFirstToken = new Histogram({
  name: 'chat_first_token_seconds',
  help: 'Chat: request received to the first answer token sent to the browser.',
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30],
  registers: [registry],
})
export const chatAnswers = new Counter({
  name: 'chat_answers_total',
  help: 'Chat answers by end state (done, aborted, error) and whether the assistant refused.',
  labelNames: ['status', 'refused'],
  registers: [registry],
})
export const loginThrottled = new Counter({
  name: 'login_throttled_total',
  help: 'Logins answered 429 LOGIN_RATE_LIMITED.',
  registers: [registry],
})
export const stageDrift = new Counter({
  name: 'deal_stage_counter_drift_total',
  help: 'Negative deal stage counters seen on read (run scripts/reconcile-stage-totals.js --apply).',
  registers: [registry],
})
export const outboxRelayed = new Counter({
  name: 'outbox_events_relayed_total',
  help: 'Outbox events the relay turned into deliveries (or none, when nothing subscribed).',
  registers: [registry],
})
export const outboxUnrelayed = new Gauge({
  name: 'outbox_unrelayed_events',
  help: 'Outbox events not relayed yet.',
  registers: [registry],
})
export const outboxOldestAge = new Gauge({
  name: 'outbox_oldest_unrelayed_age_seconds',
  help: 'Age of the oldest event not relayed yet (0 when none).',
  registers: [registry],
})
export const webhookDeliveries = new Counter({
  name: 'webhook_deliveries_total',
  help: 'Webhook delivery attempts by outcome: delivered, retry (will try again), dead (gave up), lost (lease lost).',
  labelNames: ['outcome'],
  registers: [registry],
})
export const webhookDuration = new Histogram({
  name: 'webhook_delivery_duration_seconds',
  help: 'One delivery attempt, request sent to answer, by outcome.',
  labelNames: ['outcome'],
  buckets: SECONDS,
  registers: [registry],
})
export const webhookEndpointsDisabled = new Counter({
  name: 'webhook_endpoints_disabled_total',
  help: 'Endpoints switched off after too many failures in a row.',
  registers: [registry],
})
export const webhookDeliveriesQueued = new Gauge({
  name: 'webhook_deliveries_queued',
  help: 'Deliveries waiting to be sent (queued, including those waiting to retry).',
  registers: [registry],
})
export const webhookDeadDeliveries = new Gauge({
  name: 'webhook_dead_deliveries',
  help: 'Dead-lettered deliveries waiting to be redelivered or purged.',
  registers: [registry],
})
export const rateLimitFailOpen = new Counter({
  name: 'api_rate_limit_fail_open_total',
  help: 'Requests let through because the rate limiter could not reach MongoDB.',
  registers: [registry],
})
