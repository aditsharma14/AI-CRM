# Capacity

What one of each part can carry, measured on one machine, and what to add when it is not enough. Every number comes from a
bench whose result file records the machine's power, plan and CPU state; the API, MongoDB (a one-node replica set), the load
generator and the AI service all shared that machine, so each figure is a floor. The decision to measure per tier and to
record the machine is [ADR 0029](adr/0029-a-capacity-model-measured-per-tier-with-the-machine-recorded.md). The service level
objectives these numbers are read against are in [slo.md](slo.md#measured-against-the-objectives).

Machine: AMD Ryzen 7 8840HS, 16 threads, 31 GB, Windows 11, Node 24, MongoDB 7.0.24. Seed: 51 orgs, 110,000 leads, 21,000
deals ([bench/sde1-baseline.md](../bench/sde1-baseline.md)). Cells are the median of 3 runs, the spread in brackets.

## API (one process)

Source: [bench/k6.md](../bench/k6.md) (k6, 1 / 10 / 50 virtual users, every VU its own user).

| Load | Saturates at | p95 at 10 VUs | p95 at 50 VUs |
|---|---|---|---|
| Reads (list, filter, search, board, dashboard) | about 170 req/s | lead list 52 ms, board 176 ms, dashboard 151 ms | board 869 ms, dashboard 716 ms |
| Lead writes (create, update) | about 230 to 290 req/s | 49 to 50 ms | 185 to 202 ms |
| Mixed reads and writes | about 165 req/s | writes 105 to 112 ms, board 199 ms | board 939 ms, dashboard 973 ms |
| Login | about 39 req/s (bcrypt, cost 10, CPU-bound) | 283 ms | 1.2 s |
| Chat start (fake provider) | about 29 req/s | 109 ms | not run (capped at 10) |

- A process holds the 500 ms p95 SLO up to about 10 concurrent users on every endpoint; at 50 it does not for the board, the
  dashboard and login. Throughput is flat from 10 VUs, so the extra users only queue: **add API replicas** (the limiter, the
  login throttle, queues and idempotency are all in MongoDB, so replicas share them).
- A request is about 5 to 7 MongoDB operations ([bench/m0-sizing.md](../bench/m0-sizing.md)), so 170 req/s is about 1,000
  operations/s on the database.
- The shared rate limiter costs nothing measurable at the default limit ([ADR 0028](adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)).
- Tracing is off by default; when on, sampling at 0.1 keeps its cost inside the noise ([bench/tracing.md](../bench/tracing.md)).

## Worker

Source: `node scripts/bench/workers.mjs phase9` ([result](../bench/results/workers-phase9.json)): 1, 2 and 4 worker processes
(`node backend/src/worker.js`, what compose runs), 3 runs each, a local receiver for webhooks and the AI service on its
fake provider for scores.

| Work | 1 worker | 2 workers | 4 workers |
|---|---|---|---|
| CSV import, rows/s (8 orgs × 2,000 rows) | 399 (396–407) | 728 (725–738) | 1,170 (1,152–1,181) |
| Lead score jobs/s (2,000 jobs) | 23 (19–24) | 52 (49–91) | 104 (82–121) |
| Webhook deliveries/s, one endpoint (1,200 events) | 26 (24–34) | 70 (69–75) | 121 (111–128) |
| Webhook deliveries/s, eight endpoints (1,200 events) | 29 (26–35) | 59 (57–59) | 125 (120–128) |

- **Imports and scores scale with workers** (about 1.8× and 2.9× at four): one import per org at a time, jobs claimed
  atomically.
- **Webhook delivery scales with workers since phase 10** (it did not in phase 9: 15, 20 and 23 per second). The profile
  (`scripts/bench/relay-profile.mjs`) showed a delivery is about ten sequential round trips, about 28 ms, and
  that fan-out cost about 8 ms per event: two journalled writes of about 4 ms each, repeated by every worker, so four workers
  fanned out as slowly as one. Fan-out now writes a batch with one insert and one update. Back to back on 600 events (old,
  new, old again): 1 worker 13, 36, 27 per second; 4 workers 24, 95, 27. The 1,200-event table above was run on battery power
  (the machine's state is in the result file), so compare it with phase 9's 15 / 20 / 23 only as a direction. Phase 9's
  "batching gave no gain" was wrong: that before/after pair was not interleaved and the machine drifted between runs.
- Deliveries are ordered per endpoint ([ADR 0022](adr/0022-transactional-outbox-and-the-webhook-relay.md)), so one endpoint is
  serial by design; the eight-endpoint run shows the ordering is not what limits it.
- Brief jobs: queue p95 about 0.5 s at the 500 ms poll on the fake provider ([ai.md](ai.md#the-job-queue)). Workers cost
  nothing idle; scale with `docker compose up --scale worker=N`.

## MongoDB

- **Operations:** a read request is about 6 operations, a lead write 5, mixed 7. The bench database sustained about 1,000
  operations/s at 170 req/s with the API, k6 and the database on one machine.
- **Storage:** about 750 bytes of data plus indexes per lead with its share of activities, deals and audit entries; 40% is
  indexes. 110,000 leads and everything around them are 83 MB of the (uncompressed) BSON that Atlas counts.
- **Atlas M0** ([bench/m0-sizing.md](../bench/m0-sizing.md)): 512 MB fits about 475,000 leads at a 70% budget, but its 100
  operations/s throttle allows only about 14 to 20 requests/s. Operations, not storage, are the limit there. The demo seed for
  phase 11 is one 5,000-lead org and three 200-lead orgs, about 4.5 MB.
- The limiter, queue claims, throttles and idempotency keys are Mongo writes too: budget about 0.1 operation per request for
  the limiter, one per job claim.

## AI service

- **Chat start on the fake provider:** p50 78 ms with 1 VU, 93 ms with 10 (about 29 requests/s); this measures the plumbing
  (Express → AI → stream), not a model.
- **A real model sets the limit.** Ollama on one machine serialises requests. Lead score on the JSON model is plain Python, so
  it keeps up with the worker numbers above. With `llama3.1:8b` the agent's planning step is p50 9.6 s and p95 21.8 s
  ([ai.md](ai.md#results)); a tool-using turn is several of those, so the chat's 5 s first-token SLO is about the retrieval chat
  with a warm model, not an agent turn on a CPU.
- More workers cost nothing but need a model that can serve them in parallel; the AI service itself has no state to share
  except Qdrant.
