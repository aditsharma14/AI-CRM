# What tracing costs

`node scripts/bench/seed.mjs && node scripts/bench/tracing.mjs`: the lead list and the pipeline board on the 100k-lead
bench database ([bench/sde1-baseline.md](sde1-baseline.md)), api started the production way (`node --import
./src/telemetry/register.js src/server.js`), 10 connections, a 5 s warm-up then 3 runs of 10 s, median reported. Spans go to a
local sink that accepts and drops them, so this is the cost of making and exporting spans, not of a collector. Raw:
`bench/results/tracing-*.json`. Machine: Ryzen 7 8840HS, 16 threads, 31 GB, Windows 11, Node 24; the load generator shares it.

| Variant | Lead list p50 / p95 ms | req/s | Board p50 / p95 ms | req/s |
|---|---|---|---|---|
| tracing off (first run) | 17 / 26 | 537 | 169 / 224 | 57 |
| tracing on, sampler 1.0 | 19 / 34 | 461 | 188 / 237 | 52 |
| tracing on, sampler 0.1 | 22 / 32 | 429 | 173 / 220 | 56 |
| tracing off (second run, the drift) | 16 / 25 | 551 | 172 / 265 | 55 |

## Reading it

- **The 5% target is not met on the lead list**, and this report does not pretend otherwise: p95 goes from about 25.5 to 34 ms
  at sampler 1.0 (+33%) and to 32 ms at 0.1 (+25%); throughput drops 14% and 20%. That is 6 to 8 ms per request on a
  request that takes 20 ms.
- **Sampling barely helps**, because the cost is mostly not in recording spans: the HTTP, Express and MongoDB
  instrumentations wrap every request and every query whether or not the trace is kept, and a 0.1 sampler only skips the
  export.
- **The board is within the noise.** Its p95 spread across runs is 211-239 ms off and 224-270 ms on; the second "off" run
  measured 265 ms. A 170 ms request does not feel 6 ms.
- **The measurement is noisy at this size**: the three runs of one variant span 23-28 ms (p95) when tracing is off. A follow-up
  that turned instrumentations off one at a time ranged from 27 to 34 ms with spreads as wide as the differences, so it
  could not say which one costs most; HTTP alone was indistinguishable from off.
- **What to do with it:** tracing is off by default. Turn it on where a request taking 7 ms longer is acceptable, or keep it
  on and drop the detail with `OTEL_NODE_DISABLED_INSTRUMENTATIONS=express,mongodb` (HTTP and fetch spans only). The metrics
  need none of this: the counters were recorded in every variant above, including "off".

## Per instrumentation (phase 9)

`TRACING_VARIANTS=… node scripts/bench/tracing.mjs`: tracing off, then one instrumentation on (the others disabled with
`OTEL_NODE_DISABLED_INSTRUMENTATIONS`) at sampler 1.0, each bracketed by off runs, 3 runs of 10 s per variant, median
(min–max). Seed: 110,000 leads. Raw: `bench/results/tracing-p9-*.json`, `tracing-p9s-*.json` (each file records the machine:
AC power, Balanced plan; **CPU performance ranged 62–96% between runs**, so compare each variant with the off runs next to it,
not with the first one).

| Variant | Lead list p95 ms | req/s | Board p95 ms | req/s |
|---|---|---|---|---|
| off (1) | 38 (35–69) | 352 | 302 | 50 |
| HTTP only | **50** (41–59) | 305 | 286 | 46 |
| off (2) | 32 (28–33) | 523 | 338 | 46 |
| Express only | 36 (33–42) | 362 | 314 | 38 |
| off (3) | 34 (31–35) | 379 | 245 | 52 |
| MongoDB only | 34 (33–45) | 370 | 266 | 50 |
| off (4) | 34 (33–34) | 378 | 253 | 51 |
| all three | **47** (47–48) | 306 | 241 | 50 |
| off (5) | 34 (31–46) | 379 | 204 | 56 |

Second set (lead list only): off 37, **HTTP only at sampler 0.1: 34**, off 34, Express + MongoDB at 1.0 (HTTP off): 34, off 33
(p95 ms; req/s 351, 366, 412, 374, 389).

- **HTTP is the cost** (+40% p95 and −20% throughput at sampler 1.0, over the 10% line); Express and MongoDB are inside the noise.
  This corrects the phase 6 note that could not isolate it.
- **Decision:** sample. The default `OTEL_TRACES_SAMPLER_ARG` is now 0.1, where HTTP alone measured level with off. Phase 6
  had seen 0.1 cost +25%; the machine drifted between those runs, so read "level with off" as "not distinguishable from noise".
  Recorded in [known-issues](../docs/known-issues.md).
