# What the outbox costs

`node scripts/bench/seed.mjs && node scripts/bench/write.mjs <label>`: `PATCH /leads/:id` on the 100k-lead bench database
([bench/sde1-baseline.md](sde1-baseline.md)), api started the production way, a 5 s warm-up then 3 runs of 10 s, median
reported. The database was a local single-node replica set (the write path needs transactions). Raw:
`bench/results/p7-write-*.json`. Same machine as the other bench reports.

| Variant | 1 connection p50 / p95 ms | req/s | 10 connections p50 / p95 ms | req/s |
|---|---|---|---|---|
| A: before the outbox | 5 / 7 | 166 | 10 / 13 | 950 |
| B: outbox, version read from the last event (first design) | 8 / 10 | 120 | 17 / 21 | 565 |
| C: outbox, version from the record's own `$inc` | 15 / 16 | 64 | 31 / 33-34 | 316 |
| D: C with the event write switched off (control, same session as C) | 15 / 16 | 64 | 31 / 33 | 322 |

## Reading it

- **Compare within a session.** A and B ran together; C and D ran later, after the machine had slowed (D is the same code
  as before the outbox for practical purposes and takes 15 ms where A took 5), so C against A means nothing.
- **B cost 3 ms at one connection and 8 ms at ten (+60% p95, -40% throughput).** The extra reads were the version lookup
  and the read-back of the record for the payload.
- **C against D, same session: no difference beyond noise** (p95 33-34 against 33 ms, 316 against 322 req/s, about -2%).
  The version now rides on the record's own update and the payload is the record the write already returned, so the
  event costs one insert and nothing else. That is well under the 25% line, so nothing is kept to document as a drop.
- **What it did not measure**: A against C on a quiet machine. Re-run `write.mjs` with and without the event write
  (`bench/results/p7-write-control.json` was made by skipping `emitForWrite`) when the machine is in its fast state.
