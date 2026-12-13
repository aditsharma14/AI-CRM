# ADR 0006: The AI brief is a MongoDB job with a lease

**Status:** Accepted · **Date:** 2026-12-10 · Amended by [0018](0018-chat-streams-from-express-to-the-ai-service.md): the queue covers briefs and index updates; the chat is not queued

## Context

A lead brief takes milliseconds on the fake provider and up to 90 s on a local model: too long to hold an HTTP request.
Workers crash, several API and worker processes run at once, and AI calls cost time (and money on a paid provider), so
duplicates and floods matter.

## Decision

- **The API only queues, a worker runs.** `backend/src/services/aiBriefService.js::requestLeadBrief` answers 202 with a
  job id (or 200 with a cached brief); [worker.js](../../backend/src/worker.js) runs jobs through
  `backend/src/services/aiJobService.js::startWorker`.
- **State lives in MongoDB, not in a process.** One atomic `findOneAndUpdate` in
  `backend/src/services/aiJobService.js::claimNext` claims the oldest queued job (or one whose lease ran out), sets
  `lockedBy`, `lockedUntil` and `attempts + 1`.
- **Lease and heartbeat.** `backend/src/services/aiJobService.js::runJob` renews the lease every third of its length while
  the call runs. A heartbeat that finds the job taken aborts the call and writes nothing; the final write is conditional on
  still holding the job, in one transaction with the brief.
- **Crash recovery.** A dead worker's lease expires and another claims the job; `backend/src/services/aiJobService.js::MAX_ATTEMPTS`
  is 2, and `backend/src/services/aiJobService.js::reapExpired` fails a job whose second lease also ran out.
- **Single-flight and limits.** A partial unique index on `{ orgId, key }` for active states
  (`backend/src/models/AiJob.js::ACTIVE_STATES`) joins duplicate requests to one job; the per-org and per-lead hourly limits
  count rows in MongoDB, so every replica shares them.

## Alternatives rejected

- **Call the AI service inside the request.** Holds a connection for up to 90 s and repeats the call on every retry.
- **An in-process queue (or BullMQ on Redis).** The first loses jobs on restart and cannot be shared by replicas; the second
  adds a service to run and pay for. MongoDB is already there and a job per brief is low volume.
- **Locks without a lease.** A crashed worker would hold a job forever.

## Consequences

- Latency includes the idle poll (`AI_WORKER_POLL_MS`): queue p95 about 0.5 s at 500 ms poll on the fake provider
  ([docs/ai.md](../ai.md#the-job-queue)).
- Shutdown finishes the job in hand, then exits; compose gives the worker a 100 s grace.
- The `/api` rate limiter stayed per process when this was written, by measurement (a Mongo store added 14 to 27% to the lead list's p95). [ADR 0028](0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md) replaced it with a shared one that costs nothing measurable.

## Proof

- `backend/tests/ai-jobs.test.js::"two workers racing for one job: exactly one claims it (50 runs)"`
- `backend/tests/ai-jobs.test.js::"killed after its claim: another worker reclaims the job after lockedUntil, and attempts becomes 2"`
- `backend/tests/ai-jobs.test.js::"a heartbeat keeps a long job: a 2.5 s call on a 1 s lease is never reclaimed"`
- `backend/tests/shared-state.test.js::"share the single-flight: 8 concurrent requests for one brief"`
