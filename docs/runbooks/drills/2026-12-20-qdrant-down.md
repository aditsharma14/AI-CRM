# Drill: The search index (Qdrant) goes away (2026-12-20)

A blameless write-up of a drill that was **run**: `node scripts/chaos/docker-drill.mjs qdrant-down` against the real compose stack on a laptop (base compose file, a
single-node MongoDB replica set, the fake AI provider unless said otherwise). Qdrant was stopped with `docker compose stop qdrant` and started again, **without restarting anything**. The timeline is saved in
[docs/evidence/drills/](../../evidence/drills/).

## What happened

| Time | Event |
|---|---|
| t+0.4 s | Baseline fine. **Qdrant stopped** |
| t+1.0 s | CRM list 200 in 8 ms and create lead 201 in 21 ms: unaffected |
| t+2.3 s | Chat: HTTP 200 whose stream ends in an `error` event, after 1.3 s (then 90 ms) |
| t+5.4 s | Qdrant started again |
| t+8.1 s | Chat streams an answer again, 2.1 s after the first probe, no restart ([evidence](../../evidence/drills/2026-12-20-qdrant-down.txt)) |

## Impact (simulated)

Chat unavailable for the length of the outage. Nothing else was affected.

## What went well

- The CRM does not depend on Qdrant. Chat fails in about a second, not after a timeout, and recovers by itself.

## What did not

- The harness first treated "HTTP 200" as success; the stream's own `error` event is the real failure. The harness now requires `stream done`.
- A chat error arrives inside a 200 stream, so an HTTP-status alert does not see it.

## Not covered by this drill

- Qdrant data loss (the index is rebuilt from MongoDB by search-index jobs: not run here), and a Qdrant that is slow.

## Actions

| Action | Status |
|---|---|
| Harness checks the stream outcome | Done |
| Runbook step 2 of [ai-down](../ai-down.md) confirmed (restart `qdrant`; nothing in MongoDB is lost) | Done |
