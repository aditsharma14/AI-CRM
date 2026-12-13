# Drill: the worker dies and nobody notices (2026-12-13)

A blameless write-up of a drill that was **run**: `node scripts/chaos/drill.mjs worker-down`, on a laptop, with separate api,
worker and AI-service processes (fake provider) over a local MongoDB replica set. No Prometheus or Grafana was running, so
alert timings below are read from the rules, not observed. Runbook under test: [worker-stuck](../worker-stuck.md).

## What happened

| Time | Event |
|---|---|
| t+0.0 s | AI service and API start; an organization is registered |
| t+1.9 s | Worker starts. A first brief is queued and finishes (baseline: 1.7 s) |
| t+3.6 s | **Worker killed** (hard kill, no cleanup). The API and the AI service are fine |
| t+4.6 s | Ten users ask for a brief: every request is answered 202 with a job id, as usual |
| t+14 to t+45 s | Queue stats: 10 queued, 0 running, the oldest waiting 11, 21, 31, 41 s. The gauge `ai_job_oldest_queued_age_seconds` reads the same (10.7, 20.8, 30.8, 40.8) |
| t+44.8 s | Runbook step 4 (restart the worker) |
| t+46.9 s | Queue empty, 2.2 s after the restart |
| t+48.5 s | All 10 jobs `done`; none failed, none run twice (attempts stayed at 1); gauge back to 0 |

## Impact (simulated)

Ten briefs waited about 41 s. Nobody got an error: the user's screen would have said "generating" the whole time.

## What went well

- Restarting a worker is safe, as the runbook claims: nothing lost, nothing duplicated, drained in 2.2 s.
- The gauge behind the alert moves exactly as the rule expects.

## What did not

- **Detection is slow and silent.** From the rules: `BriefQueueStuck` fires when the oldest job is over 300 s for 5 minutes,
  so at least 10 minutes after the death. The faster signal is `TargetDown` for the worker (3 minutes), if Prometheus scrapes
  the worker's metrics port. The runbook did not say that; it does now (step 0).
- **The user is told nothing.** A queued brief looks the same as a healthy one that is slow.

## Actions

| Action | Status |
|---|---|
| Runbook: say how the failure is found and which alert is the fast one | Done in this change |
| Decide whether `BriefQueueStuck` should page at all, or only ticket, now that `TargetDown` covers a dead worker; its 10 minutes protect against a slow AI service, which is a different failure | Open |
| Show "waiting for a worker" in the UI when a job has been queued longer than a few seconds | Open (not designed) |
| Run the same drill with Prometheus and the alert rules loaded, and record when each alert fires | Open: needs Docker, which this machine does not have |
