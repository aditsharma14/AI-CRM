# ADR 0028: A shared `/api` rate limiter, counted in process and flushed in batches

**Status:** Accepted · **Date:** 2026-12-13

## Context

The `/api` limiter was express-rate-limit's memory store: per process, so N replicas allowed N times the limit
([ADR 0006](0006-ai-job-queue-with-lease.md), [known-issues](../known-issues.md)). A first MongoDB store (S2.1) fixed that and
was rejected: one write per request added 14 to 27% to the lead list's p95. Phase 9 had to share the budget without that
cost. Measured on the bench machine (lead list at 10 connections, 3 runs of 10 s, each pair back to back against a no-op
limiter, median): the machine's CPU drifts between runs (62 to 118% of nominal), so only the pair is comparable.

| Step | Lead list p95 (no limiter → limiter) | req/s | Deal board p95 |
|---|---|---|---|
| 1. One atomic upsert per request, `_id` = key, `w:1`, no journal wait | 18 → 22 ms (+22%) | 775 → 580 (−25%) | 102 → 191 ms |
| 2. Counted in process, flushed in batches (this ADR) | 32 → 31 ms | 398 → 401 | 234 → 221 ms |

Raw: `bench/results/lim-b-*.json` (step 1) and `lim-c-*.json` (step 2). Step 1 was still over the 10% bar and over the 15% line that triggers step 2. (An earlier step-1 run looked far worse because
the bench database still held the previous version's unique `key_1` index; the collection was dropped and the run repeated.
The limiter was never released, so there is nothing to migrate.)

**Re-measured in phase 10** with `scripts/bench/limiter-ab.mjs` (the no-op patch is in the script, applied and removed by it; 3 interleaved
pairs, AC power, CPU 90% of nominal): deal board p95 187 → 178 ms and 66 → 66 req/s (the +87% of step 1 is gone); lead list
p95 20 → 23 ms (+15%) and 669 → 563 req/s (−16%), with overlapping spreads (limiter on: p95 20–34, req/s 365–660). Phase 9's pairs
had the lead list level (32 → 31 ms), so the true cost on the lead list at saturation is somewhere between zero and about 15%:
a Node request that takes 14 ms feels a fraction of a millisecond of work (the token is verified once here and once by `auth`).
No change made; it stays on the list if a lead-list SLO ever binds. Raw: `bench/results/p10-limiter-*.json`.

## Decision

- **The visitor** is the signed-in user when the access token verifies (`u:<sub>`), else the address (`ip:<req.ip>`, which
  honours `TRUST_PROXY`): `backend/src/middleware/rateLimit.js::visitorKey`. A forged or expired token is a guest.
- **A fixed window** (`RATE_LIMIT_WINDOW_MS`, default 60 s); the window number is part of the key, which is also the document's
  `_id` (`backend/src/models/RateLimitCounter.js`). A new window is a new document; a TTL index removes the old ones.
- **Limits of 20 and more are counted in process** and added to the shared counter in batches: one atomic `$inc` upsert per
  visitor per batch of `limit / 10` requests (or once a second), with no read on the request path
  (`backend/src/middleware/rateLimit.js::used`, `::flush`). A request is refused when the shared total as of this process's last
  flush plus what it has counted since exceeds the limit.
- **It is approximate, on purpose.** A process does not see another's unflushed requests, so with N processes a visitor can pass
  about **N × (limit / 10 + the requests that arrive while one flush is in flight)** over the limit in a window; at the default
  100 per minute that is about 10 per process. It never refuses early: a process's view is never above the true count.
- **Limits under 20 are counted exactly**, one upsert per request (`::add`), so a login-like tight limit is not approximate.
- **Fail open.** If MongoDB cannot be reached the request goes through, a warning is logged and
  `api_rate_limit_fail_open_total` is incremented (`backend/src/telemetry/metrics.js::rateLimitFailOpen`). A limiter that is
  down must not take the API down with it. A failed batch is dropped, so an outage does not pile up memory.
- **Bounded memory.** At most `RATE_LIMIT_MAX_TRACKED` (10,000) visitors are counted in memory per process; beyond that a new
  visitor is counted exactly in MongoDB. Windows that are over are forgotten by a once-a-second sweep.
- **Writes** use `w:1` and no journal wait (`RateLimitCounter`'s schema option and the driver call): the counters are
  ephemeral, and `w:majority` with a journal flush had cost about 4 ms against 0.9 ms in a microbench.
- **Headers:** `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, and `Retry-After` on a 429
  (`RATE_LIMITED` in the usual envelope).

## Alternatives rejected

- **A write per request** (step 1). +22% p95, −25% throughput; the cost is the request's own round trip, not the write's
  durability.
- **Redis.** Another service for one counter; "everything is free and in the compose stack" was the rule.
- **Keeping the memory store.** N replicas silently allow N times the limit.
- **An exact shared limit with a lease on budget** (each process takes a slice of the budget up front). Exact, but a slice is
  stranded in a process that goes quiet, and it is more code than a bounded overshoot buys.

## Consequences

The limit is a throttle, not a quota: an abusive client can exceed it by the bound above, and a limit under 20 is the way to
get exactness. During a Mongo outage there is no limit at all (alert on `api_rate_limit_fail_open_total`). On MongoDB Atlas M0's
100 operations/s the limiter costs about 0.1 operation per request ([m0-sizing](../../bench/m0-sizing.md)). The k6 runs raise
the limit and spread logins over 500 users so the throttles do not decide the numbers ([k6.md](../../bench/k6.md)).
Approximation recorded in [known-issues](../known-issues.md).

## Proof

- `backend/tests/rate-limit-shared.test.js::"two app instances share one budget"`
- `backend/tests/rate-limit-shared.test.js::"a window rolls over: the budget is back in the next window"`
- `backend/tests/rate-limit-shared.test.js::"a refused request says when to come back: Retry-After and RateLimit-Reset, in the envelope"`
- `backend/tests/rate-limit-shared.test.js::"a signed-in user has a bucket of their own; guests and bad tokens share the address"`
- `backend/tests/rate-limit-shared.test.js::"a request costs one database round trip: a single atomic upsert, no read first"`
- `backend/tests/rate-limit-shared.test.js::"lets the request through, logs a warning and counts it"`
- `backend/tests/rate-limit-shared.test.js::"sends one update per batch, not one per request, and the flush adds up exactly"`
- `backend/tests/rate-limit-shared.test.js::"two instances admit at most the limit plus a bounded overshoot"`
- `backend/tests/rate-limit-shared.test.js::"past RATE_LIMIT_MAX_TRACKED visitors, new ones are counted exactly in MongoDB instead of in memory"`
