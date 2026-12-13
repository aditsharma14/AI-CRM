# Drill: a webhook receiver accepts the connection and never answers (2026-12-13)

A blameless write-up of a drill that was **run**: `node scripts/chaos/drill.mjs webhook-hang`, with real api and worker
processes over a local MongoDB replica set and a receiver that takes every request and never replies. The drill shortened the
settings so the ladder fits in seconds: `WEBHOOK_TIMEOUT_MS=2000`, `WEBHOOK_BACKOFF_BASE_MS=1000`, `WEBHOOK_MAX_ATTEMPTS=4`
(production: 10 s, 30 s, 6). Runbook under test: [webhook-dead-letters](../webhook-dead-letters.md).

## What happened

| Time after the event | What the receiver and the system did |
|---|---|
| +0.1 s | Attempt 1 arrives; the receiver never answers |
| +2.2 s | Attempt 2 (attempt 1 was cut off at the 2 s timeout) |
| +4.2 s | Attempt 3 |
| +7.0 s | Attempt 4 |
| +9.0 s | Delivery is `dead`: `attempts=4`, `lastError="timed out after 2000 ms"` |

The gaps were 2.1, 2.1 and 2.7 s: the timeout plus a jittered backoff (here between 0.1 and 0.7 s). The endpoint stayed active
(`consecutiveFailures` 3 of the 10 that switch it off). The CRM list answered in 5 ms throughout.

## What went well

- A receiver that never answers costs the sender exactly its timeout per attempt, not a held-open worker: the ladder ended on schedule.
- The failure is recorded where the runbook says to look: state `dead`, the attempt count and the reason.
- Nothing about the rest of the system changed.

## What did not

- With the real settings (10 s timeout, 30 s base, 6 attempts) a delivery takes minutes to die, and an endpoint takes ten
  such deliveries to be switched off: a hung receiver is invisible for a long time unless somebody looks at the deliveries.
  There is no alert on dead deliveries yet (the runbook says so).
- The backoff's first retry came 0.1 s after the previous failure here, so the "backoff" for a hung receiver is mostly the
  timeout itself.

## Actions

| Action | Status |
|---|---|
| An alert or a counter on dead deliveries per endpoint | Open |
| Check what the first retry's delay is meant to be at the production settings (the drill's 0.1 s was with a 1 s base) | Open |
