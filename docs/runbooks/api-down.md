# API down or erroring

**Shows as:** `ApiAvailabilityBurnRateFast` or `Slow` (5xx), `ApiLatencyBurnRate*` (slower than 500 ms), `TargetDown`
for job `api`, or users report a blank page or "Something went wrong".

1. **Is it up?** `GET /api/v1/health` (through nginx on :8080 or the api on :5000). It answers with the commit; it does
   **not** touch MongoDB, so a green health with failing routes means look at the database
   ([MongoDB full or throttled](mongo-full-or-throttled.md)). `GET /ready` (also on :5000 and what compose waits for) pings
   MongoDB: a 503 there with a green health is the database, and the api recovers by itself when it returns (drilled, [the postmortem](drills/2026-12-20-mongo-down.md)). Not answering at all: the process is down (step 4).
2. **Which route, which error?** Grafana "API (RED)": errors by route and status. A single route is a code or data bug;
   every route is the platform (database, memory, a bad deploy).
3. **One failing request.** Every response carries `x-request-id`, and every log line of the request carries it and the
   `trace_id`: `docker compose logs api | grep <id>`. The answer body is the envelope, so `error.code` says what class it is
   (`INTERNAL_ERROR` is a bug, `AI_UNAVAILABLE` is [AI down](ai-down.md), `RATE_LIMITED` is a client, see below).
4. **Process down or restarting.** `docker compose ps`, `docker compose logs --tail 200 api`. A boot refusal prints which
   environment variable is missing or malformed (the config check fails fast, on purpose). After a deploy, roll back to the
   previous image first, investigate after.
5. **A wave of 429 `RATE_LIMITED`.** The `/api` limiter counts per user (or per address for guests). Behind a proxy
   `TRUST_PROXY` must be the number of hops, or every guest shares the proxy's address and one client spends everyone's
   budget. Raise `RATE_LIMIT_MAX` only after checking that.
6. **Slow, not failing.** Look for a trace over 500 ms in Explore, then at the MongoDB runbook: an index gone missing after
   a model change shows as one route with a collection scan (`node scripts/sync-indexes.js --apply`, a dry run first).

**Over when:** the burn-rate alert resolves (both windows), a real route answers (`node scripts/smoke.mjs` through nginx).
**Afterwards:** a written note in [WORKLOG.md](../../WORKLOG.md); a regression test for the cause (CLAUDE.md rule 3).
