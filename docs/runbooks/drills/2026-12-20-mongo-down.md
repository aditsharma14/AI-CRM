# Drill: MongoDB goes away (2026-12-20)

A blameless write-up of a drill that was **run**: `node scripts/chaos/docker-drill.mjs mongo-down` against the real compose stack on a laptop (base compose file, a
single-node MongoDB replica set, the fake AI provider unless said otherwise). The primary was stopped with `docker compose stop mongo` and started again 20 s later, **without restarting the api**. The timeline is saved in
[docs/evidence/drills/](../../evidence/drills/).

## What happened

| Time | Event |
|---|---|
| t+0.6 s | Baseline: health, list, create and chat all fine. **Mongo stopped** |
| t+31.5 s | Health 200 in 5 ms (it does not look at the database). List: **no answer in 20 s**. Create lead: **500 `INTERNAL_ERROR` after 10 s** ([evidence](../../evidence/drills/2026-12-20-mongo-down.txt)) |
| later | Mongo started again. The list recovered about 0.8 s after the first probe, no api restart |

## Impact (simulated)

Every CRM read hung until the client gave up and every write failed after ten seconds with an error that looks like a bug.

## What went well

- The api reconnected by itself: no restart was needed after Mongo returned.
- The error envelope did not leak the connection details.

## What did not

- A read waited without end (Mongoose buffers a query until the connection returns), so a user saw a spinner and a proxy would time out.
- A write failed with a 500 `INTERNAL_ERROR`, which pages the wrong people and tells a client not to retry.

## Changes made, and the re-run

- `backend/src/config/index.js::connectDB` now sets `serverSelectionTimeoutMS` and `bufferTimeoutMS` to 3 s.
- `backend/src/middleware/errorHandler.js::errorHandler` maps "the database cannot be reached" to **503 `SERVICE_UNAVAILABLE` with `Retry-After: 5`**
  (test: `backend/tests/error-contract.test.js::"a buffering timeout (the connection is down and the query waited) -> 503 too"`).
- Re-run after rebuilding the api image: list and create answer **503 in 3.0 s** while Mongo is down, and the list recovers
  1.0 s after Mongo returns, again without an api restart ([evidence](../../evidence/drills/2026-12-20-mongo-down-after-fix.txt)).

## Not covered by this drill

- A primary election in a multi-node set (the compose set has one node), and a Mongo that is up but slow.
- `GET /health` still answers 200 while the database is gone: it is a liveness check by design. `GET /ready` is the readiness check (added after the audit).

## Actions

| Action | Status |
|---|---|
| Fast 503 with `Retry-After` instead of a hang and a 500 | Done in this change, re-run |
| Readiness endpoint that checks the database | Done: `GET /ready` pings MongoDB (503 when it does not answer), compose waits for it; the re-run shows `ready 503` while Mongo is down and `ready 200` after, with `/health` 200 throughout ([evidence](../../evidence/drills/2026-12-20-mongo-down-ready.txt)) |
