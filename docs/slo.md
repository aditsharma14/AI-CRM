# Service level objectives

Four SLOs, measured from the metrics the processes already expose ([ADR 0021](adr/0021-telemetry-is-opt-in-allowlisted-and-internal.md)),
over a 30-day window. The targets are what this stack can honestly promise on one machine with the fake provider; the
local-model numbers in [ai.md](ai.md#results) are why the job and first-token targets are as loose as they are.

| SLO | SLI (the share of **bad** events) | Target | Error budget | Metric |
|---|---|---|---|---|
| **API availability** | Requests answered 5xx, of all requests to the api | 99.5% | 0.5% | `http_requests_total{job="api"}` |
| **API p95 latency** | Requests slower than 500 ms, of all requests (the chat stream is excluded; it has its own SLO) | 95% under 500 ms | 5% | `http_request_duration_seconds_bucket{le="0.5"}` |
| **Job completion time** | Lead-brief jobs that failed or took longer than 120 s from queued to finished | 95% done within 120 s | 5% | `ai_job_duration_seconds` (`outcome` done / failed; a requeue or a lost lease is not an end) |
| **Chat time to first token** | Answers whose first token took longer than 5 s from the request | 95% within 5 s | 5% | `chat_first_token_seconds_bucket{le="5"}` |

The latency SLO is the same statement as "p95 under 500 ms": the share over 500 ms stays under 5%. The bench's lead-list
p95 is 28 ms at 100k leads ([bench/](../bench/)), so the target leaves room for the slowest routes.

What each SLI does not see, on purpose: a chat that fails before its first token has no first-token time, and a stream that
ends in an `error` frame was still answered 200, so neither shows in availability; `chat_answers_total{status="error"}` counts
them, and the ticket alert `ChatAnswersFailing` fires on more than 5 in 15 minutes (audit R1-10). A job that is never claimed is not finished yet, and `BriefQueueStuck` pages for it.

## Measured against the objectives

Phase 9 ran the objectives' numbers on the bench machine ([bench/k6.md](../bench/k6.md), [capacity.md](capacity.md)). **No target was
changed to fit a result.**

| SLO | Measured | Reading |
|---|---|---|
| API p95 under 500 ms | one API process, p95 at 10 concurrent users: lead list 52 ms, search 70 ms, board 176 ms, dashboard 151 ms, lead create 49 ms, update 50 ms; mixed run: writes 105 to 112 ms, board 199 ms | **holds up to about 10 concurrent users per process** |
| | at 50 users: board p95 869 to 939 ms, dashboard 716 to 973 ms, mixed writes 596 to 713 ms, login 1.2 s | **does not hold at 50 on one process** (flat throughput, growing queue); the answer is replicas, and the SLO stays at 500 ms |
| API availability | 0.00% failed requests in every k6 run (14 scenario and level combinations, 3 runs each) | no 5xx at these loads |
| Job completion within 120 s | brief jobs: queue p95 about 0.5 s on the fake provider ([ai.md](ai.md#the-job-queue)); score jobs 23/s per worker | far inside the target on the fake provider; the local-model numbers are in [ai.md](ai.md#results) |
| Chat first token within 5 s | chat start on the fake provider: p95 80 ms (1 VU), 109 ms (10 VUs) | plumbing only; a real model is the unknown, as before |

The bench database has 100,000 leads in its big org; the machine's CPU was at 60 to 110% of nominal depending on the run, which is
why each result file records it.

## Error budgets

A 99.5% target over 30 days is 3 h 36 min of total outage, or any mix of errors using up 0.5% of requests. The budget is
spent by the bad ratio: a ratio of 0.5% for the whole window uses all of it (a **burn rate** of 1), 5% uses it in three
days (burn rate 10).

## Alerts: multi-window, multi-burn-rate

Rules are in [observability/prometheus/rules.yml](../observability/prometheus/rules.yml): a recording rule
`slo:<name>:bad_ratio_rate<window>` per SLO and window, and per SLO four alerts. An alert fires only when **both** its
windows are over the threshold: the long window shows the burn is real, the short one makes the alert stop quickly once it is fixed.

| Alert | Windows (long and short) | Burn rate | Budget used if it continues | Severity |
|---|---|---|---|---|
| `…BurnRateFast` | 1 h and 5 m | 14.4 | 2% in 1 hour | page |
| `…BurnRateSlow` | 6 h and 30 m | 6 | 5% in 6 hours | page |
| `…BurnRateTicket1d` | 1 d and 2 h | 3 | 10% in 1 day | ticket |
| `…BurnRateTicket3d` | 3 d and 6 h | 1 | 10% in 3 days | ticket |

Thresholds are the burn rate times the budget: 0.072 for availability (14.4 × 0.005), 0.72 for the other three (14.4 × 0.05)
on the fast alert, and so on down the table. The 95% targets have a loose budget, so their fast page needs 72% of events bad (14.4 × 5%); the slower pairs are what catch a
milder, longer problem. Alerts that are about the system rather than a target:

| Alert | Fires when |
|---|---|
| `TargetDown` | a scrape target (api, a worker replica, ai) has been unreachable for 3 minutes |
| `BriefQueueStuck` | the oldest waiting brief job is over 5 minutes old, for 5 minutes (no worker is taking jobs) |
| `JobLeasesExpiring` | more than 3 job leases lost or reaped in 15 minutes |
| `StageCounterDrift` | a negative deal stage counter was read in the last hour |
| `LoginThrottleSpike` | more than 50 sign-ins answered 429 in 10 minutes |

A metrics listener that cannot bind only logs an error (the process keeps serving), so `TargetDown` is the alert that catches it: Prometheus
can no longer scrape that process.

The alert rules are tested with `promtool test rules` ([rules_test.yml](../observability/prometheus/rules_test.yml)) in CI
job `repo`: a sustained burn fires the page, a burn at exactly the budget and a short blip do not.

## Responding to an alert

Each alert links to its runbook in [docs/runbooks/](runbooks/README.md); the steps below are the general routine.

1. Open the Grafana dashboard named in the alert (**API (RED)**, **jobs and queue**, **AI and chat**). Start the stack with
   `OTEL_ENABLED=true GRAFANA_ADMIN_PASSWORD=<12+ characters> docker compose --profile observability up`; Grafana is at
   `http://127.0.0.1:3000`.
2. **Availability or latency burning:** find the route with the error or the p95 on the RED dashboard, then a slow or failed
   trace for it in Explore (Jaeger datasource). `trace_id` is on every log line of the request: `docker compose logs api | grep <trace_id>`.
3. **Job completion burning:** the jobs dashboard separates queue wait (oldest age, depth) from run time (job duration by
   outcome). A deep queue means too few workers (`--scale worker=N`); a long run time means the AI service or the model.
4. **Chat first token burning:** the AI dashboard shows retrieval and the Express-to-AI call; the model's load time is the usual
   cause on a CPU (`OLLAMA_KEEP_ALIVE` keeps it loaded).
5. **`StageCounterDrift`:** `node scripts/reconcile-stage-totals.js` (a dry run), then `--apply`.
6. **`BriefQueueStuck` or `TargetDown` on a worker:** check the worker container's health and logs; a dead worker's job is
   taken over once its lease runs out ([ADR 0006](adr/0006-ai-job-queue-with-lease.md)).

## Cost

Tracing has a cost, and it is measured, not assumed: [bench/tracing.md](../bench/tracing.md) compares the lead list and the
board with tracing off, on at sampler 1.0 and on at 0.1.

**Which traces are kept.** Two modes, on purpose:

- **With the `observability` profile** the services send every trace (`OTEL_TRACES_SAMPLER_ARG=1`) and the collector's tail
  sampler decides once a trace is complete ([otel-collector.yml](../observability/otel-collector.yml)): every trace with an
  error span, every trace slower than 500 ms (the latency SLO's threshold) and 10% of the rest. A failing or slow request is
  therefore never lost to chance. The price is the HTTP instrumentation at full sampling in every service (more than 10% of
  throughput in the bench above); run the profile for investigation, not as the always-on default.
- **Without the collector** (the default stack) tracing is off; when `OTEL_ENABLED=true` the head sampler keeps 1 in 10
  (`OTEL_TRACES_SAMPLER_ARG`, default 0.1), blind to errors and slow requests.

Which of these a production deployment runs is decided in phase 11, with real traffic and a real backend; this page and
the testing-strategy ADR (0030) record only what the stack does today.
[observability-smoke.sh](../scripts/ci/observability-smoke.sh) proves the policies in CI by sending a known error trace, a
known 800 ms trace and 400 quick ones to the collector: both special ones must arrive, and about 10% of the quick ones.

