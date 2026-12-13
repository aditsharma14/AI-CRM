# MongoDB Atlas M0: what fits, what limits

Measured, not estimated: `BENCH_DEALS=20000 BENCH_USERS=500 node scripts/bench/seed.mjs`, then
`node scripts/bench/m0-size.mjs` (the `dbStats` and `collStats` of the seeded database). No Atlas account was created; the
M0 limits are from MongoDB's documentation (sources below). Machine: the bench machine of [k6.md](k6.md) (the run records
power and CPU in its output).

## What Atlas counts

M0's 512 MB is **uncompressed BSON documents plus their indexes** (`dataSize + indexSize`), not the compressed size on disk
(`storageSize`). For this seed: data 53.5 MB + indexes 29.4 MB = **82.9 MB**; WiredTiger stores it in 18.9 MB on disk, which
is not the number that counts.

| Collection | Documents | Data MB | Index MB | Data + index MB | Bytes per document |
|---|---|---|---|---|---|
| leads | 110,000 | 28.5 | 18.1 | 46.6 | 424 |
| activities | 55,000 | 13.6 | 5.3 | 18.9 | 343 |
| deals | 21,000 | 5.6 | 3.8 | 9.4 | 448 |
| logs (audit) | 22,500 | 5.0 | 1.5 | 6.5 | 290 |
| companies | 3,000 | 0.5 | 0.4 | 0.9 | 307 |
| users | 600 | 0.2 | 0.1 | 0.3 | 494 |
| deal stage totals | 292 | 0.0 | 0.0 | 0.1 | 271 |
| organizations | 51 | 0.0 | 0.0 | 0.1 | 1,308 |

## How much fits

- **One lead with its share of the rest** (0.5 activities, 0.19 deals, 0.2 audit entries per lead in this seed): 82.9 MB /
  110,000 = **about 750 bytes**, of which 40% is indexes.
- **Budget: 70% of 512 MB = 358 MB**, the rest for growth, the outbox (30-day TTL), idempotency records and AI job rows that
  the seed does not have. 358 MB / 750 B = **about 475,000 leads** with their activities and deals.
- **By org:** an org like the 200-lead small orgs of the seed costs about 150 KB, so about **2,400 such orgs**. An empty org
  (organization, owner, default stage counters) is about 4.5 KB, so storage is never what limits sign-ups.
- The rate-limit counters (`ratelimitcounters`) are a few hundred bytes per visitor per window and a TTL index removes them
  a minute after the window ends.

## What limits first: operations per second, not storage

M0 throttles at **100 operations per second**. Measured from `opcounters` around k6 runs with one VU (all operations
counted, transactions' begin and commit included): **6.1 operations per read request, 4.8 per lead write, 7.0 per request in
the mixed scenario**. So M0 serves roughly **16 read requests/s, 20 writes/s or 14 mixed requests/s**, against 170 to 290
requests/s that one API process can do on the bench machine. The shared limiter adds about 0.1 operation per request (one
flush per batch of 10 at the default limit; one per request only for limits under 20).

## M0 limits

Source: [Atlas free cluster limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/), read for this
phase.

| Limit | M0 | What it means here |
|---|---|---|
| Storage | 512 MB (documents + indexes) | about 475,000 leads at 70% |
| Connections | 500 | the Node driver's default pool is 100 per process (driver default, not set in this repo), so an API plus workers can reach it with 5 processes; set `maxPoolSize` when deploying there |
| Operations | 100 per second, excess throttled | the binding limit: about 14 to 20 requests/s |
| Data transfer | 10 GB in and 10 GB out per rolling 7 days | not reached by a demo |
| Databases and collections | 100 and 500 | this app uses one database and about 30 collections |
| Aggregation | 50 stages, 32 MB in-memory sort, `allowDiskUse` ignored, no server-side JavaScript | the app's pipelines are far below this |
| Index builds | no rolling index builds | `sync-indexes.js --apply` blocks briefly; fine at demo size |
| Metrics shown | Connections, Logical Size, Network, Opscounter; no Performance Advisor, no Real-Time Performance Panel, no log download, no host (CPU, memory) metrics | the app's own `/metrics` and the pino logs are the observability there |
| Inactivity | paused after 30 days with no connections | the demo needs a periodic visit |
| Version, auth | MongoDB 8.0; SCRAM-SHA1, X.509 or AWS IAM | the app's connection string must use SCRAM |
| Backups | private preview only | the demo seed must be re-creatable by a script |
| Per project | one free cluster | |

**Not listed as restricted on those pages, to verify in phase 11 rather than assume:** multi-document transactions (lead
convert, every CRM write with its audit entry uses one) and TTL indexes (outbox, idempotency, rate-limit counters). The app
needs a replica set; Atlas M0 is one, but this was not run there.

## The demo seed for phase 11

**One showcase org of 5,000 leads with its proportional activities (2,500), deals (1,000) and audit entries, plus three small
orgs of 200 leads: about 4.5 MB, under 1% of the 512 MB.** Enough rows for pagination, search, the board and the dashboard to
behave like the real thing, a lead list that stays on the indexes (28 ms p95 at 100k, so far less here), and nearly all of the
storage left for what visitors write. The seed must be a script (no backups on M0). The number to watch is the 100
operations/s: the demo should be one visitor's worth of traffic, and the app's own limiter (100 requests/minute per visitor
by default) already keeps one visitor under about 10 ops/s.
