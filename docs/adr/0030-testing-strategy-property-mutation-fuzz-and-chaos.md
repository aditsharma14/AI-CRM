# ADR 0030: Testing beyond examples: property tests, mutation runs, API fuzzing and chaos

**Status:** Accepted · **Date:** 2026-12-13

## Context

Coverage said the services were 98%+ tested, but coverage only says a line ran. Phase 10 asked what the suite would catch:
would it notice a changed default, a wrong IP range, a lost write during an election, a worker killed halfway? Example tests
were written by the same person who wrote the code, so they share its blind spots. Each technique below was added because it
finds a different kind of bug, and each found at least one.

## Decision

- **Property tests** (fast-check in `backend/tests/properties/`, Hypothesis in `AI/tests/test_properties.py`) for code with
  a round trip or an invariant: CSV, cursors, list queries, the limiter's bound, stage counters, the agent's tool schema.
  They found a CSV file whose first cell was read back as a byte order mark, and a tool argument named `title` that the
  schema inliner stripped.
- **Mutation testing** (Stryker, `npm run mutation` in `backend/`) on the code where a silent change is costly: policies,
  limiter, outbox event types, webhook signing, the SSRF guard, idempotency. It runs on a copy in `.stryker-tmp/`, never in
  the working tree, and it is **not a per-push gate** (a run takes about 20 minutes): the weekly `mutation` job is a gate, failing below a total of 90 or under a per-file floor ([testing.md](../testing.md#mutation-testing)). Its "static mutant" reports are partly
  false. Target 80% per file for policies, limiter and SSRF; the survivors that remain are listed in
  [testing.md](../testing.md#mutation-testing) with a reason each.
- **API fuzzing** (Schemathesis against an OpenAPI document generated from the Zod schemas, `npm run openapi`; the generated
  file must equal the committed one). Run locally against a bench database only. It found 500s on a malformed
  Content-Type and on U+2028 in a search.
- **Chaos tests** in two classes. In CI (no Docker needed): a primary step-down during writes on a 3-node in-memory replica
  set, and a real worker process killed with SIGKILL mid-lease. Local or weekly: the AI service down, a receiver that never
  answers, a stopped worker, run by `scripts/chaos/drill.mjs`; each has a postmortem in `docs/runbooks/drills/` only because
  it was really run.
- **Tail sampling** is part of the same idea (prove what is kept, not what is configured): the observability profile runs
  the services at head sampler 1 and the collector keeps every error, every trace over 500 ms and 10% of the rest. The
  default stack stays at 0.1 without a collector. Production sampling is decided in phase 11.

## Alternatives rejected

- **A mutation gate in CI.** Too slow, and static-mutant noise would make it flaky. The score is measured and recorded
  instead, and a regression shows up the next time someone runs it.
- **Fuzzing in CI.** It needs an authenticated bench database and takes minutes; the OpenAPI equality test keeps the
  contract honest on every push, and the fuzzer runs when routes change.
- **Chaos only by documentation.** A runbook never run is a guess: two runbooks were wrong until the drills.
- **Mocking the election or the kill.** A fake step-down cannot show that the audit entry and outbox event stay in step.

## Consequences

- Strengthening tests written after a survivor are not red-first by definition; the WORKLOG says which tests were.
- The tail-sampling smoke runs only in CI's docker job (no Docker on the author's machine), so CI is its first run.
- Static mutants (module-level tables) report as survivors; they were checked by hand once.

## Proof

- Property: `backend/tests/csv.test.js::"survives a round trip as the first cell of a file (found by the property test: it was read back as a byte order mark and dropped)"`; `backend/tests/properties/limiter.property.test.js::"never refuses before the limit and overshoots by at most instances x (limit/10 + in flight)"`.
- Fuzz findings: `backend/tests/content-type.test.js::"leaves valid types alone, with or without parameters, and a request with no type"`; `backend/tests/openapi.test.js::"docs/openapi.json is what the routes generate (run `npm run openapi` in backend/ after a route or schema change)"`.
- Chaos: `backend/tests/chaos/stepdown.test.js::"every answer is a success or a clean error envelope, and lead, audit entry and outbox event stay in step"`; `backend/tests/chaos/stepdown.test.js::"a retry with the same Idempotency-Key after a failed answer leaves exactly one lead per key"`; `backend/tests/chaos/worker-kill.test.js::"SIGKILL mid-lease: a second worker finishes the job, once, and nobody runs it a third time"`.
- Sampling: `backend/tests/observability-config.test.js::"keeps every error, every trace over 500 ms and 10% of the rest"`; `backend/tests/observability-config.test.js::"decides after sanitising and before batching, in the traces pipeline"`; `backend/tests/observability-config.test.js::"every alert points at a runbook that exists (a page under docs/runbooks, or a section of slo.md that does)"`.
- Backup: `backend/tests/backup.test.js::"restore refuses a database with data unless --force, before it starts any tool"`; code `backend/scripts/backup.js::restore`.
