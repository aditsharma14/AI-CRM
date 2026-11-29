# Login under a burst: which password hasher

**Question:** 50 people log in at the same instant. How long does each wait, and does the server stay responsive to
everyone else? Measured for the hasher the app had (`bcryptjs`, pure JavaScript) and two native ones.

**Result:** `bcryptjs` held the event loop for up to 4.5 s and took about 5.8 s at p95. Native `bcrypt` took about 1.3 to
1.7 s and held the loop for under 100 ms. The app now ships native `bcrypt` (A2, see its WORKLOG entry).

## Setup

- **Machine:** AMD Ryzen 7 8840HS, 16 threads, 31 GB, Windows 11 (10.0.26200), Node 24.16.0. One machine runs the API,
  an in-memory MongoDB replica set and the load generator (as a separate process), so absolute numbers are this laptop's.
- **Command** (repo root; `<dir>` is a folder where `bcryptjs` / `argon2` were installed with `npm install`):

  ```
  node scripts/bench/login.mjs <label>                                         # the app's own hasher
  HASHER=bcryptjs HASHER_DIR=<dir> node scripts/bench/login.mjs <label>
  HASHER=argon2   HASHER_DIR=<dir> node scripts/bench/login.mjs <label>
  ```

- **What it does:** 50 accounts, one correct login each, all sent at once from a separate process (each from its own
  `X-Forwarded-For`, so the throttle sees 50 addresses). One warm-up burst is discarded, then 5 bursts. Latency is
  measured by the client per request; event-loop delay by `perf_hooks.monitorEventLoopDelay` (1 ms resolution) inside
  the API process during each burst. Every number below is over the 5 bursts: latencies pooled, loop delay the worst burst.
- **Versions:** `bcryptjs` 3.0.3, `bcrypt` 6.0.0 (native, prebuilt, cost 10), `argon2` 0.45.2 (argon2id, the library's
  default parameters, not tuned).

## Final runs (`bench/results/a2-login-*.json`)

| Hasher | p50 | p95 | max | loop delay p99 | loop delay max | client retries |
|---|---:|---:|---:|---:|---:|---:|
| `bcryptjs` | 5,628 ms | 5,775 ms | 5,791 ms | 3,741 ms | 3,741 ms | 1 |
| `bcrypt` (native, **shipped**) | 941 ms | 1,664 ms | 1,926 ms | 28 ms | 98 ms | 0 |
| `argon2` | 1,431 ms | 2,586 ms | 2,795 ms | 28 ms | 82 ms | 0 |

**Run-to-run spread.** Each hasher was run more than once while the harness was being built:

| Hasher | p95 across runs | loop delay max across runs |
|---|---|---|
| `bcryptjs` | 5,710 to 5,957 ms (4 runs) | 3,741 to 4,639 ms |
| `bcrypt` (native) | 1,311 to 1,664 ms (3 runs) | 27 to 98 ms |
| `argon2` | 2,151 to 2,586 ms (3 runs) | 68 to 82 ms |

The ordering never changed. `bcryptjs`'s loop stall is its whole burst: a single-threaded hash runs on the same thread
that serves every other request. Native hashing runs on libuv's thread pool (4 threads by default), so the loop stays
free and latency is bounded by the pool, not by the loop.

## Decision

- **Switch to native `bcrypt`:** about 3.5x lower p95 and a loop stall of tens of milliseconds instead of seconds.
- **No migration:** it reads the `$2a$` and `$2b$` hashes `bcryptjs` wrote (tests with both in
  [login-hashing.test.js](../backend/tests/login-hashing.test.js)) and writes the same format at the same cost.
- **Not `argon2`:** slower than native bcrypt here, and it cannot verify existing hashes, so every user would need a
  rehash on their next login. Its parameters are untuned; a tuned run could close part of the gap, but there is no
  number that justifies the migration.
- **Guard:** a backend test fails if 20 simultaneous logins hold the loop for more than 250 ms.

## Limits of this measurement

- One machine, one run configuration; the thread pool size (`UV_THREADPOOL_SIZE`, default 4) and the container's CPU
  limit will change the native numbers on a server.
- Only the login request, correct passwords only. Wrong passwords cost the same bcrypt compare.
- The load generator crashed on its own now and then on Windows (exit code 0xC0000409) and the cause was not found. The
  harness throws the crashed burst away and runs it again, and records how many times in `clientRetries`; the
  discarded burst's logins are in none of the numbers above.
- Not measured: Alpine/Linux (the production image), where the native module is the musl build. The CI `docker` job
  builds the image and logs in through it.
