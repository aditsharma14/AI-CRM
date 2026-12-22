# Design

How Nimbus CRM fits together, the flows that matter, what the numbers say about its limits, and what it deliberately does
not do. Why each choice was made: [docs/adr/](adr/README.md). Rules for changing it: [CLAUDE.md](../CLAUDE.md). Threats:
[security.md](security.md).

## System context

```mermaid
flowchart LR
    B["Browser<br/>React, Vite build"] -->|"same-origin /api/v1"| N["nginx (client)<br/>:8080"]
    N -->|proxy /api| A["Express API<br/>:5000"]
    A -->|"read, write, queue jobs"| M[("MongoDB 7<br/>replica set")]
    W["Worker<br/>backend/src/worker.js, scaled with --scale worker=N"] -->|"claim, lease, heartbeat"| M
    W -->|"X-Internal-Token, minimal bundle"| S["AI service<br/>FastAPI :8000"]
    S --> P["Provider<br/>fake or Ollama (local)"]
    S -->|"org-filtered search"| Q[("Qdrant<br/>no host port")]
    A -->|"POST /ai/chat, SSE (ADR 0018)"| S
    D["Pages demo<br/>MSW answers in the browser"] -.->|"same shapes, pinned by contracts/"| A
```

- The browser only calls same-origin `/api/v1`; for jobs the worker is the only caller of the AI service, which never
  touches MongoDB ([ADR 0014](adr/0014-ai-service-never-touches-mongodb.md)). The chat is the one request-time call, made by
  the API ([ADR 0018](adr/0018-chat-streams-from-express-to-the-ai-service.md)).
- The stack is the compose file: `client`, `api`, `worker`, `mongo`, `ai`, `qdrant`. Every image of ours runs non-root with a healthcheck (Qdrant too, but only in the production overlay)
  ([ADR 0010](adr/0010-hardening-and-security-scans.md)). There is no hosted backend; the public demo is a static build
  ([ADR 0015](adr/0015-pages-demo-via-msw-and-contracts.md)).
