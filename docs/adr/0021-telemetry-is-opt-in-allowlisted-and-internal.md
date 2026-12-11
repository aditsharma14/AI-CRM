# ADR 0021: Telemetry is opt-in, allowlisted at the exporter, and internal

**Status:** Accepted · **Date:** 2026-12-11

## Context

Phase 6 needs one trace from an HTTP request through the queued job to the AI service, RED metrics per route, queue and
AI metrics, and SLOs with burn-rate alerts. The risk is that telemetry becomes a second copy of what the privacy rules
keep out of logs: auto-instrumentation records URLs with their query string (`?q=` holds search terms, which hold
emails), MongoDB statements, headers and exception messages. Metrics add a second risk: a label built from a URL or an
id is both a leak and an unbounded series count.

## Decision

- **OpenTelemetry in all three processes, off unless `OTEL_ENABLED=true`.** The SDK starts through
  `node --import ./src/telemetry/register.js` (`backend/src/telemetry/register.js`), before Express or the MongoDB
  driver is loaded, because the HTTP, Express, MongoDB and fetch instrumentations patch a package as it loads. The
  entry deliberately does not import `config/index.js` (that loads mongoose). FastAPI and httpx (Qdrant and Ollama
  calls) are instrumented in `AI/app/telemetry.py::setup_tracing`. Sampling is `OTEL_TRACES_SAMPLER_ARG`, parent-based, so a
  request and its job are never half sampled. Tests run with tracing off.
- **The allowlist is enforced by a wrapping exporter, not a SpanProcessor**: a processor sees only a read-only span once it
  has ended and cannot remove attributes. `backend/src/telemetry/sanitize.js::sanitizingExporter` and
  `AI/app/telemetry.py::SanitizingExporter` pass on a copy of each span with only allowlisted attribute keys (and our own
  `nimbus.*`), URLs without query, fragment, credentials or token-looking segments, events reduced to an exception type,
  no link attributes and no status message. `db.statement` is not on the list. The collector repeats the rule with its
  `transform` processor (`observability/otel-collector.yml`) as a second layer.
- **One trace through the queue**: the queuing request's W3C `traceparent` is stored on the job
  (`backend/src/models/AiJob.js`, `RagIndexJob.js`), the worker's job span resumes it
  (`backend/src/services/aiJobService.js::runJob`), and the call to the AI service carries it, so FastAPI's spans join the
  trace. The chat stream is one span with `nimbus.ttft_ms` (`backend/src/services/chatService.js::startChat`).
- **Org identity is a 12-character hash** (`backend/src/telemetry/tracing.js::orgLabel`) in spans, and absent from
  metrics. Metric labels are route templates, statuses, outcomes and fixed words, never a URL or an id.
- **`/metrics` is a listener of its own** (api 9464, worker 9465, AI 9466; `METRICS_PORT`, `WORKER_METRICS_PORT`,
  `AI_METRICS_PORT`, 0 = off). Compose publishes none of them, nginx answers `/metrics` with 404 and proxies to none, and the
  Express app has no such route.
- **The stack is a compose profile** (`observability`): collector, Jaeger, Prometheus, Grafana. The default stack and the
  CI `docker` job do not start it. Only Grafana is published, on loopback, and it refuses to start without a
  `GRAFANA_ADMIN_PASSWORD` of 12 or more characters; anonymous access and sign-up are off.
- **Alerts are SLO burn rates** (`docs/slo.md`), in `observability/prometheus/rules.yml`, unit-tested with promtool in CI.

## Alternatives rejected

- **A SpanProcessor that deletes attributes.** Cannot work on an ended span.
- **Trust the instrumentations' own options** (`enhancedDatabaseReporting`, URL redaction hooks). They differ per package and
  per version; an allowlist fails closed when a package adds an attribute.
- **`/metrics` on the API port behind a token.** One nginx misconfiguration or one missing guard exposes it; a separate
  port that is never published has no route to forget.
- **prom-client on the OTel metrics SDK only.** Metrics are scraped, not pushed, and the labels need to stay under our
  control; the OTel SDK is used for traces only. (`@prometheus-io/client` replaces the deprecated `prom-client`.)
- **Tempo instead of Jaeger.** Needs object-storage configuration for no gain at this scale.

## Consequences

- A new instrumentation's attributes are silently dropped until someone adds them to the allowlist: safe, and the
  leak test shows what a span carries.
- The api, the worker and the AI service each carry a copy of the allowlist (Node and Python), and the collector a third;
  `backend/tests/telemetry-process.test.js` and `AI/tests/test_telemetry.py` each check the whole path in their language.
- Sampling below 1.0 keeps cost down; the measured overhead is in [bench/tracing.md](../../bench/tracing.md).
- Burn-rate alerts need a long history (3 days) to be meaningful; a fresh stack only warns on fast burns.

## Proof

- `backend/tests/telemetry-process.test.js::"emits a real HTTP server span with the route template"`
- `backend/tests/telemetry-process.test.js::"no span carries an email, phone, token, cookie, password or record text"`
- `backend/tests/telemetry-process.test.js::"the public port does not serve metrics, under any prefix"`
- `backend/tests/telemetry-job-trace.test.js::"stores the request trace on the job; the worker span is its child; the AI call carries the same trace"`
- `backend/tests/telemetry-metrics.test.js::"nginx answers /metrics itself with a 404 and never proxies a metrics port"`
- `backend/tests/observability-config.test.js::"publishes no metrics port anywhere; only grafana publishes anything new, on loopback"`
- `AI/tests/test_telemetry.py::test_no_sensitive_data_in_spans_with_all_instrumentation_on`
