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
