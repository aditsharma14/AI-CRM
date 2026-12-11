# What the outbox costs

`node scripts/bench/seed.mjs && node scripts/bench/write.mjs <label>`: `PATCH /leads/:id` on the 100k-lead bench database
([bench/sde1-baseline.md](sde1-baseline.md)), api started the production way, a 5 s warm-up then 3 runs of 10 s, median
reported. The database was a local single-node replica set (the write path needs transactions). Raw:
`bench/results/p7-write-before.json` and `bench/results/p7-write-after.json`. Same machine as the other bench reports.

| Variant | 1 connection p50 / p95 ms | req/s | 10 connections p50 / p95 ms | req/s |
|---|---|---|---|---|
| before the outbox | 5 / 7 | 166 | 10 / 13 | 950 |
| with the outbox event in the write's transaction | 8 / 10 | 120 | 17 / 21 | 565 |

## Reading it

- **A write now does two more things in its transaction**: it reads the record back and reads the aggregate's last event
  version, then inserts the event. That is about 3 ms more at one connection and 8 ms more at ten (p95), a write that
  was already doing the audit insert and the counter updates.
- **Throughput under ten connections falls by about 40%**, which is the price of a third document per write in one
  transaction. It stays far above what one tenant's users produce by hand.
- **Not reduced yet**: the version lookup and the read-back could each be dropped (a counter on the aggregate, the
  payload taken from the write's result). Neither is done; this is the honest first number.
