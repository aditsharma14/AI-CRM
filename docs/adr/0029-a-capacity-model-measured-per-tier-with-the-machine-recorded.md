# ADR 0029: A capacity model: measured per tier, with the machine recorded

**Status:** Accepted · **Date:** 2026-12-13

## Context

"How much can it carry?" had three partial answers: a read bench from phase 5, a queue bench from phase 4 and an SLO page
with no measured load behind it. Phase 9 had to answer for the API, the worker, MongoDB and the AI service, and to size the
free Atlas tier, without an account. The first attempt at the numbers was thrown away: the laptop was on battery with the CPU
at 16% of nominal, and the lead list ran at about 80 req/s instead of 500. Later runs on AC power still drifted between 60 and
118% of nominal CPU, which moved a result by a factor of two between runs.

## Decision

- **One measured table per tier** in [docs/capacity.md](../capacity.md): API (k6, 1/10/50 virtual users per scenario, every VU its
  own seeded user, the limiter raised and logins spread so the throttles do not decide), worker (1/2/4 processes: webhook
  deliveries, CSV import rows, score jobs, against a local receiver and the fake AI provider), MongoDB (operations per request,
  bytes per lead, the Atlas M0 limits and fit), AI (chat start on the fake provider; the model's numbers by reference).
  Each cell is the median of 3 runs back to back, with the spread.
- **Every result file records the machine first**: power source and charge, power plan, CPU performance, RAM, OS
  (`scripts/bench/machine.mjs::machineState`, used by the k6, worker, read, write, queue and tracing benches). A number is read
  with its state, and comparisons are made between runs next to each other (an A/B is interleaved, never "before, then
  after").
- **A fix ships only if its numbers show a gain.** The webhook fan-out batching was built and measured and gave none, so it
  was reverted (before and after files kept, [known-issues](../known-issues.md)). The limiter went through its steps the same
  way ([ADR 0028](0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)); tracing's default sampler moved
  from 1 to 0.1 because only HTTP spans at full sampling were over 10%.
- **SLOs are not loosened to fit a result.** The 500 ms p95 holds to about 10 concurrent users per API process and not at 50;
  [slo.md](../slo.md#measured-against-the-objectives) says so and capacity answers it.
- **M0 is sized by `dbStats`**, not by estimate: storage counts uncompressed documents plus indexes, 750 bytes per lead with its
  share of the rest, about 475,000 leads at a 70% budget; the 100 operations/s throttle (6 operations per read request) is the
  limit that bites first ([bench/m0-sizing.md](../../bench/m0-sizing.md)).

## Alternatives rejected

- **Estimating from the earlier benches.** They were one endpoint at one concurrency on a machine in an unrecorded state.
- **A cloud load test.** Costs money, and measures the network more than the code.
- **A real Atlas cluster to measure M0.** Needs an account; the limits come from MongoDB's documentation and the sizes from a
  local `dbStats`, which is what M0 counts.

## Consequences

The numbers are a floor from one laptop that also runs the database and the load generator; they are comparable with each
other, not with a production host. Transactions and TTL indexes on M0 are unverified until phase 11. Webhook delivery
throughput is the weakest measured number and has an open finding ([known-issues](../known-issues.md)).

## Proof

- `backend/tests/rate-limit-shared.test.js::"sends one update per batch, not one per request, and the flush adds up exactly"` (the limiter's cost claim: operations per request)
- No direct test for the tables: they are bench results (`bench/results/k6-phase9.json`, `workers-phase9.json`, `tracing-p9-*.json`) produced by `scripts/bench/*.mjs`, and `npm run docs:check` keeps their links true.
