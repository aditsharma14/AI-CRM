# Queue backlog

**Shows as:** `JobCompletionBurnRate*` (briefs not done within 120 s of being queued), a growing "oldest queued age" on the
jobs dashboard, users waiting on "Generating brief".

1. **Wait or run?** The jobs dashboard separates *queue wait* (depth, oldest age) from *run time* (job duration by
   outcome). Deep queue and normal run time: too few workers. Normal queue and long run time: the AI service or its model.
2. **Too few workers.** `docker compose up -d --scale worker=N`. A worker runs one job at a time per loop; the measured
   throughput per worker count is in [capacity.md](../capacity.md). More workers raise MongoDB load: watch it.
3. **Slow AI.** [AI down](ai-down.md). On a CPU the model's load time dominates; `OLLAMA_KEEP_ALIVE` keeps it loaded.
4. **A flood from one organization.** Per-org AI limits answer 429 `AI_RATE_LIMITED` before a job is queued (the limits
   are in [ai.md](../ai.md)); the queue is first come first served, so one organization's burst below its limit still
   delays the others: that is a known property, not a fault.
5. **Single-flight.** Asking again for a brief that is queued or running returns that job; repeated clicks do not add jobs.

**Over when:** the depth is back to near zero and the burn-rate alert resolves.
