# Drill: the AI service goes away (2026-12-13)

A blameless write-up of a drill that was **run**: `node scripts/chaos/drill.mjs ai-down`, on a laptop, with separate api,
worker and AI-service processes (fake provider) over a local MongoDB replica set. The AI service was killed (a hard kill);
the "slow service that never answers" case was **not** drilled. Runbook under test: [ai-down](../ai-down.md).

## What happened

| Time | Event |
|---|---|
| t+2.0 s | Baseline: chat answers 200 in 95 ms (a stream) |
| t+2.0 s | **AI service killed** |
| t+2.3 s | CRM list (`GET /leads`): 200 in 7 ms, unaffected |
| t+2.3 s | Chat: **503 `AI_UNAVAILABLE` in 24 ms**, in the usual envelope. Not a hang |
| t+2.4 s | "Generate brief": **503 `AI_UNAVAILABLE` in 11 ms**; no job is queued |
| t+2.7 s | Runbook step 4: kill switch. API restarted with `AI_ENABLED=false` |
| t+4.6 s | Chat: 503 `AI_UNAVAILABLE`, message "AI features are turned off for this workspace.", 20 ms |
| t+4.9 s | AI service restarted, API restarted with AI on |
| t+8.7 s | Chat: 200 in 137 ms, streaming again. A brief asked again: 202, then `done` |

## Impact (simulated)

Chat and briefs unavailable for the length of the outage, with an immediate, well-formed error. Nothing else was affected.

## What went well

- The failure is fast and clean for the user: no spinner that ends in a timeout.
- The CRM does not depend on the AI service, as designed.
- Recovery needed only the service back (plus the API restart that this drill used for the switch).

## What did not

- **The runbook was wrong in two places**, found by running it: it said a brief fails after its attempts (it is refused at
  once, 503, before a job exists), and it implied the kill switch is needed to avoid timeouts (a gone service already answers in
  milliseconds; the switch matters for a service that is up but slow). Corrected in this change.
- The kill switch means an API restart (it is an environment variable): seconds here, a deploy elsewhere.

## Not covered by this drill

- A service that accepts connections and never answers (`AI_TIMEOUT_MS`), and Ollama being slow: not drilled.
- Whether the API recovers by itself when the AI service returns **without** an API restart: this drill restarted the API
  before checking, so it did not test that.
- Qdrant down on its own.

## Actions

| Action | Status |
|---|---|
| Correct the runbook | Done in this change |
| Drill the hung service and the no-restart recovery | Open |
