# Worker stuck

**Shows as:** `BriefQueueStuck` (the oldest queued brief job is over 5 minutes old), `JobLeasesExpiring` (more than 3
leases lost in 15 minutes), `TargetDown` for job `worker`, webhooks not arriving, imports not progressing.

A worker is stateless: its jobs live in MongoDB with a lease ([ADR 0006](../adr/0006-ai-job-queue-with-lease.md)), so
**restarting a worker is always safe**. A job it held is taken over when the lease runs out, and runs once.

0. **How you find out.** `TargetDown` for job `worker` pages after 3 minutes (the metrics port stops answering).
   `BriefQueueStuck` needs the oldest job to be over 5 minutes old for 5 more minutes, so it pages after at least 10.
   Users see nothing wrong meanwhile: the brief request is answered 202 and the job just waits
   ([drilled](drills/2026-12-13-worker-down.md)).
1. **Is a worker alive?** `docker compose ps worker`. The container health check reads a heartbeat file
   ([worker-health.js](../../backend/scripts/worker-health.js)); a worker that is up but unhealthy stopped its loop.
2. **What is it doing?** `docker compose logs --tail 100 worker`. A repeating error is the cause. `webhook relay: tick failed`
   points at MongoDB or an endpoint; a brief that never finishes points at the AI service ([AI down](ai-down.md)).
3. **Leases expiring but workers alive.** The AI call is slower than `AI_JOB_LEASE_MS`, so another worker takes the job
   while the first is still running. Check the AI service's latency before raising the lease.
4. **Restart.** `docker compose restart worker`, or scale: `docker compose up -d --scale worker=2`. Nothing is lost: queued
   and leased jobs, undelivered webhook events and import jobs all resume.
5. **Not resuming.** A job in state `running` with an old lease is reclaimed by the next tick; if it is not, the worker is
   not ticking (step 1). `AI_ENABLED=false` makes brief and score jobs refuse by design.

**Over when:** the oldest-age gauge on the jobs dashboard falls back under a minute and the alert resolves.