- Code layers: routes (permission, validation, one service call) → services (queries, side effects, audit) → models
  ([CLAUDE.md §7](../CLAUDE.md#7-coding-rules)).

## Data model

Every tenant collection carries a required, indexed `orgId` ([ADR 0001](adr/0001-tenancy-by-orgid.md)). Deals carry their
own currency ([ADR 0009](adr/0009-per-currency-totals-without-conversion.md)).

```mermaid
erDiagram
    ORGANIZATION ||--o{ USER : "has members"
    ORGANIZATION ||--o{ LEAD : owns
    ORGANIZATION ||--o{ CONTACT : owns
    ORGANIZATION ||--o{ COMPANY : owns
    ORGANIZATION ||--o{ DEAL : owns
    ORGANIZATION ||--o{ DEAL_STAGE_TOTAL : "counts per stage and currency"
    ORGANIZATION ||--o{ ACTIVITY_LOG : audits
    ORGANIZATION ||--o{ NOTIFICATION : notifies
    USER ||--o{ LEAD : "ownerId"
    USER ||--o{ DEAL : "ownerId"
    COMPANY ||--o{ LEAD : "companyId"
    COMPANY ||--o{ DEAL : "companyId"
    CONTACT }o--o{ DEAL : "contactIds"
    LEAD ||--o| DEAL : "convertedFromLeadId"
    LEAD ||--o{ AI_BRIEF : "cached brief"
    LEAD ||--o{ AI_JOB : "queued run"
    ORGANIZATION {
        string name
        string currency
        array pipelineStages "key, label, order, closes"
        number pipelineRev "bumped by stage edits and deal moves"
        boolean stageTotalsReady "counters are read when true"
    }
    DEAL {
        string title
        number value
        string currency
        string stageKey
        string status "open, won, lost"
    }
    DEAL_STAGE_TOTAL {
        string stageKey
        string currency
        number count
        number value
    }
    IDEMPOTENCY_RECORD {
        string idemKey "unique per org and user"
        string state "in_progress or done"
    }
    LOGIN_ATTEMPT {
        string counter "account and IP, account, IP"
        date expiresAt "TTL"
    }
    AI_CALL {
        date at "counted for the hourly limits"
    }
```

Activities and notes hang off leads, contacts, companies and deals; `ActivityLog` and `Notification` live in
[Logs.js](../backend/src/models/Logs.js). `IdempotencyRecord`, `LoginAttempt` and `AiCall` are per org or account,
expire by TTL, and are not shown joined.

## Key flows

### Sign in and refresh ([ADR 0007](adr/0007-login-throttle-in-mongodb.md), [ADR 0008](adr/0008-refresh-token-families.md))

```mermaid
sequenceDiagram
    participant C as Browser
    participant A as API
    participant M as MongoDB
    C->>A: POST /auth/login
    A->>M: count attempt on 3 counters (account+IP, account, IP)
    alt over a limit
        A-->>C: 429 LOGIN_RATE_LIMITED + Retry-After
    else under
        A->>A: bcrypt compare (dummy hash for unknown email)
        A->>M: start a refresh family, hashed token
        A-->>C: 15 min access JWT in the body, refresh cookie httpOnly
    end
    C->>A: any call with the access JWT, 401 once it expires
    C->>A: POST /auth/refresh (cookie)
    A->>M: atomically rotate, token joins its family
    alt rotated token replayed within 10 s
        A-->>C: sibling token, same family
    else replayed later
        A->>M: revoke the whole family
        A-->>C: 401
    end
```

### Move a deal on the board ([ADR 0011](adr/0011-deals-board-endpoint.md), [ADR 0012](adr/0012-refuse-stage-removal-with-pipelinerev.md), [ADR 0013](adr/0013-per-stage-counters-with-stagetotalsready.md))

```mermaid
sequenceDiagram
    participant C as Board (optimistic)
    participant A as API
    participant M as MongoDB
    C->>C: move the card at once
    C->>A: PATCH /deals/:id/move-stage + Idempotency-Key
    A->>M: scoped find (org, owner rule), 404 or 403 on a miss
    A->>M: transaction begins
    A->>M: bump Organization.pipelineRev (conflict means 409)
    A->>M: update the deal, adjust DealStageTotal, write the audit entry
    A->>M: commit
    alt committed
        A-->>C: 200 deal
    else lost the race
        A-->>C: 409 CONFLICT
        C->>C: roll the card back, toast, refetch the board
    end
```

### Lead brief job ([ADR 0006](adr/0006-ai-job-queue-with-lease.md), [ADR 0014](adr/0014-ai-service-never-touches-mongodb.md))

The full sequence is in [docs/ai.md](ai.md#the-job-queue). In short: the API checks the cache and the limits, inserts one
`AiJob` (single-flight by `{ orgId, key }`) and answers 202; a worker claims it with a lease, calls the AI service with a
minimal bundle while a heartbeat renews the lease, and saves the validated brief and the job result in one transaction;
the browser polls `GET /ai/jobs/:id`.

### Chat ([ADR 0016](adr/0016-qdrant-search-index-with-mandatory-org-filter.md), [ADR 0017](adr/0017-hybrid-retrieval-with-rerank-and-a-pinned-threshold.md), [ADR 0018](adr/0018-chat-streams-from-express-to-the-ai-service.md))

```mermaid
sequenceDiagram
    participant U as Browser
    participant E as Express
    participant M as MongoDB
    participant W as Worker
    participant A as AI service
    participant Q as Qdrant
    Note over E,Q: indexing (async)
    E->>M: CRM write + RagIndexJob {kind, type, id}, one transaction
    W->>M: claim job, load the record as it is now
    W->>A: POST /v1/index (minimal text, version)
    A->>Q: upsert dense + sparse vectors, orgId payload
    Note over U,Q: a question (streamed)
    U->>E: POST /ai/chat (JWT, ai:use, limits per message)
    E->>M: save question
    E->>A: POST /v1/chat {orgId from token, question, history}
    A->>Q: hybrid search, org filter on both legs, RRF
    A->>A: rerank, threshold, delimited prompt
    A-->>E: SSE tokens, citations, done
    E->>M: re-check citations in the org, save answer
    E-->>U: SSE relayed
```

A write queues at most one waiting job per record; a record that is gone has its vectors deleted. If the browser leaves,
Express aborts the call to the AI service and saves the partial answer as `aborted`.

### Agent turn and lead score ([ADR 0025](adr/0025-agent-plans-in-ai-executes-in-express-and-writes-need-a-confirm.md), [ADR 0027](adr/0027-lead-scoring-a-json-model-a-derived-field-and-no-per-org-serving-yet.md))

A chat message with `AGENT_ENABLED` reserves a step, then loops: Express asks `POST /v1/agent/step` for tool calls,
runs read tools as the user (results are minimal data), and sends the observations back, up to the step, token and
time caps; a write tool stores an `AgentAction` and the stream sends a `proposal` frame. Confirm (`POST
/ai/agent/actions/:id/confirm`) claims it atomically and runs the normal service as the confirming user. Separately, a
lead write queues one debounced score job; the worker sends counts and ages to `POST /v1/score` and stores the answer
on the lead as a derived field (no version, audit, event, index job or new score job).

### Webhooks and CSV import ([ADR 0022](adr/0022-transactional-outbox-and-the-webhook-relay.md), [ADR 0023](adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md), [ADR 0024](adr/0024-csv-import-as-a-batched-job-and-a-streamed-export.md))

A write and its audit entry also write an `OutboxEvent` in one transaction. The worker's relay fans each event out to the
org's subscribed endpoints, posts it signed through the SSRF guard, retries with backoff, and keeps dead letters. An import
is a job the same worker runs in transactional batches of 100 rows through the CRUD services, so each imported record is
audited and emits its own event.

```mermaid
sequenceDiagram
    participant U as User
    participant A as API
    participant M as MongoDB
    participant W as Worker (relay, import)
    participant R as Receiver
    U->>A: write (or import apply)
    A->>M: record + audit entry + OutboxEvent (one transaction)
    W->>M: fan out events to deliveries, claim by lease, per-record order
    W->>R: POST, signed, after the guard resolved a public address
    R-->>W: 2xx (done) or failure (backoff, then dead letter)
```

## Observability

([ADR 0021](adr/0021-telemetry-is-opt-in-allowlisted-and-internal.md); targets and alerts: [slo.md](slo.md).)

```
 browser ─▶ nginx ─▶ api :5000 ──queues AiJob{traceparent}──▶ MongoDB ◀── worker (job span resumes the trace)
                      │ :9464 /metrics (internal)                        │ :9465 /metrics        │ fetch + traceparent
                      │                                                   ▼                      ▼
                      │                                              ai :8000 (FastAPI; Qdrant and Ollama calls = child spans)
                      │                                                   │ :9466 /metrics
        spans (OTLP/HTTP, allowlisted) ─────────────────▶ otel-collector (transform: allowlist again) ─▶ Jaeger
        Prometheus scrapes :9464, :9465 (every replica), :9466 ─▶ rules.yml (burn-rate alerts) ─▶ Grafana (login, 3 dashboards)
```

- **Off unless asked.** `OTEL_ENABLED=true` starts the SDK, through `node --import` so the instrumentations see Express and
  the MongoDB driver as they load. Sampling is `OTEL_TRACES_SAMPLER_ARG`, parent-based. Tests run with it off. What it costs:
  [bench/tracing.md](../bench/tracing.md).
- **One trace per request, through the queue.** The queuing request's `traceparent` is stored on the job; the worker's job span
  is its child; the fetch to the AI service carries it, so FastAPI joins. The chat stream is one span with the time to the
  first token as `nimbus.ttft_ms`. Every pino line carries `trace_id` and `span_id`.
- **What may leave.** An allowlist on the exporter in Node and Python (a span cannot be edited once ended), repeated by the
  collector. No query strings, statements, headers, emails, phones, tokens, prompts, answers or record text; the org is a hash.
  Metric labels are route templates and fixed words. The test that fails if one leaks:
  [telemetry-process.test.js](../backend/tests/telemetry-process.test.js), [test_telemetry.py](../AI/tests/test_telemetry.py).
- **`/metrics` is never public.** Separate ports, published by nothing, answered 404 by nginx and by the app.
- **The stack is a compose profile** (`--profile observability`), so the default stack and the CI `docker` job do not run it.

## Decisions

| Area | Decision | ADR |
|---|---|---|
| Tenancy | `orgId` from the token on every query | [0001](adr/0001-tenancy-by-orgid.md) |
| Authorization | Own records only; 404 across orgs, 403 inside | [0002](adr/0002-ownership-404-vs-403.md) |
| API | One envelope, typed codes | [0003](adr/0003-response-envelope-and-error-codes.md) |
| API | Idempotency keys on five writes | [0004](adr/0004-idempotency-keys.md) |
| Data | Write and audit in one transaction | [0005](adr/0005-write-and-audit-in-one-transaction.md) |
| AI | Job queue with a lease | [0006](adr/0006-ai-job-queue-with-lease.md) |
| Auth | Three-counter login throttle in Mongo | [0007](adr/0007-login-throttle-in-mongodb.md) |
| Auth | Refresh-token families | [0008](adr/0008-refresh-token-families.md) |
| Data | Per-currency totals, no conversion | [0009](adr/0009-per-currency-totals-without-conversion.md) |
| Ops | Hardening and scans (phase 1) | [0010](adr/0010-hardening-and-security-scans.md) |
| UI, API | Board endpoint, optimistic board (phase 2) | [0011](adr/0011-deals-board-endpoint.md) |
| Data | Refuse stage removal with deals, `pipelineRev` (phase 2) | [0012](adr/0012-refuse-stage-removal-with-pipelinerev.md) |
| Data | Per-stage counters, `stageTotalsReady` (phase 2) | [0013](adr/0013-per-stage-counters-with-stagetotalsready.md) |
| AI | The AI service never touches Mongo | [0014](adr/0014-ai-service-never-touches-mongodb.md) |
| Frontend | Pages demo via MSW, pinned by contracts | [0015](adr/0015-pages-demo-via-msw-and-contracts.md) |
| AI, Security | Qdrant search index, org filter in one function (phase 4) | [0016](adr/0016-qdrant-search-index-with-mandatory-org-filter.md) |
| AI | Hybrid retrieval, rerank, pinned "I don't know" threshold (phase 4) | [0017](adr/0017-hybrid-retrieval-with-rerank-and-a-pinned-threshold.md) |
| AI, API | Chat streams from Express; worker still the only caller for jobs (phase 4) | [0018](adr/0018-chat-streams-from-express-to-the-ai-service.md) |
| Ops, Security | Telemetry opt-in, allowlisted at the exporter, internal ports; SLO alerts (phase 6) | [0021](adr/0021-telemetry-is-opt-in-allowlisted-and-internal.md) |
| Data, API | Transactional outbox, ordered leased webhook relay (phase 7) | [0022](adr/0022-transactional-outbox-and-the-webhook-relay.md) |
| Security | Signed webhooks, sealed secrets, SSRF guard at save and connect (phase 7) | [0023](adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md) |
| API | CSV import as a batched job, streamed export, formula escape (phase 7) | [0024](adr/0024-csv-import-as-a-batched-job-and-a-streamed-export.md) |
| AI, Security | The agent plans in the AI service, executes in Express as the user, every write is a confirm card (phase 8) | [0025](adr/0025-agent-plans-in-ai-executes-in-express-and-writes-need-a-confirm.md) |
| AI, CI | Evals and a CI gate on the fake provider that proves plumbing, not quality (phase 8) | [0026](adr/0026-evals-and-a-ci-gate-that-proves-plumbing-not-quality.md) |
| AI, Data | Lead scoring: JSON model, derived field, no per-org serving yet (phase 8) | [0027](adr/0027-lead-scoring-a-json-model-a-derived-field-and-no-per-org-serving-yet.md) |
| API, Operations | A shared `/api` limiter counted in process and flushed in batches (phase 9) | [0028](adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md) |
| Operations | A capacity model: measured per tier, the machine recorded with every number (phase 9) | [0029](adr/0029-a-capacity-model-measured-per-tier-with-the-machine-recorded.md) |
| Operations | Testing beyond examples: property tests, mutation runs, API fuzzing and chaos (phase 10) | [0030](adr/0030-testing-strategy-property-mutation-fuzz-and-chaos.md) |

## Limits

Numbers are medians of three 10 s runs at 10 connections on one machine (AMD Ryzen 7 8840HS, Windows 11, Node 24); the
sources hold the method, spread and query plans. A budget missed or met is stated.

| What | Limit or measurement | Source |
|---|---|---|
| Lead list, 100,000 leads in one org | p95 **28 ms** (332 before cursor pagination and ESR indexes), 441 req/s; budget 200 ms: met | [bench/sde1-baseline.md](../bench/sde1-baseline.md) |
| Lead list with search / status filter | p95 36 ms / 25 ms | same |
| Deal list | p95 30 ms | same |
| Dashboard overview, 100,000 deals | p95 **93 ms** with the counters (214 ms before) | [bench/results/counters100k.json](../bench/results/counters100k.json) |
| Board, whole org, 100,000 deals | p95 **118 ms** with the counters (458 ms before: budget missed, then met); one owner 154 ms | same, [board100k.json](../bench/results/board100k.json) |
| Board, whole org, 10,000 deals | p95 106 ms | [board10k.json](../bench/results/board10k.json) |
| Login, 50 simultaneous | native bcrypt 1.3 to 1.7 s, event loop held under 100 ms; bcryptjs was 5.8 s p95 and held the loop up to 4.5 s | [bench/login-hashers.md](../bench/login-hashers.md) |
| AI queue wait (fake provider, 500 ms poll) | p50 about 250-270 ms, p95 about 500 ms, 200 of 200 briefs done with 1 or 2 workers | [docs/ai.md](ai.md#the-job-queue) |
| Frontend first load | initial JS within 407.8 kB raw and 130.5 kB gzip, entry chunk 31.8 kB, enforced in CI | [bundle-budget.json](../frontend/bundle-budget.json), [bench/frontend.md](../bench/frontend.md) |
| Request body | 100 kB, else 413 | [ADR 0003](adr/0003-response-envelope-and-error-codes.md) |
| `/api` rate limit | 100 requests per 60 s per visitor (`RATE_LIMIT_*`), shared through MongoDB and approximate ([ADR 0028](adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)) | [config](../backend/src/config/index.js) |
| Login | 5 per (account, IP), 20 per account, 50 per IP, per 15 min | [ADR 0007](adr/0007-login-throttle-in-mongodb.md) |
| Tokens | access 15 min, refresh 7 d, at most 10 families per user, 10 s reuse grace | [ADR 0008](adr/0008-refresh-token-families.md) |
| AI | 20 briefs per org per hour, 5 refreshes per lead per hour, history 20 items and 12,000 characters, 2 attempts per job, 30 s lease | [ADR 0006](adr/0006-ai-job-queue-with-lease.md), [docs/ai.md](ai.md) |
| Idempotency | key kept 24 h, answers over 64 kB not stored | [ADR 0004](adr/0004-idempotency-keys.md) |
| Board cards | 20 per stage (counts and totals cover all deals) | [ADR 0011](adr/0011-deals-board-endpoint.md) |

## What breaks at 10×

"10×" means 1,000,000 leads or deals in one org, or ten times the traffic. Only the first block is measured; the rest is
reasoning from the code and is marked so. Nothing here has been run at that size except where a source says so.

| Component | What happens | Evidence | Fix to try first |
|---|---|---|---|
| Lead and deal lists | Stay flat: a cursor page reads about 21 index keys at any size; the indexes need about 10× the RAM to stay hot | measured at 100k, reasoned for 1M ([baseline](../bench/sde1-baseline.md#at-10x-1000000-leads-in-one-org)) | Size the working set, not the query |
| Dashboard lead counts and open-pipeline sum | Walk every index key of the org: linear, so about 10× slower | measured at 100k (93 ms p95) | Running totals per org, as the deal counters already are |
| Search | A common surname matches about 40,000 leads, all sorted in memory | measured at 100k (4,258 matches, 15 ms) | Sort matches by relevance, or Atlas Search |
| Lead writes | Each updates 7 indexes; a bulk import pays for all of them | measured count of indexes | Drop the `orgId_1` prefix index, measure under import |
| Deal moves within one org | Every create and move writes the one `Organization` document (`pipelineRev`) and a hot `DealStageTotal` row, so they serialise: a retry now and then at CRM volume, a queue under a bulk move | reasoned ([ADR 0012](adr/0012-refuse-stage-removal-with-pipelinerev.md), [ADR 0013](adr/0013-per-stage-counters-with-stagetotalsready.md)); not measured | Measure with concurrent moves in one org; if it hurts, shard the counter row or move the rev check |
| Whole-org board and dashboard | Constant: they read a few counter rows | measured at 100k | None needed |
| One owner's board | Groups that owner's deals: 154 ms at 100k with about 5% of the deals; grows with an owner's share | measured at 100k | Per-owner counters |
| `/api` rate limiter | Shared, approximate: N API replicas overshoot by up to N × limit/10 per window | measured, no cost within noise ([ADR 0028](adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)) | Exact counting for limits under 20 already; a smaller batch trades overshoot for writes |
| Login | CPU-bound: each bcrypt compare is 1.3 to 1.7 s under 50 simultaneous logins | measured | More API replicas; the throttle already caps per-IP attempts |
| AI | The queue is not the limit; the model is. Throughput is workers × calls per model, and Ollama on one machine serialises | measured for the queue (fake provider only) | More workers cost nothing but need a model that serves them |
| Mongo | One replica set, no sharding; every index starts with `orgId`, which makes it the natural shard-key prefix | reasoned, untested | Atlas, vertical first |
| Idempotency, login and AI-call collections | Short TTLs bound them | by design | None |

## Non-goals

What Nimbus does not do on purpose, and where the open gaps are tracked ([known-issues](known-issues.md),
[CLAUDE.md §9](../CLAUDE.md#9-known-gaps)).

- **No hosted backend or paid service.** Everything is free and runs in compose; the public demo answers in the browser
  ([ADR 0015](adr/0015-pages-demo-via-msw-and-contracts.md)).
- **No currency conversion.** Totals are per currency ([ADR 0009](adr/0009-per-currency-totals-without-conversion.md)).
- **No email sending or verification.** Invite and reset links are shown to the admin or printed in dev; open gaps in
  [CLAUDE.md §9](../CLAUDE.md#9-known-gaps).
- **No AI beyond the lead brief**, and no model that leaves the machine: the fake provider or local Ollama
  ([ADR 0014](adr/0014-ai-service-never-touches-mongodb.md)).
- **No database per tenant, and no cross-tenant queries** except the login and token lookups
  ([ADR 0001](adr/0001-tenancy-by-orgid.md)).
- **No live push of changes.** A stale board is corrected by the 409 path, not by a socket
  ([ADR 0011](adr/0011-deals-board-endpoint.md)).
- **No drag on small screens.** Below the `md` breakpoint the list is the view.
- **No instant role changes.** A new role takes effect when the 15-minute access token expires
  ([CLAUDE.md §5](../CLAUDE.md#5-permissions)).
- **No shared rate-limit state for `/api`**, by measurement (above).
