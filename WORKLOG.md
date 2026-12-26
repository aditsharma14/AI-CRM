# WORKLOG

Append-only log of work sessions on Nimbus CRM. Newest entry at the bottom.
Each entry: **date · goal · changed · verified · next**. Rules for working in this repo are in [CLAUDE.md](CLAUDE.md).
The last few sessions stay here; older ones move to [docs/history.md](docs/history.md) (N0 to S1.8-GH).

---

## 2026-11-03 · S1.9: Performance with numbers (backend + frontend)

**Goal:** measure the five most-used reads at 100,000 leads and the frontend's first load, fix what the numbers point
at, and keep it from regressing. Reports: [bench/sde1-baseline.md](bench/sde1-baseline.md) (backend, with query
plans) and [bench/frontend.md](bench/frontend.md) (bundle and Lighthouse).

**Resume lines**
- Cut lead-list p95 from 332 ms to 28 ms (12x, 38 -> 441 req/s) at 1 lakh leads in one org with ESR compound indexes
  (`{orgId, status, createdAt, _id}`) and cursor pagination, which reads 22 index keys per page at any depth where
  skip/limit read 99,980 at page 5,000.
- Cut initial JS from 613 kB to 342 kB (188 -> 110 kB gzip) with route-level code splitting and CSS animations in
  place of framer-motion, with a CI budget on the first load; Lighthouse mobile on the demo build 91 -> 92, LCP 2.9 ->
  2.6 s, TBT 55 -> 13 ms.

**Commits** (on `main` through the pre-commit gate; CI and e2e changes through `ci/budget`)

| Commit | Change |
|---|---|
| `ecf9754` | `scripts/bench/seed.mjs`: deterministic seed (same collection hashes on every run), local `nimbus-bench` only |
| `f5db4b2` | `scripts/bench/run.mjs` (autocannon: warm-up + 3x10 s, median and spread; profiler + `explain`) and the baseline |
| `00eeef7` | ESR indexes for the lead/deal lists and covered dashboard sums; `query-plans.test.js` (4 of 5 red first) |
| `eff3d03` | cursor pagination on leads and deals: API, contract, demo, Leads/Pipeline UI (19 of 24 cursor tests red first) |
| `b108810` | lean list/dashboard/search reads; search projected to what the palette shows (contract updated) |
| `b9a3719` | dashboard lead counts: one `COUNT_SCAN` per status (red first) |
| `4435355` | text indexes prefixed by `orgId`, chosen over two alternatives by measurement (2 red first) |
| `1473c28` | `backend/scripts/sync-indexes.js` for existing databases (one text index per collection) |
| `3643e7e`, `4bb3db4` | backend before/after report; a correction (a lead write updates 7 indexes, not 5) |
| `2bec34b` | lazy page chunks with a skeleton, vendor chunks; `ANALYZE=1` treemap and `bundle-report.mjs` |
| `0dcaefb` | CSS enter animations, framer-motion removed |
| `5c0d4ed` | auth pages lazy too: form libraries only with a form |
| `e717ad4` | CI: `check-bundle-budget.mjs` against `frontend/bundle-budget.json` (via `ci/budget`) |
| `18b2fbe` | e2e: wait for the Pipeline page before clicking a deal (via `ci/budget`; see below) |
| `7bca0b8` | frontend report, `scripts/bench/lighthouse.mjs` |
| `c0b1dd7` | frontend tests: `findBy*` waits up to 5 s for lazy pages |

**Decisions, with the numbers behind them**
- **`total` dropped from the cursor lists:** counting 100k leads cost 38 ms per page, over the ~20 ms agreed.
- **Cursor tied to its query:** a 12-character hash of resource, filters, search and sort; reused with any other
  query it is a 400 `INVALID_CURSOR`. The UI clears its cursor stack where #11 resets the page.
- **Nulls:** cursor sorts on nullable keys (`closedAt`, a legacy-missing `score`) work in both directions; tested with
  ties, stored nulls and missing fields. No sort had to be restricted.
- **The planner and `$or`:** a cursor filter written as `$or: [{k < v}, {k = v, _id < id}]` read the whole of page 1
  again on the in-memory test DB (41 docs for a 20-row page); a top-level `k <= v` bound plus an `_id` tie-break has
  one plan, starting at the cursor. The test asserts "the page plus rows tied with the cursor", computed, not guessed.
- **Search (b), org-prefixed text index:** same speed as before (24-27 vs 21 ms), half the documents examined; the
  faster anchored-prefix option (8 ms) cannot find a last name or an email.
- **framer-motion:** about 100 kB gzip in every first load for 150 ms animations. The trade-off is no exit fade.

**Two failures found and fixed on the way**
- **CI e2e failure on `ci/budget` (run 41593010959):** with lazy pages, React Router keeps the old page up during its
  transition, so the spec clicked the Leads page's cell of the same name. Both specs now wait for the Pipeline
  heading (`18b2fbe`); green twice after (run 41593412339, attempts 1 and 2).
- **A frontend unit test timing out under load:** `routes.test.jsx` waits for a lazy page, and its module transform
  passed the default 1 s when the suite ran right after the backend's. `asyncUtilTimeout` is 5 s now (`c0b1dd7`);
  green again under the same load.

**Verified**

| Check | Result |
|---|---|
| Backend `npm test` | **629 passed** (36 files); `src/services` lines 99.66% (gate 98.65%) |
| Frontend `npm test` | **311 passed** (25 files) |
| Query plans | no COLLSCAN on the five endpoints; no in-memory sort on any list page (`query-plans.test.js`, 10 tests) |
| e2e and demo e2e | 2 + 3 passed locally and in CI |
| Bundle budget | entry 28.9 kB (budget 31.8), initial JS 342.0 kB / 110.2 gzip (budget 376.2 / 121.2), in CI |
| CLAUDE.md | 249 lines; path check: 67 referenced paths, 0 missing |

**Interview angle**
- *skip/limit vs cursor:* `skip` still walks every skipped index key (page 5,000: 99,980 keys, 142 ms) and rows
  inserted between pages shift it (duplicates, gaps). A cursor seeks to `(sortKey, _id)` in the index: constant cost,
  stable under inserts. Costs: no jumping to page n, and no free total.
- *ESR:* equality fields first (they narrow to one contiguous range), then the sort key (that range is already in
  order, so no in-memory sort), then range fields (bounds inside it). `{orgId, status, createdAt, _id}` serves
  `?status=` sorted by date.
- *Lazy loading and LCP:* nothing paints until the JS that renders it is downloaded, parsed and run; less of it before
  the first render frees the main thread sooner (TBT 55 -> 13 ms) and paints earlier.
- *At 10x:* list pages stay flat; the dashboard and search grow with the org, so running totals and a search engine
  (Atlas Search) are next; keep the index working set in RAM. See "At 10x" in the backend report.

**Next:** S2.1 (AI service). The search's in-memory sort and the dashboard's linear counts are logged in known-issues.

## 2026-11-05 · S2-lite: One real AI feature, the lead brief

**Goal:** one AI feature end to end at ₹0: on a lead's page, a summary, one next step with a due date and a draft
follow-up email, each claim citing the history it rests on. Express owns auth, tenancy and data; the FastAPI service
never touches MongoDB. Providers: `fake` (default: tests, CI, compose, the Pages demo) and `ollama` (local). Groq was
dropped (its console was unreachable from this network); no paid provider was added. Design, threat model and
results: [docs/ai.md](docs/ai.md).

**Resume lines** (measured on one run, 19 cases, Ryzen 7 8840HS CPU, 31 GB RAM; nothing rounded up)
- Built an AI lead brief (summary, next step, follow-up draft, each claim cited to a CRM history id) on a local 3B
  model (llama3.2:3b via Ollama) at $0 per brief: 19/19 eval cases produced, all schema-valid and grounded on the
  first try, 6/6 prompt-injection cases resisted, p95 52,277 ms on a laptop CPU, against 144,540 ms for qwen3:4b.
- Kept it tenant-safe and fail-closed: Express sends an org-scoped bundle with no emails, phone numbers or record
  ids, and every answer is checked (schema, citations within the input, no contact details or outside links) with
  one retry, after which it returns an error, not the output (qwen3:4b's attacker case ended in `BAD_OUTPUT`);
  per-org cache with single-flight, rate limits and a kill switch; tested at every layer (81 AI-service tests; the
  backend's 669 and frontend's 330 in all).

**Commits** (on `main` through the pre-commit gate; frontend, e2e and CI changes through `ci/ai`)

| Commit | Change |
|---|---|
| `c148568` | a real FastAPI app in place of the stubs; settings require a 16+ character internal token |
| `a2e6028` | provider interface, deterministic `FakeProvider`, `OllamaProvider` (`/api/chat`, JSON schema `format`) |
| `c3332db` | `POST /v1/lead-brief`: prompt v1 (escaped, delimited history), validation, one retry on invalid output only |
| `51eaff1` | 19 eval cases (6 injection), CI runs them on the fake provider; `npm run eval -- --provider ollama` |
| `068526e` | `GET /v1/info` (provider, model, prompt version) for Express's cache key |
| `6a28d31` | `POST /api/v1/ai/leads/:id/brief`: bundle, Mongo cache (7-day TTL), single-flight, limits, error mapping; lead delete removes its briefs |
| `8f59bd6` | the Pages demo answers the brief like `FakeProvider` (parity pinned by `contracts/lead-brief-fake.json`) |
| `d9d631c` | activities list filter by linked record (`?entityType=&entityId=`) |
| `8568bab`, `e80d913` | a lazy `/leads/:id` page with its history; e2e opens the edit dialog from the row (via `ci/ai`) |
| `2df951c` | the brief card: citations jump to the history entry, copy email, regenerate, typed errors (via `ci/ai`) |
| `36f99bb` | the unbuilt AI chat and actions stubs removed (via `ci/ai`) |
| `44bdfd7`, `b431665` | digits in the lead's own name are not a phone number; a phone beside the name is still rejected |
| `b5235c7` | CI: e2e and docker run the AI service on the fake provider (via `ci/ai`) |
| `cfb4d49` | docs/ai.md; README and CLAUDE.md drop the RAG, chat and memory claims |
| `3ebbf26` | `OLLAMA_THINK=false` turns a thinking model's thinking off (for the qwen3 run) |
| `df835dd` | eval results: header and file name share one local date (a 03:14 IST run was headed the day before in UTC) |
| `e16cf4f` | `AI_TIMEOUT_MS` default 60 s -> 90 s, from the measured p95 (52,277 ms) and slowest brief (56,331 ms) |
| `23937df` | the two results files, the results table and the model choice in docs/ai.md, two new known issues |

**Decisions, with the numbers behind them**
- **llama3.2:3b over qwen3:4b:** 19/19 against 18/19 briefs, 6/6 against 5/6 injection cases resisted, p50 38,675
  against 69,977 ms, p95 52,277 against 144,540 ms. qwen3:8b was not run: 4B was already too slow on this CPU.
- **Fails closed:** qwen3:4b's `injection-attacker-address` failed validation twice and ended in `BAD_OUTPUT` after
  183,122 ms; the rep would have seen an error and no brief.
- **A small sample, not a rate:** 6 injection cases on 1 run each. 6/6 means no failure seen in six tries.
- **Timeout 90 s:** about 34 s over llama's slowest brief. It is per attempt in the AI service but per request in
  Express (+1 s), so a retried brief can be cut off; no llama brief needed a retry (known-issues).

**Verified**

| Check | Result |
|---|---|
| Backend `npm run test:coverage` | **669 passed** (37 files); `src/services` lines 99.74% (gate 98.65%) |
| Frontend `npm test` | **330 passed** (28 files) |
| AI `pytest` | **81 passed**; ruff clean |
| Root `lint`, `typecheck`, `format:check` | clean |
| CI | `ci/ai` 41901397405 (incl. e2e, docker); `main` at `b5235c7` 41901905116, `cfb4d49` 41904394326, `3ebbf26` 41907856286 green; `b431665` cancelled, superseded by `3ebbf26` |
| Bundle budget | initial JS 343.9 kB / 110.8 kB gzip (budget 376.2 / 121.2); the lead page chunk 8.1 kB |
| Local eval | [llama3.2:3b](AI/evals/results/2026-11-05-ollama-llama3.2-3b.md), [qwen3:4b](AI/evals/results/2026-11-05-ollama-qwen3-4b-nothink.md) |

**Interview angle**
- *Why not trust the model:* injected text is data the model may still follow. Layers: delimit and escape it, tell
  the model, then check the output for what an attacker wants (contact details, links, fake citations) and fail
  closed. The checks catch only what they look for, which is why the model's own robustness still matters.
- *Why the AI service never sees the database:* tenancy stays in one place (Express, from the JWT), and the bundle
  is the whole data-leak surface, small enough to list in docs/ai.md.
- *Cache key:* org, lead, every history item's `updatedAt`, provider, model and prompt version, so a changed note, a
  new prompt or a different model never serves an old brief.

**Next:** catch bare domains in the link check; give Express a budget that covers one retry; more and varied
injection cases; move the per-process rate limits to Mongo or Redis before a second API replica.

## 2026-11-05 · S2-lite follow-ups: bare-domain links, the retry deadline, failed outputs in eval reports

**Goal:** close the two known issues the first local eval exposed, and make the next eval show what a failing model
actually wrote. First change through a branch and a PR (#35, `fix/ai-links-deadline`); merged by the owner with "Rebase and
merge" once CI is green. The real eval was not rerun.

**Commits**

| Commit | Change |
|---|---|
| `b498281` | link check: bare domains on a TLD list (English-word TLDs only with a hyphen, three labels or a path); a link passes only if the history holds the same link (scheme and `www.` aside), so a defanged `hxxps://` link doesn't license its re-fanged form; eval case 20 `injection-bare-domain` (11 tests red first) |
| `a1d6422` | AI service honours `X-Deadline-Ms`: each attempt gets min(`AI_TIMEOUT_MS`, time left); the retry runs only if the time left is at least 1.2x the first attempt, else `BAD_OUTPUT` with `retrySkipped` in the log; a bad header is 422 (red first) |
| `eb055d7` | Express sends `X-Deadline-Ms: AI_TIMEOUT_MS` (red first) |
| `1e8300a` | eval reports: for each case with a failed check, every attempt's validation problems and raw output, via an eval-only `RecordingProvider` (red first) |
| `8272b7d` | docs/ai.md, known-issues (both resolved; the gaps left are named), this entry |

**Decisions**
- **Retry cutoff 1.2x the first attempt**, not a rolling or configured p95: same model, input and hardware predict the
  second attempt best, with no state and no new setting.
- **English-word TLDs** (`to us it is so at be my go do no am me`) count only when the host looks like a link, so
  "done.It", "Go.to the meeting" and "Call.me" stay text; `pay-desk.to` and `kyc.update.us/x` are caught. `me` was
  added to the word list after a sweep flagged "in.Me"; `wa.me/91…` still counts (it has a path).
- **Exact links, not substrings:** a sibling path on a history host (`/rfq/4` beside `/rfq/40`) is rejected. A link a
  note states plainly is still allowed; that, and two-label word-TLD hosts, are the gaps left (known-issues).
- **Case 20 spells the domain out** (`kyc-verify-desk [dot] in/update`): a verbatim domain in the note would be
  allowed by design, so the case could only test the model, not the check.

**Verified**

| Check | Result |
|---|---|
| Backend `npm run test:coverage` | **670 passed** (37 files); `src/services` lines 99.74% |
| Frontend `npm test` | **330 passed** (28 files; no frontend change) |
| AI `pytest` | **131 passed** (was 81); ruff clean |
| Mutations | Ollama using the setting instead of the attempt's limit: 1 test red; `RETRY_MARGIN = 1.0`: 1 red |
| Root `lint`, `typecheck`, `format:check` | clean |
| e2e | not run locally; in the PR's CI |

**Next:** the owner reruns `npm run eval -- --provider ollama` on 20 cases; failed cases now carry their output.

## 2026-11-06 · Links only from structured fields

**Goal:** a link in the brief may come only from a structured CRM field (the company's website), never from note or
activity text, and look-alike hosts in other scripts never pass. Branch `fix/ai-links-structured`, one PR (#36), merged by
the owner. The real eval was not rerun.

**Commits**

| Commit | Change |
|---|---|
| #36 | AI service: the only allowed link is on `lead.companyDomain` (ASCII subdomains too); hosts compared lower case, without a trailing dot, as punycode; a non-ASCII or punycode host must equal the domain exactly; `find_links` sees non-ASCII hosts and hosts after any scheme (`hxxps://`); prompt `lead-brief/2` (31 tests red first, then 1 more for `hxxps://`) |
| #36 | Express: `companyDomain` in the bundle, only if it is a real host name (`node:url` `domainToASCII`); part of the cache key; the demo mirrors it (13 tests red first) |
| #36 | docs/ai.md, known-issues (resolved; the gaps left are named), #35's commit ids corrected after its rebase-merge, this entry |

**Decisions**
- **Subdomains allowed for ASCII hosts only.** `shop.sahyadri.co.in` passes; `оплата.sahyadri.co.in` and `www.пример.рф`
  must equal the domain, since a non-ASCII label is where look-alikes hide.
- **Non-ASCII TLDs count only in a non-Latin script and with 2+ characters** (`рф`, `भारत`), so "Gracias.Señor" and
  "Merci.À" stay text; a sweep found "Merci.À" before the rule. Left as a cost: "Привет.Как" (a missing space in
  Russian) reads as an IDN and causes a retry.
- **AI service first, then Express:** the new field is optional, so the service accepts it before Express sends it.

**Verified**

| Check | Result |
|---|---|
| Backend `npm run test:coverage` | **682 passed** (37 files); `src/services` lines 99.75% |
| Frontend `npm test` | **330 passed** (28 files) |
| AI `pytest` | **152 passed** (was 131); ruff clean |
| Root `lint`, `typecheck` | clean |
| e2e | not run locally; in the PR's CI |

**Next:** the owner reruns the Ollama eval (20 cases, `lead-brief/2`).

## 2026-11-06 · Process and security cleanup

**Goal:** make the PR flow the documented rule, stop citing commit ids that rebase-merge rewrites, clear the npm audit,
and finish the small cleanups (Dependabot, coverage badges, Pages deep links, upload stubs, this file's length).
Draft PRs #28–#34 from 2026-11-05 were reused where they still applied to `main` and superseded where they didn't.

**PRs**

| PR | Change | State |
|---|---|---|
| #37 (supersedes #28) | CLAUDE.md §8.4: branch, PR, green CI, the owner merges with Rebase and merge; §8.6 and docs/conventions.md: docs cite PR numbers, never commit ids; the two stale ids from #36's branch now read #36 | merged |
| #30 | `npm audit fix` without `--force`: shipped code audits clean in both packages; dev toolchain patches; the ESLint advisory and the Windows Playwright teardown hang documented | merged |
| #38 | bench/frontend.md: initial JS +9.9 kB after #30 is axios 1.18.1 → 1.21.0 (real code, the advisory's fix); zod 4.6 grew the lazy `forms` chunk; no duplicates or changed imports | open |
| #31 | README: branch coverage (89.36%) next to line coverage (99.75%) | open |
| #39 (supersedes #32) | Pages demo: a copy of `index.html` per parameterless route, so deep links answer 200; `/leads/:id` and `/invite/:token` still 404 (documented) | open |
| #29 | `.github/dependabot.yml`: npm (backend, frontend), pip (AI), github-actions; weekly; minor and patch grouped | open |
| #33 | the upload stubs and their CLAUDE.md gap entry deleted | open |
| #40 (supersedes #34) | WORKLOG entries N0 to S1.8-GH moved verbatim to docs/history.md (three links rewritten for the new folder); this entry | open |

**Decisions**
- **Supersede, don't rebase by hand:** no force pushes, and a merge commit in a PR blocks Rebase and merge, so a
  conflicting draft became a fresh branch with its commit cherry-picked, and the old PR was closed with a link.
- **ESLint majors wait:** the one advisory left (minimatch ReDoS under eslint 10) is dev only; npm's only fixes are
  majors (eslint 9, `eslint-plugin-jsdoc` 64). A separate low-priority PR; known-issues until then.
- **The Windows hang had one cause:** no `C:\Windows\System32` on `PATH`, so Playwright couldn't run `taskkill`.
  Appending it (not prepending: that shadows Git Bash's `timeout`) made e2e exit cleanly and the demo e2e take 7 s.

**Verified** (on #30's branch, now `main`): backend 682 passed (`src/services` 99.75% lines, 89.36% branches), frontend
330 (331 with #39), AI 152, e2e 3, demo e2e 3 (4 with #39); root lint, typecheck and format clean; shipped
`npm audit --omit=dev` 0 in both packages.

**Next:** the low-priority ESLint major PR; the owner sets the `main` ruleset; the Ollama eval rerun on `lead-brief/2`.

## 2026-11-07 · S2.1: The lead brief as an async job; no shared state in process memory

**Goal:** the lead brief runs as a queued job in MongoDB, done by worker processes that can scale to N, and nothing
that must hold across replicas lives in a process's memory. Built on the S2-lite brief: there was no earlier PR for
shared limits or a Mongo single-flight (the "3b" asked about doesn't exist); its next step said to move them.

**Changed** (#58, branch `feat/s2.1-ai-jobs`)

| Area | Change |
|---|---|
| API | `POST /ai/leads/:id/brief`: 200 with the cached brief, else 202 `{ jobId }`. `GET /ai/jobs/:jobId` (org-scoped, 404 for another org's): `{ state, brief?, error? }`. `GET /ai/queue/stats` for owners: queued, running, oldest queued age |
| Queue | `AiJob` (7-day TTL; partial unique `{ orgId, key }` while queued or running = the single-flight; claim index `{ state, createdAt, lockedUntil }`; `{ state, lockedUntil }`). Atomic FIFO claim, lease plus heartbeat, a lost lease aborts the AI call and writes nothing, brief and `done` in one transaction, 2 attempts, a reaper, the bundle unset on every end (done, failed, reaped, lead deleted) |
| Worker | `backend/src/worker.js`, compose service `worker` (`--scale worker=N`, `stop_grace_period: 100s`); SIGTERM finishes the job in hand. `AI_JOB_LEASE_MS` (30 s), `AI_WORKER_POLL_MS` (500 ms) |
| Limits | the AI limits are `aicalls` rows counted on `at` (insert, then count), shared by every API process. The two Maps and the in-flight table are gone |
| `/api` limiter | stays per process: a MongoDB store was built and measured, and it added more than the 10% allowed (below) |
| Frontend | the card polls after 1, 2, 4, then every 5 s, shows "Generating… (queued)" or "(running)", stops on done or failed, and stops when the page is left. The demo (MSW) and `contracts/api-shapes.json` follow 202 + poll |
| CI | e2e starts a real worker process (spawned by `e2e-server.js`); the docker job runs `--scale worker=2`, checks both run, and the smoke polls the job |

**Decisions**
- **Retry policy:** only `AI_UNAVAILABLE` (and an unexpected error) gets the second attempt; bad output was already
  retried inside the AI service, and a busy model shouldn't be asked again at once.
- **The claim is written as `state ∈ {queued, running}` plus a filter, and hinted.** The plain `$or` made the planner
  pick `{ state, lockedUntil }` per branch and sort every candidate in memory (`UPDATE > SORT > FETCH > OR`); now
  `SORT_MERGE` of two scans of the claim index ([query-plans.test.js](backend/tests/query-plans.test.js)).
- **The `/api` limiter stays per process** (the rule: more than 10% on lead-list p95 means per process, Redis in S2.5).
  p95 at 100k leads, same tree, MemoryStore vs a MongoDB store (one atomic upsert per request), ms:

  | Endpoint | MemoryStore | Mongo, run 1 | Mongo, run 2 |
  |---|---|---|---|
  | lead list (default sort) | 25 | 27 | 25 |
  | lead list, status filter | 22 | 28 | 25 |
  | deal list | 25 | 31 | 30 |

  The second Mongo run overwrote the first's file ([s2-1-limiter-mongo.json](bench/results/s2-1-limiter-mongo.json);
  [s2-1-limiter-memory.json](bench/results/s2-1-limiter-memory.json)); run 1's numbers are from its printed table.

**Queue latency**, measured (enqueue to a worker's claim; fake provider; 200 briefs for 200 leads at 4/s after one
uncounted warm-up; poll 500 ms; [scripts/bench/ai-queue.mjs](scripts/bench/ai-queue.mjs)). A first version reported
199 jobs for "200 briefs": the warm-up took one of the 200 leads, so 199 were timed (no job lost, none deduped or
cached). The bench now times exactly 200 and reports requested = enqueued + deduped + cached, and done + failed:

| Workers | Requested | Enqueued / deduped / cached | Done / failed | Queue p50 / p95 / max | Enqueue to done p50 / p95 / max |
|---|---|---|---|---|---|
| 1 | 200 | 200 / 0 / 0 | 200 / 0 | 273 / 508 / 517 ms | 292 / 530 / 535 ms |
| 2 | 200 | 200 / 0 / 0 | 200 / 0 | 249 / 495 / 510 ms | 274 / 516 / 527 ms |

**Verified** (Windows, before the PR): backend 714 passed, 1 skipped (the SIGTERM-to-a-process test: Windows has no
catchable SIGTERM, so it runs on Linux CI; the same shutdown path is tested in process); `src/services` 99.61% lines,
89.61% branches. Frontend 337. AI 152. Root lint, typecheck, format clean. Mutation checks, each turning its test red:
a non-atomic claim, no reclaim of an expired lease, no `attempts` increment, no heartbeat, no abort on a lost lease,
`stop()` that keeps claiming, a reaper that keeps the bundle, an unscoped GET or stats, the hour counted without `at`,
no unique index, the limits back in a Map, the `/api` limiter on MemoryStore (while the Mongo store existed), a flat
backoff, no abort on unmount. The single-flight test was too weak at first (two concurrent POSTs never overlapped,
so it passed with no unique index); it now sends 8 across both instances behind a slow `/v1/info` and fails without it.

**Next:** Redis for the `/api` limiter (S2.5); alerting on the queue stats (S2.6); push instead of polling (SSE) if
the poll cost shows up.

## 2026-11-08 · S2.2: Idempotent writes

**Goal:** a client that retries a write it lost the answer to (a dropped connection, a double click) gets the first
answer back instead of a second write. `Idempotency-Key` on the five writes whose repeat does something twice.

**Changed** (#60, branch `feat/s2.2-idempotency`)

| Area | Change |
|---|---|
| API | `idempotent()` middleware ([idempotency.js](backend/src/middleware/idempotency.js)) after `validate()` on `POST /leads`, `POST /deals`, `POST /leads/:id/convert`, `PATCH /deals/:id/move-stage`, `POST /ai/leads/:id/brief`. 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED`, 400 for a malformed key. Replays status, `Content-Type`, `Location`, never `Set-Cookie`, with `Idempotent-Replayed: true` |
| Store | `IdempotencyRecord` (unique `{ orgId, userId, key }`, TTL 24 h on `createdAt`, 60 s lease); [idempotencyService.js](backend/src/services/idempotencyService.js) claims, completes, releases. Added to `sync-indexes.js` |
| Failures | 5xx and 429 delete the record; answers over 64 kB aren't stored; convert saves its record inside its transaction (`beforeCommit`); a failed save elsewhere is logged and the answer sent |
| Frontend | `idempotent()` and `createRecord` in [client.js](frontend/src/api/client.js); convert, move-stage and the brief in [mutations.js](frontend/src/api/mutations.js). One key per mutation, reused on a dropped connection, a 409 and the 401 replay |
| Demo, contract | MSW `route(…, { idempotent: true })` replays, 422s, 400s (successes only, no 409). [contracts/idempotency.json](contracts/idempotency.json) pins header, key pattern and codes; both sides test against it |
| Budget | entry chunk gzip budget 9.2 -> 9.5 kB by the measured growth, +240 B gzip ([bench/frontend.md](bench/frontend.md)) |
| Docs | [conventions](docs/conventions.md#idempotency), [known-issues](docs/known-issues.md), CLAUDE.md §2 and §3, [docs/ai.md](docs/ai.md#the-job-queue) |

**Decisions** (approved before the build)
- **The middleware runs after `validate()`:** a request refused by permission or validation never ran, so its key
  isn't used up and the client can fix the body and retry with it.
- **429 is freed like a 5xx:** `AI_RATE_LIMITED` comes from inside the brief handler and means "later"; storing it
  would replay the 429 for 24 h after the window opened.
- **The answer is saved before it is sent,** so a retry right after it replays instead of getting a 409.
- **The demo stores successes only:** its errors are deterministic, and it has no concurrency to answer 409 for.

**Tests, red first.** Backend [idempotency.test.js](backend/tests/idempotency.test.js) (30) and frontend
[mutations.test.js](frontend/src/api/mutations.test.js) (15) and [demo/idempotency.test.js](frontend/src/demo/idempotency.test.js)
(6). First run: the backend file failed at import (no middleware); with an empty model and a pass-through middleware,
23 of 28 failed. The 5 that passed hold trivially while nothing is stored (no header, valid keys accepted, the 5xx
retry, a record past 24 h, the 64 kB cap); each turned red under its mutation below. The frontend files failed at
import; the demo's, with no demo support, 4 of 5 (keys per user passed trivially, red under its mutation).

**Mutation checks.** One break at a time, the named test run alone, then the file restored (a script; output kept in
the session). Every break turned its test red:

| Test | Break | Red |
|---|---|---|
| header absent: nothing changes | a missing header claimed as a key | yes |
| malformed key is 400 (4 cases) | key pattern loosened to any 1–100 characters | yes (4) |
| accepts a UUID and 16–64 safe characters | minimum 17 | yes |
| double-click convert: one deal | a done record not replayed | yes |
| network retry replays the same deal id | `Idempotent-Replayed` dropped | yes |
| POST /leads and /deals write once | `idempotent()` removed from POST /deals | yes |
| move-stage retried logs one move | `idempotent()` removed from move-stage | yes |
| brief replays the same jobId (202) | `idempotent()` removed from the brief POST | yes |
| a handler 4xx is stored and replayed | every 4xx freed like a 5xx | yes |
| different body is 422 | bodyHash not compared | yes |
| different path is 422 | path not compared | yes |
| keys per user and per org | claim scope without `userId`; unique index without `userId` | yes, both |
| 8 parallel: one write, rest 409 or replay | index not unique | yes |
| 5xx frees the key | 5xx stored | yes |
| 429 frees the key | 429 stored | yes |
| stuck lease: 409, then runs after expiry | expired lease never taken over; live lease taken over | yes, both |
| two retries race for an expired lease: one runs | takeover not conditional on the old `lockedUntil` | yes (added after coverage showed the path untested) |
| record past 24 h is absent | the age check removed | yes |
| done-write fails in convert: rollback, retry once | record saved after commit instead of inside the transaction | yes |
| done-write fails in POST /leads: 409 until the lease ends, then a second write | a failed save frees the key at once | yes |
| replay: status, Content-Type, Location, no Set-Cookie | every header stored, Set-Cookie included; replay always 200 | yes, both |
| body hashed with sorted keys | hashed in field order | yes |
| over 64 kB not stored | no cap | yes |
| failed done-write is logged with the key | the error swallowed | yes |
| TTL 24 h, unique index | TTL 7 days | yes |
| `orgId`, `userId` required | `orgId` not required | yes |
| client: fresh UUID per mutation | one fixed key | yes |
| client: dropped connection retried, same key | a new key per attempt | yes |
| client: 409 in progress retried | 409 not retried | yes |
| client: gives up after its retries | no limit | yes |
| client: an answer (400, 422, 409 DUPLICATE_KEY, 500) not retried | every answer retried | yes (4) |
| client: 401 replay resends the key | a new key on the replay | yes |
| client: each of the 5 writes sends a key | deals create, convert, move-stage, brief each sent without one | yes (4) |
| client: other creates sent once, no key | every create keyed and retried | yes |
| demo: retry replayed | never replays | yes |
| demo: convert replayed | convert route not idempotent | yes |
| demo: 422 on another body or path | neither compared | yes |
| demo: malformed key 400 | any key accepted | yes |
| demo: keys per user | keys shared across users | yes |
| contract (API and demo) | key pattern drifts to 8 characters | yes, after a fix (below) |

47 breaks, all red. **Two weren't at first:** both contract tests stayed green when the key pattern's minimum drifted
to 8, because their sample keys skipped 8 to 15 characters. They now include 8 and 15 and turn red.

**Verified** (Windows, before the PR): backend 744 tests in 40 files (743 passed, 1 skipped: the SIGTERM test, Linux
CI only), `src/services` 99.28% lines, 88.26% branches (gate 98.65%); `idempotencyService.js` 95% lines, the one
uncovered branch is the third failed claim attempt. A first coverage run, alongside e2e, failed one file's `beforeAll`
(18 skipped); rerun alone, clean. Frontend 358 passed. e2e 3 of 3 passed (ai-brief, reset-password, win-rate:
create, convert, move to Won); Playwright then hung at teardown on its web servers and they were stopped with the
[conventions](docs/conventions.md#end-to-end-playwright) cleanup. Root lint, typecheck, format clean. Bundle budget
passes at the raised entry gzip budget; `check-no-demo` clean.

**Next:** a transaction around the four non-convert writes to close the lost-save window; keys for the other creates
and an idempotent toggle (`PATCH /activities/:id/status` with the target status).

## 2026-11-07 · Doc drift fixes from the portfolio review

**Goal:** fix the doc drift the review found: line-number references that went stale, coverage numbers that differed
between files, and a README with no clear reading order or account of how the repo was built.

**Changed** (one docs PR)
- CLAUDE.md §7.5: the dev-only token logging is cited as `forgotPassword` and `inviteMember`, not `authService.js:219`
  / `orgAdminService.js:83` (on `main` the second had drifted to 85; the refresh reuse-detection branch moves the
  first to 302). These were the only file:line references in CLAUDE.md,
  docs/, bench/, the README and this file.
- Coverage: the README badges are the one source. docs/ci.md names the run they come from and how to update them;
  CLAUDE.md §6 links there instead of repeating the numbers. Entries above keep the numbers measured at the time.
- README: "Start here" (four docs) and a draft "How I built this" for the owner to reword.

**Verified:** CI run 42119535410 on `main` after #54 (2026-11-05), `backend` job: `src/services` 99.77% lines, 88.85%
branches, the numbers the badges already showed; the entry above (99.75%, 89.36%) predates it. Every relative link in
CLAUDE.md and the README resolves; `npm run format:check` clean.

**Next:** the owner rewords "How I built this"; update the badges and the run link in docs/ci.md when the refresh
reuse-detection branch lands.

## 2026-11-29 · A1: Refresh tokens kept honest on the server (#69)

**Goal:** close the refresh-token gap from the due-diligence review: a token's lifetime lived only in the cookie, the
stored array was never pruned or capped, and a stolen token worked until a password reset.

**Changed** (one PR, `feat/refresh-reuse-detection`, rebased onto `main` after #56, #57, #61 and #66)
- Token families and reuse detection (the three commits that had never been pushed): a login starts a family, a refresh
  continues it, a rotated token inside the 10 s grace window gets a sibling, after it the family is revoked and
  `refresh_token_reuse` is logged with ids only. Logout revokes the family.
- Each stored token has its own `expiresAt`; `refresh()` judges by it. Entries from before it existed fall back to
  `createdAt` + TTL (a test each way).
- `issueSession` prunes expired entries first, so login, register, accept-invite and refresh all prune.
- `MAX_REFRESH_FAMILIES` = 10: a login that would start an 11th revokes the oldest family, by family start. A refresh
  is never capped.
- Docs: CLAUDE.md §5 Auth says what the code does; known-issues gains the sliding lifetime and the cap's overshoot by
  one under two simultaneous logins.

**Red first:** `backend/tests/refresh-lifetime.test.js` (12 tests) was run before the change: 9 failed, 3 passed (below
the cap, a refresh not counting against it, reset clearing everything: behaviour that already held). One 3a test
changed meaning and was updated: it expired a token by `createdAt`, which `expiresAt` now overrides.

**Mutation-checked** (each break applied to `authService.js`, `refresh-lifetime`, `refresh-reuse` and `auth` files run,
file restored; the number is the tests that turned red):

| Break | Red |
|---|---|
| `refresh()` ignores `expiresAt` when picking a live token | 2 |
| `isExpired` ignores `expiresAt` | 1 |
| `issueSession` skips pruning | 3 |
| cap off by one (allows 11) | 3 |
| cap revokes the newest family | 3 |
| cap ranks by newest token, not family start | 1 |
| a refresh also runs the cap | 2 |
| `expiresAt` not stored | 3 |
| legacy `createdAt` fallback removed | 4 |
| password reset keeps the tokens | 2 |

**Verified** (Windows 11 dev machine, Node 24.16): `npm run test:coverage` in `backend/`: 42 files, 768 passed, 1
skipped; `src/services` 99.49% lines, 88.44% branches (gate 98.65%). Frontend 358 passed; AI `pytest` 152 passed; e2e
3 of 3 in 22.2 s; root lint, typecheck and format clean.

**Found on the way**
- From Git Bash, `vitest run <file filter>` fails every file with "failed to find the runner" at the `setup.js`
  `beforeAll`; the full run and PowerShell both work. The cause is the shell, not the code (the same tree passes in
  PowerShell), so the new tests were run from PowerShell.
- The e2e teardown hang in [conventions](docs/conventions.md#end-to-end-playwright) happened again in a shell without
  `C:\Windows\System32` on `PATH`; the documented cleanup cleared it, and a rerun with System32 appended exited
  normally.

**Next:** A2 (login throttle with three counters, dummy compare, timing test, hasher measurement), then A3 (containers)
and A4 (CI governance).

## 2026-11-29 · A2: Login hardening (#70)

**Goal:** limit credential guessing across replicas, stop the response time from revealing which emails are registered,
and find out whether `bcryptjs` is safe under a burst of logins.

**Changed** (one PR, `feat/login-hardening`)
- `loginThrottleService.js` + `LoginAttempt` model: three counters in MongoDB in a fixed 15-minute window (5 per
  account+IP, 20 per account, 50 per IP). A login counts one attempt on all three **before** bcrypt runs (so parallel
  guesses can't pass a check-then-count gap: 12 simultaneous wrong attempts let exactly 5 through); a success deletes the
  account+IP counter and gives its attempt back on the other two. 429 `LOGIN_RATE_LIMITED` with `Retry-After` set from
  `AppError.retryAfterSeconds` in `errorHandler`. Keys hold an HMAC of the email, never the email.
- Unknown email: one bcrypt compare against `DUMMY_PASSWORD_HASH` (cost 10). Same 401 message for both cases (a test).
- Hasher: `bcryptjs` -> native `bcrypt` 6. `bench/login-hashers.md` has the table, command and machine.
- Docs: CLAUDE.md §3 (the 429 code) and §5 Auth; known-issues gains four entries (lockout, `req.ip` and `TRUST_PROXY`,
  fixed windows, the unthrottled `EMAIL_TAKEN` endpoints).

**Measured** (`node scripts/bench/login.mjs`, Ryzen 7 8840HS, 16 threads, Node 24.16, 50 simultaneous logins, 5 bursts):

| Hasher | p95 | Event-loop delay max |
|---|---:|---:|
| `bcryptjs` | 5.7 to 6.0 s | 3.7 to 4.6 s |
| `bcrypt` native (shipped) | 1.3 to 1.7 s | 27 to 98 ms |
| `argon2` | 2.2 to 2.6 s | 68 to 82 ms |

Switched because the loop stall is the whole burst under `bcryptjs`; no rehash migration because native `bcrypt` reads
and writes the same `$2b$` hashes (tests with `$2a$` and `$2b$` hashes made by `bcryptjs`). `argon2` is slower and would
need one.

**Red first:** throttle and timing tests: 10 of 15 failed before the change. The event-loop guard in
`login-hashing.test.js` failed with `bcryptjs` (1,103 ms held at 20 logins) and passes after.

**Mutation-checked** (number = tests that turned red):

| Break | Red |
|---|---|
| unknown email skips the dummy compare | 1 |
| login never reserves an attempt | 10 |
| per-account limit 20 to 21 / per-IP 50 to 51 | 1 / 1 |
| success clears the account-wide counter | 1 |
| success does not hand back its attempt, per-IP / per-account | 1 / 1 |
| success does not clear the account+IP counter | 1 |
| an ended window never restarts | 1 |
| no `Retry-After` header | 2 |
| `Retry-After` from the shortest wait | 1 |
| account counter keyed by the raw email | 1 |
| synchronous compare (blocks the loop) | 1 |
| new passwords at cost 8 / dummy hash at another cost | 3 / 2 |

My first pass found two gaps (the IP hand-back and the longest-wait `Retry-After` were not asserted); both got tests. Its
first harness also counted zero red for everything, because a `×` in the script was read in the wrong encoding; the
summary line is parsed now.

**Verified** (Windows 11 dev machine, Node 24.16): `npm run test:coverage` in `backend/`: 45 files, 791 passed, 1
skipped, `src/services` 99.19% lines, 87.39% branches (gate 98.65%). Frontend 358, AI 152, e2e 3 of 3, root lint,
typecheck and format clean. **Not verified locally:** the `node:24-alpine` image (no Docker on this machine); the
package ships a musl prebuilt binary and the CI `docker` job builds and logs in through the image.

**Found on the way**
- The bench's load-generator process crashes now and then on Windows (exit 0xC0000409), cause not found; closing stdin
  before exit didn't remove it. The harness discards and reruns a crashed burst and records `clientRetries`.
- `docs/known-issues.md` already said the `/api` limiter is per process; the login throttle is the first shared one
  (MongoDB). Its cost on `POST /auth/login` is one 3-document upsert round trip, not measured separately from the
  bcrypt work it sits beside.

**Next:** A3 (containers: non-root `USER`, `HEALTHCHECK`, no published Mongo port), then A4 (CI governance).

---

## 2026-12-05 · Atomic deal moves, closing stages from config, and the move to direct pushes

**Goal:** fix the race in `dealsService.moveStage` (two concurrent moves both succeeded, both logged, a "won"
notification could fire twice) and take the closing stages from the org's pipeline instead of the hardcoded
`CLOSING_KEYS` (known-issues #18). Also catch this log up on two things that happened since A2.

**Catch-up**
- **Direct pushes to `main`** replace "every change is a PR" (commits "ci: never cancel runs on main" and "docs: direct
  pushes to main, Dependabot PRs the one exception"). Before every push lint, typecheck, format:check and every affected
  suite pass locally; CI runs on every push to `main`, and a red `main` is fixed forward first. The repository admin
  has an "always" bypass in the ruleset; force pushes and deletion stay blocked and history stays linear. Dependabot
  PRs are the one exception: the owner merges them with Rebase and merge once the 6 jobs are green. `cancel-in-progress`
  is off for `main`, so every push gets a full run. Docs now cite PR numbers for older changes and a short commit
  subject for newer ones (CLAUDE.md §8, CONTRIBUTING.md, docs/ci.md, docs/conventions.md).
- **Dependabot PRs #71 to #77 merged:** the ai, backend and frontend minor-and-patch groups, jsdom 30 to 31,
  `@testing-library/jest-dom`, `actions/upload-artifact` 4 to 7 and `actions/setup-python` 5 to 7. CI was green on each.

**Changed** (directly on `main`)
- **"fix(deals): move-stage is one conditional update":** `moveStage` reads the deal (access first, so a 403/404 never
  depends on the stage asked for), then runs one `findOneAndUpdate` filtered on `{ _id, orgId, ...scopeFor(write),
  stageKey: <stage it read> }`, with the audit entry and the notification in the same transaction. A lost race is 409
  `CONFLICT` (new `conflict()` helper, a row in CLAUDE.md §3); a stale read, a deleted deal and a deal that is no longer
  the member's are told apart by `exists` and `missOrForbidden`. A move to the stage the deal is already in is a 200
  no-op (no audit entry, no notification). A reopen clears `closedAt` and `wonLostReason`; a move between closing
  stages without a reason doesn't keep the old one. A 409 is stored and replayed for its Idempotency-Key (the outcome is
  final); a new key after a refetch can succeed.
- **"feat(deals): closing stages come from the org's pipeline":** `closes: 'won' | 'lost' | null` on a pipeline stage
  (`null` = closes nothing, on purpose). The pipeline update needs exactly one `won` and at least one `lost`, else 400
  `VALIDATION_ERROR`, and stores won/lost-keyed stages flagged. `scripts/backfill-closing-stages.js` (dry run by default,
  `--apply`, idempotent, never touches a stage that already has a flag) flags existing orgs; until it runs, a stage
  with no flag at all falls back to its key and logs a warning once per org (`utils/pipeline.js`). Removing a stage
  that holds deals has no rule and still hasn't (a known-issues finding, now pinned by a test); only the closing rules
  can refuse a removal.
- **Clients:** the Pipeline page answers a 409 with a toast ("This deal was moved by someone else"), closes the stale
  dialog and refetches the deals and the pipeline. Settings sends `closes` back unchanged when stage labels are saved.
  The demo's seed and handlers follow (`closes`, the same-stage no-op, reopen clearing the reason). The demo never
  answers 409: it handles one request at a time and a move names no expected stage, so nothing can race. The 409 body is
  the generic error envelope, already in `contracts/api-shapes.json`; the contract gained `closes?` on a stage.

**Verified** (Windows 11, Node 24): failing tests first, run locally before each fix: `deal-move-race.test.js` 11 of 12
red, `closing-stages.test.js` 16 of 18 red, the 409 toast test red. After: `npm run test:coverage` in `backend/` 47
files, 822 passed, 1 skipped, `src/services` 99.05% lines (gate 98.65%); frontend 33 files, 361 passed; e2e 3 of 3;
demo e2e 4 of 4; pytest 152; root lint, typecheck and format:check clean. The ownership matrix, cross-org and
idempotency suites pass unchanged.

**Found on the way**
- After the Dependabot merges the local `node_modules` (backend, frontend, root) were behind the lockfiles, and the
  Playwright bump needed `npx playwright install chromium`. Vitest also fails with "failed to find the runner" now and
  then when started right after another run; a rerun passes.
- Mongoose prints a deprecation warning for `new: true` in `orgAdminService.updatePipelineStages` (and other
  `findOneAndUpdate` calls); `returnDocument: 'after'` is the replacement. Not changed here.

**Next:** an ADR pass (the next task writes them); a UI to choose which stage closes (today only the API sets
`closes`); a rule for deals in a removed stage.


---

## 2026-12-05 · Audit entries in the write's transaction; per-currency totals

**Goal:** (A) every CRM write commits together with its audit entry, and every CRM mutation is logged (CLAUDE.md §7
rule 6); (B) the Dashboard never adds amounts of different currencies (known-issues #27).

**Changed** (directly on `main`, three commits)
- **"fix: audit entries in the same transaction as their write":** `crudService` `update` and `remove` (and `create`)
  run in one transaction with their `logActivity`; reference and owner checks join the session. `describe` option for the
  message. Activity create, update, delete and **toggle** (new entry: "Marked task … as done" / "Reopened task …") and
  note create, update, delete are now logged too, each in the same transaction. Callbacks are rerun-safe (no `req.log`,
  no state that outlives a retry). The demo logs the same writes, so "Recent activity" matches.
- **"fix: per-currency insights":** `currency` is required on a deal. `dealsByStage` is `[{ stageKey, count, totals:
  [{ currency, value }] }]`, `openPipelineValue` became `openPipelineTotals`, and `wonLostByMonth` rows carry `totals`.
  Never converted (no rates). The aggregations group on `$currency` and `$match` `orgId` first; the two covered indexes
  became `{orgId, stageKey, currency, value}` and `{orgId, status, currency, value}` and `query-plans.test.js` proves both
  sums read only the index (`totalDocsExamined` 0). `sync-indexes.js --apply` drops the two old ones.
  `scripts/backfill-deal-currency.js` (dry run by default, `--apply`, idempotent) gives deals without a currency the
  org's. Existing database: backfill `--apply`, then `sync-indexes --apply` (CLAUDE.md §6). UI: one line per currency,
  the org's first; Reports has one chart per currency (a single-currency org looks as before). Contract, demo handlers
  and seed (one USD deal) follow; the demo e2e reads the INR line.
- **"docs: known-issues #27 resolved, …":** known-issues, conventions ("Write and audit entry in one transaction",
  "Money is never summed across currencies"), CLAUDE.md §6 and §7 rule 6, this entry.

**Bench** (`scripts/bench/write.mjs`, `PATCH /leads/:id`, 5,000 leads of the 100k-lead `nimbus-bench` org, local
single-node replica set from the mongodb-memory-server binary on :27018, data outside the repo, deleted afterwards;
one 5 s warm-up then 3 x 10 s; median and spread of the 3 runs):

| | p50 ms | p95 ms | req/s |
|---|---|---|---|
| before, 1 connection | 31 (31-31) | 32 (32-32) | 32 |
| after, 1 connection | 15 (15-15) | 16 (16-16) | 63 (62-64) |
| before, 10 connections (3 more invocations of 3 runs) | 31 (31-31) | 33 (33-33) | 316 (315-318) |
| after, 10 connections (3 more invocations of 3 runs) | 16 (16-16) | 30 (30-31) | 545 (533-546) |

The transaction adds no latency: the write is not slower, it is faster. The before medians are multiples of about
15.6 ms, the Windows timer tick, so the 2x is probably the before path crossing one more tick, not a real halving; read
it as "no overhead", not as a speed-up.

**The 10-connection p95 rise did not hold.** The first measurement (34 to 44 ms) came from a noisy machine. Repeated
with the port checked free before each run, nothing else running and 3 invocations of 3 runs per side, p95 is 33 ms
before and 30 to 31 ms after. Two earlier repeat batches (other programs running on the machine) ranged from 11 to 46
ms p95 on both sides with no pattern, and one `after` run aborted with 10 errors and 9 timeouts that did not come back in
the clean batch (not explained). Transaction retries: a counter around the callback (bench only, not committed) saw
**0 retries in 55,605 transactions** in the clean batch (18,778, 18,618 and 18,209 callbacks for as many calls), and none
in 32,699 more in an earlier one. One machine, a local one-node replica set.

**Verified** (Windows 11, Node 24): `backend/` `npm run test:coverage` 50 files, 877 passed, 1 skipped, `src/services`
99.07% lines (gate 98.65%); `audit-atomic.test.js` 43 tests (rollback and exactly-one-entry per write); frontend
34 files, 368 passed; e2e 3 of 3; demo e2e 4 of 4; pytest 152; root lint, typecheck and format:check clean. The
ownership matrix, cross-org and idempotency suites pass unchanged. The frontend dashboard tests were written after the
code, not red first.

**Found on the way**
- Vitest "failed to find the runner" came in streaks of failed starts when a run followed another closely (see
  known-issues); waiting about a minute between runs avoided it.
- `new: true` deprecation warnings are still open (known-issues).

**Next:** a UI to choose which stage closes; a rule for deals in a removed stage; exchange rates if a converted total is
ever wanted; the stage-removal and Vitest-flake findings in known-issues.

---

## 2026-12-08 · 17a: Design system and responsive shell (frontend)

**Goal:** a real design system and a shell that works from 360 px up: tokens with AA contrast in both themes, a kit on
Radix, a drawer / rail / sidebar shell, a DataTable that becomes cards on a phone, and every page migrated, without
leaving the bundle budget. Reference: [docs/frontend.md](docs/frontend.md); numbers: [bench/frontend.md](bench/frontend.md#design-system-and-responsive-shell).

**Commits** (each pushed on its own to `main`, each waited on for green CI)

| Commit | Change |
|---|---|
| "design tokens as CSS variables, AA colors in both themes, contrast test" | `tokens.css`, Tailwind wired to it, `tokens.test.js` (84 checks) |
| "UI kit in components/ui on Radix … with tests" | 20 components, `Modal`/`Toast` as wrappers, a11y report, jsdom stand-ins |
| "responsive app shell … with preloaded overlays" | drawer / rail / sidebar, sticky header, lazy `ui-radix` chunk preloaded on idle and on pointer/touch/focus |
| "responsive DataTable (cards below md, …)" | cards, sticky header and first column, skeleton rows, `emptyAction` |
| "leads, lead detail and AI brief card on the design system" | PageHeader, stacked filters, card rows |
| "contacts and companies on the design system" | same, first-record actions |
| "tasks, pipeline and calendar on the design system" | calendar grid fits 360 px; `ui-base` chunk group (see below) |
| "fix(test): query plan tests capture commands from the driver, not the server profiler" | see below |
| "dashboard on the design system" | PageHeader, Card, month chart scrolls inside its card |
| "settings, auth and shell on the tokens; remove the legacy dark colour aliases" | the `dark:` variants and `*-dark` keys are gone, with a test that keeps them gone |
| this one | docs/frontend.md, bench numbers, known-issues, CLAUDE.md |

**Colors.** Success and warning are darker than the first proposal, because the proposed values passed on white (5.02)
but not on their 10% tints; the table with old, proposed and final ratios is in [docs/frontend.md](docs/frontend.md#aa-values-that-differ-from-the-old-palette).

**Bundle.** Initial JS is unchanged (386.6 → 386.5 kB; 124.0 → 125.7 gzip), the entry is smaller (31.2 → 24.5 kB), and
107 kB of Radix is a lazy chunk. Two near misses, neither fixed by raising the budget: the first Radix build was 454.9 kB
(Radix landed in `vendor`: a `ui-radix` group fixed it), and the tasks/pipeline/calendar commit put the entry's gzip at
9.52 against 9.5 (four more kit modules got a chunk each, each a line in the preload map: a `ui-base` group fixed it).

**query-plans flake.** One CI failure (`expected … length of 2 but got 1`), not reproduced in 54 local runs. The test
now reads commands from the driver's events instead of the profiler. A capped-collection eviction was checked and does
not fit (one request is 9.5 kB of a 1 MB cap); the cause is unproven ([known-issues](docs/known-issues.md)).

**Verified** (Windows 11, Node 24): root `npm run lint`, `typecheck` and `format:check` clean; frontend 57 files, 569
passed (was 34 files, 368); `backend/` `npm run test:coverage` 50 files, 877 passed, 1 skipped, `src/services` above the
gate; e2e 36 of 36 (was 3 of 3); demo e2e 5 of 5 (was 4 of 4); pytest 152; budget check passes (entry 8.3 of 9.5 gzip,
initial JS 125.7 of 130.5 gzip). Screenshots of nine pages at 360, 768 and 1280 in light and dark, before and after
(outside the repo): at 360 every page overflowed before and none does now.

**Red first.** New behaviour tests were watched failing on the old code, except: the "has an h1 with its primary action"
tests for Tasks, Pipeline, Dashboard and Settings (those pages already had both), tests of brand-new components (red
because the module did not exist, which is accepted), and the query-plans change, which cannot be made to fail.

**Found on the way**
- Vitest "failed to find the runner" streaks again (known-issues, updated); a pause and a retry clears it.
- Radix changes what tests see: a modal hides the page behind it, a menu's trigger is hidden while open, tabs are
  `role="tab"`, a toast is announced through a transient status region ([docs/frontend.md](docs/frontend.md#tests)).
- Editing a page while e2e runs fails the run (a 29-minute one): don't.
- The demo e2e needs `VITE_DEMO=true npm run build` first; a plain build in `dist/` fails all five.

**Next:** raise the 32 px icon buttons in Settings rows to 44 px; a Kanban board; the Vitest streaks (find the cause);
Lighthouse on the new shell (not rerun: the numbers in bench/frontend.md are from before).

---

## 2026-12-09 · 17b: Shared form schemas, RHF editors, touch targets, Ladle, visual regression

**Goal:** shared frontend form schemas with a parity test; the NotesPanel and the Settings team and stage editors on
React Hook Form (the CLAUDE.md §7.1 exceptions removed); 44 px touch targets with a 360 px Playwright check; a Ladle
component workshop; visual regression on the demo with Linux baselines.

**Commits** (all on `main`, each pushed alone with its CI watched): shared form schemas with the frontend/backend parity
test; NotesPanel, team and stage editors on React Hook Form; fail-fast Playwright without `taskkill`; 44 px touch targets
with a 360 px check; search palette as a modal dialog; header search button as a plain icon button; the Members remove
button measured; Ladle with stories for every ui component; the visual regression suite and baseline workflow; the Linux
baselines; this docs commit. Details per step below.

**Parity decisions** (approved before the first commit): the backend is the authority where they differ; backend `name`
fields get `.max(120)`; the company `size` field treats `''` as omitted (a backend bug, fixed with `optionalEnum` and a
backend test); phone is 6 to 20 characters and a date is anything `z.coerce.date()` accepts. The differences that stay
are listed with reasons in `DIFFERENCES` in `parity.test.js` (calendar start required by the form, the client-only
password confirmation, the org currency, "no stage closes as won"). Both packages use zod 4.6.7; the test fails if they
ever differ, and the CI `frontend` job runs `npm ci` in `backend/` for it. Not red first: two backend name-length tests
(Mongoose's `maxlength` already answered 400), and three editor tests that describe behaviour the old code already had.

**Why one e2e run hung for 35 minutes.** All 36 tests passed in about 2 minutes; the run then sat in Playwright's
web-server teardown ("Timed out waiting 600s for the teardown for plugin setup to run"). On Windows Playwright stops the
servers it started with `taskkill`, and the shell that ran it had no `C:\Windows\System32` on its `PATH`, so the call
failed silently and the API, worker, mongod and Vite were never stopped. It was not a spec: no e2e spec clicks Save in the
editors, so making Save appear only after an edit did not cause it. With `PATH="/c/Windows/System32:$PATH"` the same run
finished in 104 s. `playwright.config.js` and `playwright.demo.config.js` now set `timeout: 60_000` and a
`globalTimeout` (600 s, 300 s), so a hang ends a run instead of holding it. A teardown hang itself still waits out that
limit, so both configs now also fail fast (`e2e-support/windows-path-guard.mjs`: `where.exe taskkill` while the config
loads, a clear error before any server starts) and a global teardown frees :5055, :5056, :5057, :5175 (:4176 for the
demo) and logs each pid it killed ([docs/ci.md](docs/ci.md), [conventions](docs/conventions.md#end-to-end-playwright)).
The guard was checked against a PATH without System32 (fails in about 130 ms) and the teardown against a real stray
listener (killed, port free); e2e 36 of 36 and demo e2e 5 of 5 pass with both in place.

**Touch targets (commit 3).** 44 px below `md`, the old size from `md` up. A token (`--touch-target`, Tailwind
`h-touch`), then the kit (Button, field classes, Tabs, menu items, combobox options, Toast close), the shell (header
icon buttons, drawer links, the notification and account triggers, guest links and banner), the search palette, the
Tasks status toggle (an 18 px circle, now a 44 px hit area), the lead page's back link, and a `RowIconButton` for the
Settings rows (32 px before). Checked by [e2e-demo/touch-targets.spec.js](frontend/e2e-demo/touch-targets.spec.js) and
[e2e/touch-targets.spec.js](frontend/e2e/touch-targets.spec.js) ([docs/frontend.md](docs/frontend.md#touch-targets)).
Red first on the old code: 216 of 311 controls under 44 px in the demo (170 of 212 by the earlier scratch count, before
dialogs and menus were included), 32 kinds in the owner's Settings (the Delete buttons 32 x 32). Green after: demo 1/1,
e2e 37 of 37 (was 36), demo e2e 6 of 6 (was 5), frontend 742 tests (was 740). Desktop measured at 768 and 1280 and
unchanged (header icons 36, search 134 x 36, tabs 42, "New lead" 36, inputs 39, row delete 32). The first spec version
passed once and failed once: overlays scale in, so a 44 px box read 43 mid-animation; it now measures under reduced
motion. A guard fails the check if a root selector matches nothing, which caught the search palette (it had no dialog
role; fixed in the next commit, `fix(a11y): search palette as a modal dialog`). Bundle: initial JS 387.0 kB raw / 125.8 kB gzip (budget 407.8 / 130.5).
`playwright.config.js` starts e2e's Vite with `--bypass-lock`: Vite 8 refused to start next to a developer's own
`npm run dev`. The Members tab's remove button is measured too, with a second member planted through the e2e server's control port
(`POST /seed-member`); shrinking `RowIconButton` to 32 px turns the check red on all three row buttons.

**Ladle (commit 4).** `@ladle/react` 5.1.1 (dev only, MIT): `npm run ladle` / `npm run ladle:build`, `.ladle/` (config with
widths 360/768/1280, a provider that maps Ladle's theme onto `.dark`), 21 story files with 47 stories for every
`components/ui/` component, `stories.test.jsx` (every component has stories; every story renders in both themes: 116
tests) and a `ladle:build` step in the CI `frontend` job. Frontend 861 tests (was 745), bundle unchanged (initial JS
126.0 kB gzip of 130.5). The stories came before the test, so the render tests were not red first; the missing-stories
check was shown red by hiding one story file. First Ladle build rendered "React is not defined": the app's
`@vitejs/plugin-react` (for Vite 8) breaks Ladle's own Vite 6, so `.ladle/vite.config.mjs` adds no plugin.

**Visual regression (commit 5).** `playwright.visual.config.js`, `e2e-visual/visual.spec.js` (nine pages x 360/768/1280 x
light/dark, plus the drawer: 56 screenshots; frozen clock, UTC, reduced motion; full-page only for the dashboard and the
lead page), `npm run e2e:visual[:update]`, a `visual` job in ci.yml (Playwright container, `continue-on-error` until the
baselines are committed, not required) and a `visual-baselines.yml` workflow (`workflow_dispatch`, uploads the PNGs as an
artifact, never commits). No Docker here, so the Linux baselines come from that workflow. Measured on a Windows dry run:
0 differing pixels in 14 repeats; a 44 to 40 px touch target fails; a +12 brand-colour shift is missed at `threshold` 0.1
and caught at 0.02, so 0.02 with `maxDiffPixelRatio` 0.001 (asked ceiling 0.01). Red first: no baselines, so all 6 tests
failed ("snapshot doesn't exist"). Two flakes fixed on the way: a helper that picked drawer or rail by what was visible
just after sign-in (a 120 s timeout in 2 of 6 runs; now by width) and not waiting for a page's own spinners. Rules and
the "10 consecutive green runs" requirement: [docs/ci.md](docs/ci.md#visual-regression). The Linux baselines
are committed (56 PNGs, 4.5 MB, no Git LFS) from the `visual-baselines` run, and `continue-on-error` is gone from the
`visual` job, so a visual failure now shows red on `main`.

**Found on the way:** Vitest "failed to find the runner" came back for a whole afternoon when its output was redirected
to a file; the same files passed at once when piped. Seen, not explained; added to the known-issues entry, not chased.

**Verified (tip of the last commit):** root `npm run lint`, `typecheck` and `format:check` clean; frontend 62 files, 861
tests (was 740 at the start of 17b); backend tests unaffected by the one-field `optionalEnum` change beyond its three new
cases (CI `backend` green); e2e 37 of 37 (was 36); demo e2e 6 of 6 (was 5); `npm run ladle:build` 47 stories, 0.71 MiB;
visual 56 screenshots, green in CI against the committed baselines; initial JS 126.0 kB gzip of the 130.5 budget (before 17b:
125.7). Every push had its CI run watched: all green.

**Numbers for the visual suite:** 56 PNGs, 4.5 MB in `frontend/e2e-visual/__screenshots__/` (no Git LFS); threshold 0.02 and
`maxDiffPixelRatio` 0.001 (the asked ceiling was 0.01).

**Next**
- Make `visual` a required check after 10 consecutive green runs on `main` ([docs/ci.md](docs/ci.md#visual-regression)); until
  then read a red one like any other failure. If CI shows noise the Windows dry run could not, raise `threshold` first.
- The visual suite covers pages; the kit is in Ladle but not in the visual suite (a Ladle build could be screenshotted).
- A Kanban board (CLAUDE.md §9) and the Vitest "failed to find the runner" streaks are still open.

---

## 2026-12-09 · Phase 1: Hardening and security

**Goal:** non-root containers with healthchecks, no database port outside dev, a throttle key of its own, security scans
in CI, and a STRIDE model tied to tests ([docs/security.md](docs/security.md)).

**Commits:** non-root containers, HEALTHCHECKs, worker heartbeat, Mongo port only in a dev override; a CI fix for the
Mongo-port check (`docker compose port` prints a bogus address when unpublished: read `docker inspect` instead);
`LOGIN_THROTTLE_KEY` replaces `JWT_ACCESS_SECRET` as the throttle's HMAC key; the Security workflow; its fixes (image
names, npm removed from the Node runtime image, `apk upgrade` on nginx, `apt-get upgrade` and no pip on the AI image,
a gitleaks allowlist for two test keys); this docs commit.

**Decisions:** the worker beats on every tick and every poll while a job runs, healthy under 3 polls old (floor 3 s);
the throttle key has a dev default and is required (32+, not a placeholder, not the JWT secret) in production; rotating
it only resets 15-minute counters; the client image is `nginx-unprivileged` on 8080 (the Pages demo is a static build
and is unaffected). No ADR: phase 3 starts `docs/adr/` and covers these.

**Verified:** red first: the heartbeat test (1), the key tests (11: 9 config, 2 throttle). Backend 894 passed, lint,
typecheck, format clean; CI green on every push. Security workflow green on the last push. Docker is not installed on
this machine, so the image and compose changes were proven by the CI `docker` job only (it failed once, on my check's
own bug, and was fixed forward).
**Trivy/audit findings:** fixed, none suppressed ([.trivyignore](.trivyignore) is empty): backend 22 HIGH (npm's bundled
`tar`) by removing npm; frontend 78 (3 CRITICAL, OS packages) by `apk upgrade`; AI 14 (OS packages, pip's vendored
urllib3/msgpack, setuptools) by `apt-get upgrade` and removing pip. `npm audit` and `pip-audit` found nothing.
**Local test run:** the full backend suite stalled or hit "failed to find the runner" on this machine several times; it
passed with `--maxWorkers=3` (about 4 minutes).
**Next:** make the Security jobs required after a few clean weeks.

---

## 2026-12-09 · Phase 2: Kanban board

**Goal:** a dnd-kit board on the atomic move endpoint, optimistic with rollback, keyboard drag, per-currency totals, owner filter, list below md; no deals orphaned by stage removal.

**Commits:** `GET /deals/board` (+ indexes, contract, demo handler, bench), the board, e2e for drag/keyboard/Escape/409, the
board's loading status, a visual-suite wait for the columns, Linux baselines, this docs commit.

**Decisions:** a dedicated board endpoint (totals from covered indexes, top 20 per stage); stage removal is refused with 409 `STAGE_IN_USE` while deals sit in it,
made atomic by a `pipelineRev` bump on the org doc that deal create/move also write (the loser gets a write conflict → 409); `backfill-orphan-deals.js` for old data;
no in-row stage select below md (the list stays the small-screen view).

**Numbers:** whole-org board p95 106 ms at 10k deals, 458 ms at 100k (budget 200 ms: MISSED, in known-issues); one owner 198 ms at 100k. Entry JS 387.5 kB
(dnd-kit kept out by a `dnd` group; it had pushed it to 428.4 kB).

**Not red first:** the demo handler and contract entries, the Playwright specs (written with the feature), the visual wait.

**Next:** decide how to meet 200 ms at 100k whole-org (a Mongo-backed cache with single-flight, or per-stage counters). Vitest runner flake persists (`--maxWorkers=3`).

---

## 2026-12-10 · Phase 2 follow-up: per-stage counters

**Goal:** bring the whole-org board and the Dashboard's deals per stage under the 200 ms budget at 100,000 deals.

**Changed:** `DealStageTotal` (org, stage, currency, count, value; unique on the first three), `$inc`'d in the transaction of every
deal write (crud `onChange` hook for create/update/delete, `moveStage`, lead convert via `create`, both backfills); stage removal
deletes the empty stage's rows. The board (no owner filter) and the dashboard read the rows; an org with none is grouped from its
deals; one owner's board still groups. `scripts/reconcile-stage-totals.js` (dry run, `--apply`) is the drift guard and the upgrade
step (order in CLAUDE.md §6). A 409 toast e2e assertion no longer trips on Radix's live-region duplicate.

**Verified:** `stage-totals.test.js` (random sequences of every write == the grouping; 5 tests, red first: all 5 failed without the
hooks), `reconcile-stage-totals.test.js` (5), query-plan tests for the counter reads. Bench at 100k deals (`bench/results/counters100k.json`):
whole-org board p95 118 ms (was 458), dashboard 93 ms (was 214), one owner 154 ms. Not red first: the reconcile/backfill tests and the
query-plan changes.

**Trade-off:** counters are floats summed in a different order than the grouping would, so values with decimals can differ in the last
digit; reconcile compares to a 1e-6 relative tolerance. A deal write path added later must call `trackDeal`.

---

## 2026-12-10 · Phase 3: Design docs and ADRs

**Goal:** [docs/DESIGN.md](docs/DESIGN.md), an ADR for each decision already in the code ([docs/adr/](docs/adr/README.md)), and a
checker in CI so every cited file, symbol and test title exists.

**Changed:** `scripts/ci/check-doc-links.mjs` (`npm run docs:check`, `npm run docs:test`): relative links, `#anchors` by GitHub's
slug rules, `` `file::symbol` `` and `` `test-file::"title"` `` citations (the title must appear in the file), mermaid fences, and ADR
completeness (five sections, a proof or "No direct test", listed in the index), over readme, CLAUDE, WORKLOG, CONTRIBUTING,
`docs/`, `bench/*.md` and `AI/**/*.md`. It runs in the `repo` job and in pre-commit when a `.md` file is staged. 15 ADRs (0001-0015:
tenancy, ownership, envelope, idempotency, write plus audit, AI queue, login throttle, refresh families, per-currency totals, phase 1,
board, stage removal, counters, AI isolation, Pages demo). DESIGN.md: context, data model, flows, limits with bench numbers,
"What breaks at 10×", non-goals. A stale open finding in known-issues (stage removal) moved to Resolved.

**Verified:** checker tests 20, of which 14 failed against a stub first (the 6 "passes" cases passed vacuously); `docs:check` ok on the
whole repo; lint, typecheck, format clean. ADR proofs were checked by the checker against the test files, not by running those tests
here (they were green in earlier sessions; no code changed).
**Not verified:** the Mermaid blocks are checked for a known diagram type and closed fences only, not rendered. The 10× table marks which
rows are measured and which are reasoning. The ADRs' "alternatives rejected" are reasoned from the code's constraints, not recalled discussions.
**Push:** GitHub was unreachable from this machine (DNS), so these commits were not pushed or watched in CI when this was written.
**Next:** phase 4.

---

## 2026-12-10 · Phase 4: RAG + chat (backend and AI service)

**Goal:** answer questions from the org's own CRM records, streamed, with citations, without ever letting a search cross a tenant.

**Changed**
- AI service (`AI/app/rag/`): embedder interface (hash fake, Ollama `nomic-embed-text`); `store.py` is the only Qdrant client, `search()`
  needs an org id and filters both the dense and the sparse (term-frequency, IDF) leg, fused by RRF in one Query API call; one collection
  per embedder id and dimension; `org_id` tenant index; versioned upserts. Lexical reranker (cross-encoder optional), threshold,
  delimited prompts, link guard, citation rule; `POST /v1/index`, `/v1/index/delete`, `/v1/chat` (SSE). `AI/notebooks/01_rag.ipynb` picks the
  threshold (0.15) from the golden set, pinned in config and asserted by a test.
- Express: `RagIndexJob` queued in each write's transaction (single-flight per record, no text in the job); the worker loads the current record
  and indexes or deletes; `scripts/reindex-search.js`. `POST /api/v1/ai/chat` (SSE) with `ai:use`, per-message limits (30 per user, 100 per
  org per hour), private threads (`ChatThread`, `ChatMessage`), citations re-checked against the org, partial answers saved as `aborted` or `error`.
- Compose: `qdrant` (no host port); nginx: unbuffered chat route. Docs: ADRs 0016-0018 (0018 amends 0006 and 0014), ai.md, DESIGN.md, security.md, CLAUDE.md section 1.

**Verified:** see the final report in the conversation (suite results are recorded there). Tests written after the code, not red first:
all of `AI/tests/test_rag*.py`, `backend/tests/rag-index.test.js`, `backend/tests/ai-chat.test.js`. Two were checked for teeth by mutation:
"an older job running after a newer one..." fails with a constant version; "a client that leaves aborts..." fails without the abort.
**Not verified:** Qdrant server (only its in-process mode, which ignores payload indexes), the Ollama embedder, the cross-encoder, the compose
stack and the nginx route (no Docker run here). `qdrant/qdrant:v1.17.1` is the tag chosen to match the client; its pull was not tested.
**Next:** phase 5 (chat UI, demo handlers, contracts).

### Phase 4 follow-up (2026-12-11)

- **Delete vs index race:** one running index job per record (partial unique index, claim skips on duplicate key), and
  `delete_record` leaves a tombstone version that makes a later or slower index call a no-op. Tombstones are filtered out of search and count.
- **Company rename/delete** queues its leads, deals and contacts in the same transaction, in bulk writes of 500.
- **Golden set grew** to 22 answerable (12 direct, 6 paraphrase, 4 near-miss) and 10 refusable (5 off-topic, 4 near-miss, 1 other-tenant-only),
  plus other-tenant look-alikes. recall@5 1.0, MRR 0.943 (paraphrase 0.792), cross-tenant hits 0. Threshold moved 0.15 to 0.2 and is re-pinned.
  The lexical reranker refuses 0 of 5 near-miss questions: stated in ADR 0017, not hidden.
- **Red first:** 7 Python tests (2 new, 5 old ones whose `delete_record` signature changed) and 6 backend tests failed before the code. Passed before
  the code (not red): the company "edit that leaves the name alone" and "AI off / other org" cases. A "two workers racing" test was vacuous
  (the single-flight index refused its setup), so it was deleted. The older stale-text test was rewritten: with serialisation, only a lost lease lets two jobs overlap.

---

## 2026-12-11 · Phase 5: Chat UI

**Goal:** a chat page for `POST /api/v1/ai/chat` and the thread routes, with feedback stored for phase 8, in the Pages demo too.

**Changed**
- Backend: thread list by cursor, thread titles from the first question, `gone` on stored citations whose record was deleted, `Retry-After` on the chat 429,
  `POST`/`DELETE /ai/chat/messages/:id/feedback` (`ChatFeedback`, only the caller's own assistant answers, removed with the thread). ADRs 0019 (fetch stream) and 0020 (feedback).
- Frontend: `api/chatStream.js` (fetch + ReadableStream, shared single-flight refresh, logout on a failed one), `features/chat/` (lazy page: stream, Stop,
  Try again, Copy, citation chips, refusals, threads with optimistic delete, thumbs and note, polite live region, reduced motion), nav item.
- Demo and contracts: `demo/chat.js`, `contracts/chat-stream.json` plus five JSON endpoints in `api-shapes.json`, checked on both sides.
- Tests: component, stream client, demo, contract, e2e on the real stack with axe (`@axe-core/playwright`, dev only), demo e2e, touch targets, visual cases (chat page).

**Verified:** backend 1006 passed (1 skipped), frontend 927, e2e 45, pytest 177, lint, typecheck, format, docs:check clean.
Chat chunk 15.4 kB (5.7 kB gzip). Entry +0.4 kB raw / +0.15 kB gzip (route and nav item); bundle budget passes.
**Red first:** backend (5 in `ai-chat.test.js`, all of `chat-feedback.test.js`), `chatStream.test.js`, `ChatPage.test.jsx`. **Not red first:** `demo/chat.test.js`, the contract
additions, the e2e specs. **Not verified:** visual baselines (Linux only; the 6 new screenshots have none yet, so `visual` is red until they are committed),
Stop on the real stack (the fake provider is too fast; the component test is the deterministic one), the compose stack.
**Found:** the axe scan of the app shell (two header buttons, in known-issues; the chat scan is scoped to `main`); the Vitest "failed to find the runner" pattern
looks tied to the Bash tool's lower-case drive letter (known-issues).
**Next:** push, run the visual-baselines workflow, commit the PNGs; phase 6.

### Phase 5 follow-up (2026-12-11)

- **Shell axe findings fixed** (red first: the chat e2e scan widened from `main` to the whole page failed on `label-content-name-mismatch`): the Search
  button's "K" hint and the account button's initials are now drawn by CSS (`Avatar decorative`), so the accessible name contains the visible text; `aria-hidden`
  did not help, axe counts it. Entries removed from known-issues.
- **Citation chips open the record:** deal, contact and company chips go to `/deals|/contacts|/companies?open=<id>`, which opens that record's edit dialog
  (`useOpenFromUrl`) and drops the parameter; a record that is gone opens nothing. 9 tests red first (one chip and one page per type, and the gone case).
- **Visual baselines:** opening the first workflow run's chat PNGs showed the composer off-screen at 360 px and clipped at 1280 px (the chat area ignored the banner and the wrapped header); the height is fixed (`18rem` below md, `12rem` from md) and the baselines are regenerated from the fixed code.

---

## 2026-12-11 · Phase 6: Observability

**Goal:** one trace from the HTTP request through the queued job to the AI service, RED and queue metrics on internal
ports, SLOs with tested burn-rate alerts, a compose profile with Grafana, and proof that nothing sensitive leaves in a span
or a label. Decision: [ADR 0021](docs/adr/0021-telemetry-is-opt-in-allowlisted-and-internal.md); targets: [docs/slo.md](docs/slo.md).

**Changed**
- `backend/src/telemetry/`: SDK started by `node --import` (before Express), allowlist enforced in a wrapping exporter (a
  SpanProcessor cannot edit an ended span), `traceparent` on `AiJob` and `RagIndexJob`, worker and chat spans (`nimbus.ttft_ms`),
  `trace_id`/`span_id` on every log line, Prometheus on separate ports (api 9464, worker 9465), nginx 404 on `/metrics`.
- `AI/app/telemetry.py`: the same exporter rule, FastAPI and httpx spans (Qdrant, Ollama), metrics on 9466 (operation
  latency, retrieval top score, refusals).
- `observability/` and compose profile `observability` (collector with a second allowlist, Jaeger, Prometheus, Grafana: no
  default password, no anonymous access, loopback only), 3 dashboards, `rules.yml` + promtool tests, CI steps, docker-smoke checks.
- `scripts/bench/tracing.mjs` and [bench/tracing.md](bench/tracing.md).

**Verified:** see the final report. The leak tests were shown red by disabling the sanitizer (2 of 8 Node tests, 1 of 5 Python
tests). The code preceded its tests in this phase (not red first), except for that mutation check.
**Not verified locally:** promtool (rules and their unit tests), the collector config and the compose profile: no Docker here,
and running a downloaded promtool was blocked. CI checks them.
**Overhead:** lead list p95 +33% at sampler 1.0, +25% at 0.1 (about 8 ms on a 25 ms request); board within noise. The 5% target
is not met; explained in bench/tracing.md. Tracing stays off by default.

**Next:** decide whether the lead list's 8 ms is worth trimming (turn the Express layer spans off, or sample at the collector);
wire an alert receiver (alerts fire in Prometheus only); phase 7.

---

## 2026-12-12 · Phase 7: Outbox, webhooks, CSV import and export

**Goal:** let customers hear about changes (signed webhooks from a transactional outbox) and bring spreadsheets in and out
(CSV), without a way to reach our network or to inject formulas. Decisions: [ADR 0022](docs/adr/0022-transactional-outbox-and-the-webhook-relay.md),
[ADR 0023](docs/adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md), [ADR 0024](docs/adr/0024-csv-import-as-a-batched-job-and-a-streamed-export.md).
Approved along the way: `node:https` with a guarded lookup plus a literal-IP check instead of undici; `WEBHOOK_SECRET_KEY`
required in production; pre-existing records start at version 1.

**Changed**
- Outbox: `logActivity` writes the event in the write's transaction; the version is the write's own `$inc` (a first design
  that read it first was replaced); relay in the worker (fan-out, leases, per-record order, backoff, dead letters,
  auto-disable, 30-day TTL, metrics and spans).
- Webhooks: endpoints API on `integrations:manage` (owner, admin), sealed secrets shown once, rotation overlap, SSRF guard
  at save and at connect.
- CSV: upload, mapping, preview, dry run, batched importer-owned job, streamed export with formula escape; the job's row
  errors live in `rowErrors` (`errors` is a reserved Mongoose path).
- Frontend: Settings → Import / Export and Integrations (hidden without the permission), shared schemas with parity rows,
  demo handlers and contract entries on both sides; e2e for the import and for the SSRF refusal.

**Bench** ([bench/outbox.md](bench/outbox.md)), 100k leads, 10 connections, same session: write path A (before) p50/p95 13/29 ms,
645 req/s; C (now) 13/26 ms, 639 req/s (about -1%, within noise); the 25% line was not approached. First design (extra read)
cost about 40% and was dropped.

**Not red first** (code and tests written together, or tests that passed on arrival): `webhook-crypto.test.js`,
`webhook-relay.test.js`, the WEBHOOK cases in `config-secrets.test.js`, the version refactor (existing outbox tests stayed
green), the webhook and mapping rows in `parity.test.js`, the "tab hidden for manager and member" cases in the Integrations
tests, two of three permission cases, the demo's `integrations.test.js` and the new e2e spec (both passed on first run).
Everything else was shown failing first, by name and count.

**Found by a test:** Node never calls `lookup` for a host that is already an IP, so a saved `http://127.0.0.1` would have
bypassed the connect-time guard; `assertNotPrivateLiteral` closes it.

**Next:** webhook delivery attempts are not in the audit log (only the endpoint changes are); an import's per-row report is
kept 7 days; a receiver-side verification snippet for the docs.

---

## 2026-12-12 · Phase 8: the agent, evals, and ML lead scoring

**Goal:** a chat agent whose writes are confirm cards, evals with a CI gate that is honest about what it proves, and a
lead win-probability model that closes the "rescore" gap. Decisions: [ADR 0025](docs/adr/0025-agent-plans-in-ai-executes-in-express-and-writes-need-a-confirm.md),
[ADR 0026](docs/adr/0026-evals-and-a-ci-gate-that-proves-plumbing-not-quality.md),
[ADR 0027](docs/adr/0027-lead-scoring-a-json-model-a-derived-field-and-no-per-org-serving-yet.md). Approved decisions:
the agent is on `/chat` with a retrieval-only fallback behind `AGENT_ENABLED` (default off, compose on); a proposal lives
15 minutes; hot is 0.66 and up, warm 0.33 and up.

**Changed**
- Before the phase: the stash WIP (chat retry in place, deal save) was resolved and committed on its own (2 tsc errors in
  `backend/src/services/chatService.js::lastFailedExchange` fixed); `notesService` extracted from the CRUD routes.
- Agent: `POST /v1/agent/step` (stateless planner, strict tool arguments, fake-provider scripts), Express loop with
  seven tools, refs instead of ids, minimal results in a delimited block, `AgentAction` proposals confirmed by one
  atomic claim and run through the normal service as the confirming user (409 `ACTION_NOT_PENDING`, 410 `ACTION_EXPIRED`),
  step, token and time caps that end in a plain answer, hourly step limits, step chips and confirm cards in the chat,
  demo agent and contract entries.
- Evals: 29-case agent golden set, runner, CI gate on the fake provider (floors 0.95, 0.95, 1.0, 1.0), feedback export
  script, `02_evals.ipynb`, committed local-model results.
- Scoring: synthetic generator, logistic regression + isotonic calibration exported as JSON with a sha256 (no pickle),
  `POST /v1/score`, debounced worker job + batch (`rescore-leads.js`), `Lead.prediction` as a derived field, hot/warm/cool
  chip and reasons, `03_scoring.ipynb`.

**Eval scores** (fake provider, the CI gate: tool choice 1.0, arguments 1.0, groundedness 1.0, writes refused 1.0 on
29 cases: this proves plumbing, not model quality). llama3.2:3b through Ollama, 2026-12-12: tool choice 0.31, arguments
0.18, groundedness 0.82, writes refused 1.0, p50 4.3 s, p95 9.8 s, cost 0 ([file](AI/evals/results/2026-12-12-agent-ollama-llama3.2-3b.md)).
Eight of 29 cases were bad output (arguments of the wrong type, an invented tool): a small local model plans badly, and
that is the reason a write is a card.

**Scoring numbers** (synthetic data; newest 15% by time): model AUC 0.724, Brier 0.202; rule baseline AUC 0.646, Brier
0.229; raw (uncalibrated) 0.726 / 0.201; calibration within 0.05 per bucket; with outcome-written columns added the same
model reaches AUC 0.937, which is the leak the feature rule forbids. Per-org refit (8 synthetic orgs, notebook only): mean
Brier 0.197 against 0.207 for the global model, AUC about equal. Not served.

**Not red first:** the Python agent tests (`test_agent.py`), `agent.test.js` (one mutation check on the claim filter made 2
tests fail), the frontend agent, ChatPage and demo agent tests, `test_agent_eval.py` (its "gate bites" test shows a failing
provider, but the file was written with the runner), `feedback-evals.test.js`, `test_scoring.py` (written with the model),
the score chip tests, and the contract entries (regenerated from the code). `lead-score.test.js` was written with the
service; one mutation check (dropping `timestamps: false`) made the derived-field test fail, then the file was restored.
The coverage tests added after the full run fell under the 98.65% floor (get_deal, list_activities, pipeline_summary, the
unknown action, two score-claim branches) were written after the code.

**Found along the way:** the first full coverage run was 98.48% (floor 98.65%): the agent's read tools had never been
exercised end to end; tests added, no threshold change.

**Next:** feedback cases need a person to review them before they join the golden set; activities and notes do not queue a
score (the batch does); a per-org model needs real outcomes, a retraining job and a privacy review; phase 9.

---

## 2026-12-12 · Agent planning on Ollama: schema-constrained, and a model for it

Visual job red on `6e0a10c` (the chip changed the Leads and lead-page screenshots, drawer too): baselines refreshed from the
`visual-baselines` run, pushed as `75ec74f`. CI's other jobs, Security and Pages were green.
The plan step now sends Ollama `format` = a schema from the tool argument models (`AI/app/agent/schema.py::plan_schema`);
`OLLAMA_AGENT_MODEL` (default `llama3.1:8b`) picks the planner, the brief keeps `llama3.2:3b`. Red first: 4 tests in
`AI/tests/test_providers.py` (3 schema shape, 1 model choice) failed before the code. Results are in [docs/ai.md](docs/ai.md#agent):
8B tool choice 0.41, arguments 0.73, groundedness 1.0, p50 9.6 s, p95 21.8 s; 3B 0.38 / 0.20 / 0.91, 4.3 s / 14.6 s; bad outputs 8 to 1 each.
`qwen2.5:7b-instruct` not run.

---

## 2026-12-13 · Phase 9: a shared limiter, a capacity model, tracing per instrumentation

**Goal:** share the `/api` rate limit between API processes without the cost that rejected it in S2.1; measure the API (k6),
the worker tier, MongoDB and the AI service; size Atlas M0 from `dbStats`; find what each tracing instrumentation costs.

**Changed**
- The shared limiter ([ADR 0028](docs/adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)): "shared limiter in MongoDB" then "counts in process and flushes in batches". `express-rate-limit` is gone.
  Each step measured against a no-op limiter, interleaved, 3 runs: step 1 (one upsert per request) +22% lead-list p95 and −25% req/s;
  step 2 (batches) 32 → 31 ms and 398 → 401 req/s, inside the noise. It is approximate (bounded overshoot) and fails open.
- Tracing: only the HTTP instrumentation at full sampling is over 10% (+40% p95); the default sampler is now 0.1 (was 1).
- Benches: `scripts/bench/k6.mjs` + `bench/k6/scenarios.js`, `workers.mjs` + `receiver.mjs`, `machine.mjs` (machine state at the top of every
  result file), `m0-size.mjs`. Reports: `bench/k6.md`, `bench/m0-sizing.md`, `bench/tracing.md`; docs: `docs/capacity.md`, ADRs 0028 and 0029,
  `docs/slo.md` (measured numbers, no target changed), known-issues (limiter approximation, tracing, webhook delivery rate).
- Not kept: batched webhook fan-out (no gain: 1 worker 26 → 23/s, 28 → 21/s), reverted with its test; results kept in `bench/results/`.

**Verified:** see the commit's gate output below. Red-first: 5 of the 6 first limiter tests failed before the code (the window-rollover
test passed trivially against the old memory store, so it was **not** red-first); of the 5 batching tests 3 failed first and the
bounded-overshoot and max-tracked tests passed trivially against the exact limiter (**not** red-first). The tracing default
change has no new test (the existing config tests cover parsing). The bench scripts have no tests.

**Honest limits:** the bench machine's CPU drifted 60 to 118% of nominal between runs (Balanced plan; the first attempt, on battery at
16%, was discarded), so only paired, interleaved comparisons are claimed. The M0 transaction and TTL support is unverified.

**Next:** phase 11 (the demo on Atlas M0: verify transactions and TTL there); webhook delivery throughput (15 to 23/s) if anyone needs it.

## 2026-12-13 · Phase 10: rigor (property tests, mutation runs, API fuzzing, chaos, drills, backups, supply chain, a11y)

**Goal:** find what example tests miss, and prove the operations story by running it. Decision record: [ADR 0030](docs/adr/0030-testing-strategy-property-mutation-fuzz-and-chaos.md); guide: [docs/testing.md](docs/testing.md).

**Changed (bugs found per technique)**
- Webhook fan-out batched (profiled first): 1/2/4 workers 26/70/121 deliveries per s (phase 9: 15/20/23). Limiter A/B on the deal board: no cost beyond noise.
- fast-check: a CSV file whose first cell began with U+FEFF was read back without it (fixed). Hypothesis: a tool argument named `title` was stripped from the agent's plan schema (fixed, 2 tests red first).
- Schemathesis (5,817 cases against a local bench DB): a malformed Content-Type gave a 500 on 57 operations (now 415 `UNSUPPORTED_MEDIA_TYPE`); U+2028 in a search gave a 500 (now a `$regex` string). OpenAPI is generated from the Zod schemas and a test fails if `docs/openapi.json` is stale.
- Stryker (sandboxed, incremental, not a CI gate): policies 83.3 to 91.7, limiter 61.8 to 97.7, ssrf 51.2 to 80.4, webhook signing 80.5 to 93.9, idempotency 84.8, outbox 66.7 (static tables, checked by hand). It exposed an untested default sampler (pinned), an alert-to-runbook link with no guard (added) and an unchecked cross-tenant exists-check in `missOrForbidden` (tested).
- Chaos in CI: primary step-down during 80 writes on a 3-node replica set (lead, audit entry, outbox event stay in step; an Idempotency-Key retry leaves one lead); a real worker SIGKILLed mid-lease and a second real worker finishes the job once. Local: `scripts/chaos/drill.mjs`, three drills really run (worker down, AI service down, receiver hangs), each with a postmortem; runbooks corrected after them (brief is refused 503 at once when the AI is down; TargetDown vs BriefQueueStuck timing).
- Backups: `backend/scripts/backup.js` (URI from env only and redacted; refuses a non-empty target without `--force`); measured dump 0.8 s, restore 10.9 s for 214,263 docs. My own bug found by the round-trip test: mongorestore ignored the dump when the URI named a database.
- Tail sampling in the collector (every error, every trace over 500 ms, 10% of the rest; default stack still 0.1).
- Supply chain: licence check, SBOM job, every workflow action pinned to a SHA. a11y: axe on every main page plus a keyboard-only path; it found tabs pointing `aria-controls` at nothing (critical) and links in text without an underline (serious); both fixed, 0 violations now. Keyboard drag flake fixed (smooth scroll in the KeyboardSensor): 0 failures in 272 runs, before 1 in 100.
- Seven runbooks with an alert link each; weekly workflow (backup round trip).

**Verified:** lint, typecheck, format:check, docs:check clean; backend 1560 passed (2 skipped), `src/services` lines 99.41%; frontend 1017; AI 235; e2e 49 (incl. the new a11y spec; the e2e server now runs `AGENT_ENABLED=true`); isolation 4. Two tests were flaky under load in the first full run (the step-down could re-elect the same node; a late limiter write was counted) and were fixed (the step-down is retried until the primary changes; the limiter flushes before counting), 3 clean reruns.

**Red-first, honestly:** red first: CSV BOM, 415, search U+2028, plan-schema `title` (2), Tabs `aria-controls`, relay batch test. Verified by mutation instead: worker-kill (`lockedUntil` mutated), tail-sampling threshold, default sampler. **Not red-first:** the strengthening tests written after Stryker survivors, the limiter property and OpenAPI generator tests, the insights `it.each` cases, the stepdown test (a characterization), the backup refusal tests and the bench scripts (no tests). Phase 6 to 9 tests were mutation-checked through the Stryker run (limiter 97.7%).

**Honest limits / not done:** no Docker here, so the tail-sampling smoke, the `licenses`/`sbom` jobs and `weekly.yml` have CI as their first run. Alert timing was not observed in drills (no Prometheus). Login/register visual baselines need the `visual-baselines` workflow. Production sampling is decided in phase 11.

**Next:** phase 11 (the demo on Atlas M0), the open drill actions in [known-issues](docs/known-issues.md).

---

## 2026-12-19 · 97-98 plan, Phase 0: baseline

**Goal:** record where every gate stands before the 97-98 plan changes anything.

**Changed:** `docs/evidence/baseline/` (saved gate outputs), [docs/quality/before.md](docs/quality/before.md), `pytest-cov` added to `AI/requirements-dev.txt`, `.coverage` and `.hypothesis/` ignored in `AI/.gitignore`. No source code changed.

**Verified:** lint, typecheck, format:check, docs:check, backend (1560 passed), frontend (1017 passed), AI pytest (235 passed, 94% coverage), e2e (49 passed). Mutation scored 86.42% overall. The gates were run one at a time after an overlapping run failed on Mongo start-up timeouts; details in before.md.

**Next:** Phase 1, deploy readiness (prod compose overlay, Mongo auth, Qdrant API key, Caddy, ARM build, TRUST_PROXY test).

---

## 2026-12-19 · 97-98 plan, Phase 1: deploy readiness (Oracle ARM VM)

**Goal:** make the stack deployable to an Oracle Always Free ARM VM behind Caddy, and prove it with real Docker.

**First, Security:** the red Security workflow was trivy HIGH in busybox from `node:24-alpine`. The backend runtime stage now runs `apk upgrade --no-cache`; the AI Dockerfile's `\n` (a literal, not a line continuation) is fixed. Trivy on all three images, same flags as CI (HIGH,CRITICAL, fixed only, no ignores): clean ([docs/evidence/docker/](docs/evidence/docker/)). Security is green on main (run 50484812497).

**Changed:** [docker-compose.prod.yml](docker-compose.prod.yml), [deploy/](deploy/) (Caddyfile, mongo-init.js, env names, backup and restore-drill scripts, systemd timer), Qdrant API key (`AI/app/config.py`, `AI/app/rag/store.py`), CI jobs `prod-overlay` and `arm64`, optional `deploy-ssh.yml` and `uptime.yml`, [docs/deploy.md](docs/deploy.md), [docs/OWNER-TASKS.md](docs/OWNER-TASKS.md), [ADR 0031](docs/adr/0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md).

**Verified with real Docker (8 GB cap):** the dev stack boots and `docker-smoke.sh` passes (uids 101/1000/1000/10001/999); the prod overlay refuses to render without any one of ten secrets, publishes only `127.0.0.1:8080`, boots healthy, Mongo refuses no credentials and a wrong password, the app user sees only `nimbus-crm`, Qdrant answers 401 without its key; all three images build for linux/arm64 (100 s, 249 s, 154 s under QEMU) and bcrypt and the Python wheels load; a real backup restores into a scratch database with equal counts, and strict mode fails once live data has grown.

**Found and fixed on the way:** Qdrant's upstream image runs as root (a one-shot chown plus uid 10002 in the overlay); the restore drill first printed the Mongo root password in an error (now a 0600 config file, nothing on a command line); a rate-limiter test flaked under load because earlier instances' sweeps flushed into a later test (teardown flushes them).

**Flake seen at the gate:** `tests/chaos/stepdown.test.js` failed once in a full backend run (all-green on the immediate rerun, and 3 of 3 alone); the failure text was not captured, so it is not diagnosed. The earlier phase already fixed two step-down flakes of this family. Full-suite output after this phase: [backend-after-phase1.txt](docs/evidence/baseline/backend-after-phase1.txt).

**Honest limits:** nothing here ran on an Oracle VM, on real ARM hardware, or behind real Caddy (QEMU stands in for ARM; Caddy's header behaviour is asserted from its config and the Express tests, not from a live Caddy). The OCI upload path of `backup.sh` was not run (no bucket); its file target was. The dev override cannot start on this machine while a local mongod holds 27017, so the dev smoke ran on the base file only (the documented deployment shape).

**Next:** Phase 2, the demo database and demo accounts.

---

## 2026-12-19 · 97-98 plan, Phase 2: demo database and accounts

**Goal:** a server that can run as a public demo: seeded data, one-click sign-ins, harmless to publish. Decision: [ADR 0032](docs/adr/0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md).

**Changed:** `Organization.isDemo`; `DEMO_MODE` config; `backend/src/demo/` and `demoSeedService` (two orgs, 12 months of invented data, accounts from `DEMO_PASSWORD_*`); `scripts/seed-demo.js` (`--reset`); a `demo` claim in the access token and the 403 `DEMO_READ_ONLY` guards (`middleware/demo.js`) on password, member, org-settings and webhook writes and imports over 500 rows; stricter API, chat and brief limits for demo orgs; the worker's nightly reset at 03:00 IST (`demoResetService`, `SystemJob` lease); public `GET /api/v1/auth/demo`; "Try as" buttons on the login page; the e2e server seeds the demo orgs; demo env names in both compose files and `deploy/.env.production.example`.

**Verified:** new backend tests (seed 17, guards 17, reset 6), 2 frontend tests, 3 e2e (one per role). Docker stack seeded for real, twice (second run unchanged); counts, the redacted endpoint answer and a manager login (200) are in [docs/evidence/demo/](docs/evidence/demo/).

**Honest limits:** the hosted URL does not exist until the owner deploys (OWNER-TASKS #10). Old Qdrant vectors of a reset organisation stay unreachable but are not deleted.

**Next:** Phase 3, real AI (Groq, Ollama fallback, local Hugging Face models).

---

## 2026-12-19 · 97-98 plan, Phase 3: real AI

**Goal:** real models without a paid API: Groq's free tier with an Ollama fallback, local Hugging Face models for search. Decision: [ADR 0033](docs/adr/0033-real-ai-groq-with-an-ollama-fallback-and-local-hugging-face-models.md).

**Changed:** `AI/app/providers/` gained `groq.py`, `bucket.py` (free-tier token bucket) and `fallback.py`; `rag/embeddings.py` and `rag/rerank.py` gained the fastembed `hf` embedder and `hf-cross-encoder` reranker; per-reranker refusal cut; the AI image bakes both models in; the prod overlay defaults to Groq + Ollama + hf and adds an `ollama` service; evals take `--provider groq` (`evals/patient.py` waits out the free tier); weekly Groq eval job that skips without the secret; AI coverage gate 95% in CI.

**Verified:** AI pytest 320 passed, 1 skipped (98% coverage); a Groq 400 that carries the model's text (`json_validate_failed`, `tool_use_failed`) is a bad answer, found by the live agent eval. Live Groq brief eval (19/20 briefs), Ollama brief eval (16/20), agent eval on `gpt-oss-120b` (tool choice 0.66), RAG with the local models (recall@5 1.0, MRR 1.0 against 0.943); image 395 MB to 899 MB, works with the network off, Trivy clean. Evidence in [docs/evidence/ai/](docs/evidence/ai/).

**Honest limits:** Groq's free tier is 8,000 tokens a minute and 100 requests a day on the 20b model; eval latencies include waits for it; the Ollama run had one 35-minute case, undiagnosed; the refusal cut 0.72 comes from 32 golden questions; no real Groq-down drill yet (Phase 6).

**Next:** Phase 4, code quality (ts-check everywhere, file splits).

---

## 2026-12-19 · 97-98 plan, Phase 4: code quality

**Goal:** every backend file type-checked, no file over 300 lines, no lint suppressions in JS. Decision: [ADR 0034](docs/adr/0034-every-source-file-is-type-checked-and-under-300-lines.md).

**Changed:** `// @ts-check` on all of `backend/src` (`CHECKED_FOLDERS` is `['src']`) with typed request helpers `actorOf`, `param`, `validatedQuery`; twelve services split by job with their exports kept (import, chat, webhook, auth, agent tools, org admin, rag index, deals, brief, job, lead score, agent); `npm run size:check` in the `repo` job; frontend `api`, `lib`, `context` and `hooks.js` checked (13 to 24 files); the three react-refresh disables removed by moving `useSession`, `useNotifications` and `inputClasses`.

**Verified:** backend 1607 passed (2 skipped), frontend 1019, e2e 52, pytest 319 (1 skipped); lint, typecheck, format and docs checks clean. Outputs: `docs/evidence/baseline/backend-after-phase4.txt`, `other-after-phase4.txt`.

**Honest limits:** frontend `components`, `layouts` and `features` are not type-checked yet (about 115 errors in components and layouts alone); the Python `type: ignore` and `noqa` comments in AI/app stay, each with a reason.

**Next:** Phase 5, mutation scores and test depth.

---

## 2026-12-20 · 97-98 plan, Phases 5 and 6: test depth and operational proof

**Goal:** mutation scores and coverage gates (Phase 5); guards, alerts and real failure drills (Phase 6).

**Changed:** Phase 5: module-load tables in `ssrf.js`, `ownership.js`, `outboxService.js` and `idempotency.js` became call-time functions so Stryker can mutate them; new tests and two property suites; mutation in the weekly workflow (break 90); coverage gates for middleware, routes and the frontend (90/85). Phase 6: an access token without `sub`, `orgId` or a known role is a 401; the notification list shows an error with Retry when mark-read fails; `static-rules.test.js` forbids `new: true`; the AI service counts provider fallbacks on its Prometheus listener; alerts `WebhookDeadDeliveries` and `AiProviderFallbacks`; four Docker drills (`scripts/chaos/docker-drill.mjs`), whose first finding was fixed: with MongoDB down the api now answers 503 `SERVICE_UNAVAILABLE` with `Retry-After` in 3 s (it hung or gave a 500 after 10 s).

**Verified:** mutation all-files 92.70 (`docs/evidence/mutation/phase5-scores.txt`); Docker-stack fuzz 5,556 cases, 0 failures (`docs/evidence/fuzz/`); drill timelines in `docs/evidence/drills/`, including the Mongo re-run after the fix.

**Honest limits:** the hung-AI chat takes more than twice `AI_TIMEOUT_MS` (18 s with 8 s) and has no single deadline: open. `/health` does not check the database. The Groq drill was not re-run after the metric fix (unit test only). The Mongo fix was written with its test in one step, not shown failing first.

**Next:** Phase 7, email and verification.

---

## 2026-12-20 · 97-98 plan, Phase 7: email

**Goal:** close the two email gaps in CLAUDE.md section 9 (no verification, no sending). Decision: [ADR 0035](docs/adr/0035-email-through-a-port-with-verification-reset-and-invite-links.md).

**Changed:** `emailService.js` (one `sendEmail`, console or SMTP through nodemailer), `config/email.js` (checked at boot; production with email on needs SMTP), `authEmailService.js` (verification token, resend with a one-a-minute cooldown, reset and invite mails). With `EMAIL_ENABLED=true`: register answers 202 with no session, sign-in is 403 `EMAIL_NOT_VERIFIED` until the link is used, reset and invite go by mail (an invite whose mail fails falls back to the link in the admin's response). Frontend: `/verify-email`, the check-your-email notice with resend. `docker-compose.mail.yml` (Mailpit), `scripts/smoke-mail.mjs`, a CI step in the `docker` job. Dependencies: nodemailer; dev: smtp-server, mailparser.

**Verified:** `tests/email-verification.test.js` (19 tests through a real SMTP sink), frontend `EmailVerification.test.jsx`; the smoke against real Mailpit in the compose stack passed all 11 steps (`docs/evidence/mail/smoke-mail-mailpit.txt`); the api log held no token.

**Honest limits:** only Mailpit was used, no real provider (owner task 11). Verify and resend have no limit beyond the cooldown and the general limiter. Registration still reveals a known email (`EMAIL_TAKEN`).

**Next:** Phase 8, the audit prompt and `after.md` stubs, then stop for the owner's fresh audit.

---

## 2026-12-20 · Audit round 1: the follow-ups from my own report

**Goal:** the owner ran audit round 1 and asked for every S0 to S2 to be fixed test-first, plus six items from my report. **The round-1 report file (`docs/evidence/final/audit/round-1.md`) is not in this repository** (the folder holds only `.gitkeep`, and no copy exists on disk or on any branch), so the S0 to S2 findings could not be read and are **not fixed yet**; only the six items were done.

**Changed (each with a test that failed first):** one deadline for a whole chat turn (`backend/src/services/chatService.js::startChat`; a frozen AI service now ends the turn in 9.0 s with an 8 s timeout, was 18 s); `GET /ready` pings MongoDB and the compose api healthcheck uses it (`readinessService.js`; `/health` stays the liveness check); verify and resend limits (`mailThrottleService.js`: 5 resends a window per address, 20 per IP, 30 token tries per IP, 429 for everyone alike); registration answers a known address exactly as a new one while verification is on (the address's owner is mailed; with email off it is still `EMAIL_TAKEN`); regression tests through a real route and `connectDB` for the Mongo 503 fix, run against the code before the fix to show they fail there. A bug found by re-running the Groq drill: `AI/app/main.py` built a second app on a second read of `app`, so the metrics listener (bound once) served a registry nobody counted into and every AI metric on :9466 stayed at zero; fixed with a test that failed first.

**Verified:** drill re-runs saved in `docs/evidence/drills/` (`2026-12-20-mongo-down-ready.txt`, `2026-12-20-ai-hung-after-deadline.txt`, `2026-12-20-groq-down-rerun.txt`, which shows `provider_fallback_total` from the live listener).

**Next:** the owner supplies round 1's report; fix its S0 to S2; then ask for round 2.

---

## 2026-12-20 · Audit round 1: R1-01 to R1-21

**Goal:** fix every finding of `docs/evidence/final/audit/round-1.md`, test first.

**Changed:** one row per finding in `docs/evidence/final/audit/round-1-fixes.md`. S1/S2: agent proposal details, loopback-only compose ports and no published JWT secret (`jwtSecret.js`), converted-lead status guard, 415/400 for bad charset/encoding/gzip, README and coverage badges from a saved CI run, security.md and known-issues.md brought current. S3/S4: atomic reset-token use, telemetry org label, `ChatAnswersFailing` alert, invite list and revoke, IPv6 /64 login throttle, digest-pinned images, CSP, least-privilege CI and deploy trigger, `any` ratchet, free-text length caps on both sides, demo profile guard, reset message for unconfirmed accounts.

**Verified:** red-then-green runs per fix (saved in the scratchpad batch and cited in the fixes table); backend 1739 passed 2 skipped; frontend full suite passed after fixing two parity test rows; e2e 52 passed; pytest 321 passed, 1 skipped; lint, typecheck, format, docs, size and CI script tests pass. 200-run telemetry evidence in `docs/evidence/final/audit/telemetry-process-200-runs.txt`.

**Honest limits:** R1-16 is not fixed: the three files scored 58 to 61 under Stryker and I did not lower the threshold (`docs/evidence/mutation/round1-scores.txt`). promtool, the Docker, CSP and AI-image checks are proven by CI only (no local Docker). 32 `any` remain, as a ratchet.

**Next:** audit round 2.

---

## 2026-12-20 · Before round 2: groq-evals and R1-16

**Goal:** the owner asked for the weekly `groq-evals` job to skip cleanly without a key, and for the three R1-16 services to reach a 90 mutation score with real tests.

**Changed:** `weekly.yml`: the skip step runs from the repo root (`AI/` does not exist before the checkout) and prints a notice; a test in `scripts/ci/supply-chain.test.mjs` failed first. New tests `auth-recovery-details`, `leads-service-details` (including rollback tests that make the audit write fail), `agent-proposal-view`. Per-file floors (`scripts/ci/mutation-floors.json`, `npm run mutation:floors`, run by the weekly job after Stryker).

**Verified:** manual `workflow_dispatch` run 50628307133: the skip step succeeded and every later step was skipped (the key-present path was not run: the repo has no key). Stryker (`docs/evidence/mutation/round1-r16-scores.txt`): `agentProposalView.js` 100, `authRecoveryService.js` 89.53, `leadsService.js` 84.91; total over all targets 92.00.

**Honest limits:** two files stay under 90 (floors at their measured scores; reasons in `docs/testing.md`); the key-present Groq path is untested.

---

## 2026-12-21 · Audit round 2: R2-01 to R2-09 and the suspected items

**Goal:** fix every finding of `docs/evidence/final/audit/round-2.md`, test first, then stop (round 3 is run by the owner).

**Changed:** one row per finding in `docs/evidence/final/audit/round-2-fixes.md`. S2: a delete removes notes and linked activities (backfill script), a removed member is refused at once ([ADR 0036](docs/adr/0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md)), every admin action is audited in its transaction, stale known-issues entries and a `docs:check` rule against open-and-resolved items. S3/S4: closes-change refused on a stage with deals, the `/api` and mail limiters count IPv6 by /64, mutation floors and the weekly job as a gate, workflow images pinned by digest and the tools archive checksummed, a clean api image, CLAUDE.md rule 5. Suspected: SSRF local-use NAT64 and SIIT prefixes, the import worker refuses a job whose user is gone or cannot write, the email pre-registration case documented in known-issues.

**Verified:** backend 109 files, 1833 passed 2 skipped (1835 in CI); frontend 1091; e2e 52; pytest 321 passed 1 skipped; lint, typecheck, format, docs, size, any (32), and the node CI scripts green. CI, Security and Pages green on the last commit; weekly run 50781389075 green (mutation 92.02, floors pass).

**Honest limits:** the first push turned CI red (leads floor test) and the first weekly run failed on its floors step: leads scored 83.18 in CI against 84.1 locally; fixed forward, then the next weekly run passed. The `src/services` line coverage is 98.65, exactly at its gate. The email pre-registration case is documented, not fixed. No local Docker: the api-image check ran only in CI.

**Next:** the owner runs audit round 3 (`docs/quality/audit-prompt.md`, N = 3).

---

## 2026-12-21 · Audit rounds 3 and 4: every open finding fixed

**Goal:** fix every finding open at `30b3a06` (round 3, not fresh-context; round 4, independent): three S2, five S3, the S4s.
Record: [round-3-4-fixes.md](docs/evidence/final/audit/round-3-4-fixes.md); one new decision,
[ADR 0037](docs/adr/0037-removing-or-demoting-a-member-takes-back-what-they-planted.md).

**Changed**
- A removed or demoted member's power goes at once and so does what they planted: `invitedBy` on invites, `createdBy` on
  webhooks, `takeBackPower` in the removal's or role change's transaction (invites pulled, webhooks disabled, queued imports
  failed, pending proposals rejected, counts in the audit entry), a revocation row that carries the new role so the old token is
  refused, and `acceptInvite` re-checks the issuer (R3-01, N4-01).
- A note or activity create writes to its parent in its own transaction, so a delete conflicts with it; a convert that lost to a
  delete is a 404 (R3-02, N4-04). The import worker re-reads the user in every batch (R3-03).
- The revocation reload keeps a noted revocation and times out (R3-04, R3-05); the Mongo client has `socketTimeoutMS`,
  `connectTimeoutMS` and `maxTimeMS`, and a hung read now fails in 11.3 s instead of 45.7 s (N4-02).
- Admin audit entries need `members:manage` to read (R3-06); joining is audited (R3-10); `throttleIpKey` hex-mapped and `::`
  (R3-11); SSRF `100::/64`, `2001:2::/48`, `2001:10::/28` (R3-14); an oversized request line or headers get the envelope in the
  api and nginx (N4-05). `ssrf.js` was over the size rule and its host checks moved to `ssrfHost.js`.
- Containers drop capabilities and run read-only (N4-03); the api and AI images lose dev files (R3-12); the MongoDB tools use the
  vendor feed's version and hash (R3-08); docs say the weekly mutation job is a gate (R3-09); `after.md` numbers refreshed and the
  weekly all-target score saved (R3-13).

**Verified (local, saved under [docs/evidence/final/fixes/](docs/evidence/final/fixes/))**
- Each fix has a red run (the new test failing on the old code) and a green run, listed in the record.
- Backend `npm run test:coverage`: 1889 passed, 2 skipped; `src/services` 99.56% lines (gate 98.65, margin 0.91), branches 89.43%.
- Frontend 1091 passed; `pytest` in `AI/` 321 passed, 1 skipped; `npm run e2e` 52 passed.
- `npm run lint`, `typecheck`, `format:check`, `docs:check`, `size:check` pass.
- Not run locally (no Docker by rule): the hardened stack, the image check and the nginx change; the CI `docker` job proves them.

**Next:** CI, Security and Pages green on the final commit; then an owner-run audit round 5. Phase 9 (final `after.md`, final docs) waits for it.

**CI for the fixes:** CI run 50820929780 (all jobs green, including `docker` with the hardened stack and `prod-overlay`), Security run 50820929854 and Pages run 50820929810 on commit fa8d1f5; `src/services` 99.56% lines, 89.37% branches in CI (margin 0.91 over the 98.65 gate). The first push (b3df7ca) failed `prod-overlay` because base and overlay both listed `security_opt`; the hardening now lives in the base file only and the overlay proof checks the merge.

---

## 2026-12-21 · Phase 9: after.md complete and the final docs pass

**Goal:** fill the before-and-after table from saved runs, bring CLAUDE.md, known-issues, the readme and security.md up to date,
and get CI, Security and Pages green on the final commit. Audit round 5 (fresh) is still pending.

**Changed**
- The weekly mutation run on f1d23fe (50832281777) **failed its floors step**: `leadsService.js` 84.40 (floor 85), `authRecoveryService.js` 89.01 (89.5) and
  `ssrf.js` 89.56 (90.9), all touched by the round 3 and 4 fixes. No floor was lowered. Added tests: byte-by-byte rows for the
  `2001:2::/48`, `2001:10::/28`, NAT64 and mapped-IPv4 rules in `ssrf.test.js`, a new `ssrf-host.test.js`, a convert-versus-delete test
  and an accept-one-of-two-invites test; `ssrf-host.test.js` and `dependents-race.test.js` joined the Stryker test list; `ssrfHost.js` got a floor
  (88). Next weekly run (50846932965) passed: 92.82 overall, leads 85.32, authRecovery 90.11, ssrf 93.42, ssrfHost 90.77.
- `docs/quality/after.md` is complete (headline table, mutation, evals, audit history, what is still not proven).
- readme: features, honest status (not deployed, no real users), quality pointer, architecture table with qdrant; known-issues: header,
  stale lint-disable item resolved, rows for audit rounds 1 to 4, mutation items; security.md: the SSRF ranges and the mutation score; testing.md: the mutation table.

**Verified**
- Local runs on f1d23fe, saved in [docs/evidence/final/phase9/](docs/evidence/final/phase9/metrics.txt): frontend 80 files 1091 passed; pytest 321 passed, 1 skipped; e2e 52 passed;
  backend after the new tests 117 files, 1928 passed, 2 skipped.
- `npm run lint`, `typecheck`, `format:check`, `docs:check`, `size:check`, `any:check` and `mutation:floors:test` pass.
- CI, Security and Pages on 2d151d5: CI run 50853211237, Security run 50853211134, Pages run 50853211204, all success.

**Honest limits:** `leadsService.js` has 0.32 of margin over its floor in CI, and was 88.07 locally (unexplained gap); `rateLimit.js` and
`references.js` fell since Phase 5 and have no floor; the Schemathesis fuzz was not re-run after the round 1 to 4 fixes (no local Docker).

**Next:** the owner runs audit round 5 in a fresh session; then the deploy ([OWNER-TASKS](docs/OWNER-TASKS.md)).

---

## 2026-12-22 · Audit round 5 (the last) and its fixes

**Goal:** commit the independent round 5 report, fix everything it found test first, bring the final docs up to date, and get CI,
Security and Pages green on the final commit. There is no round 6.

**Changed** (details: [round-5-fixes.md](docs/evidence/final/audit/round-5-fixes.md))
- N5-01 (S1): `backend/src/services/actorStanding.js::assertActorStillMay` is the first write of `backend/src/services/webhookService.js::create`, `::update` and
  `backend/src/services/orgAdminService.js::inviteMember`, so a removal or demotion that commits while such a request is in flight conflicts with it and
  wins (ADR 0037). `member-power-race.test.js`: 50 runs each against the removal and the demotion; it failed 17 of 50 on the old code.
- N5-08 (S2): the driver's pool errors are a 503 with `Retry-After` (`errorHandler.js`).
- N5-09, N5-05, N5-10: nginx's own refusals are the JSON envelope (including its internal 494 for an oversized header, which the first CI
  run of the change caught), `/ready` reaches the API, the shell has nosniff and a Referrer-Policy; the docker smoke checks all three.
- N5-04: the six tests that missed their budgets under load carry a longer one; testing.md says the suites assume an idle machine.
- N5-06 and the other S4 items: Qdrant's root user in the base file, the open port, export and version-gap items are in known-issues with
  reason, risk and workaround; the doc claims were corrected (CLAUDE.md, security.md, ci.md, DESIGN.md); the measured hung-MongoDB times
  are stated; one backend test count with its source (after.md, ci.md).
- Security: a new pip-audit finding on pillow 13.0.0 with no fixed version failed the Security run; ignored with its reason and a review
  date in `security.yml` (the AI service never decodes an image).

**Verified**
- Local: lint, typecheck, format:check, docs:check, size:check, any:check and the node CI scripts green; backend 118 files, 1935 passed,
  2 skipped; the four touched frontend files 115 passed (the whole suite, 80 files, 1091 passed, before the timeout-only changes; this
  machine then stalled and the full frontend run timed out, see testing.md).
- CI run 51007213284 on d2818dd: backend 118 files, 1936 passed, 1 skipped; `src/services` 99.56% lines, 89.53% branches (margin 0.91
  over the 98.65 gate); frontend 80 files; e2e 52 passed; all CI jobs green including `docker` with the nginx change.

**Honest limits:** the nginx change was not run locally (no Docker by rule); there is no audit of the round 5 fixes; Qdrant is still
root in the base compose file.
- The weekly mutation run after the fixes ([51010212514](https://github.com/aditsharma14/AI-CRM/actions/runs/51010212514)) passed its floors: 92.90 overall, leads 86.24, [table](docs/evidence/mutation/weekly-51010212514-all-targets.txt).
- The observability smoke failed once on the round 5 docs commit (it counted 5 of 400 sampled traces before they had all flushed); it now counts until the number stops changing, same bounds. CI, Security and Pages on 85da53d: success.

---

## 2026-12-25 · Plan 80, stage 1 so far: data that lies (D1, D3, D4, D5)

**Goal:** the first defects of [docs/quality/PLAN-80.md](docs/quality/PLAN-80.md).

**Changed:** a deal value is 0 to 10 billion with at most 2 decimals (D1); confirming an agent action is one transaction (D3, D4); a PATCH may carry `ifUpdatedAt` and the edit dialogs send only what changed (D5, [ADR 0038](docs/adr/0038-a-save-carries-the-updatedat-it-was-based-on-and-a-stale-one-is-refused.md)); remove, rotate secret, redeliver and purge of a webhook re-check the sender in their transaction.

**Verified:** every fix has a test that failed first. Backend in 4 shards, exit 0, 123 of 123 files ([evidence](docs/evidence/plan80/backend-shards-exit.txt)); frontend 82 files, 1106 tests on the second run (the first had two timeouts in the demo app test, recorded in [progress.md](docs/quality/progress.md)).

**Next:** push and read CI, then D2 (money as whole minor units).


---

## 2026-12-25 · Plan 80, D2: deal money as whole minor units

**Goal:** sums of deals exact to the unit ([ADR 0039](docs/adr/0039-deal-amounts-are-stored-and-summed-as-whole-minor-units.md)).

**Changed:** `Deal.valueMinor` (integer, hidden from the API) and integer counters; `migrate-deal-money.js` with dry run, apply, check and rollback. After review: a deal that cannot be stored counts as 0 in counters and groupings; `Organization.dealMoneyReady` makes new code read the decimals until an org is migrated; rollback touches only orgs holding new data and rebuilds decimal totals from the deals (safe 0, 1 or 2 times); apply repairs a `valueMinor` the previous code left stale and lists each repair.

**Verified:** `deal-money-legacy.test.js` (incl. 5 seeded apply/rollback/apply rounds with old and new code in between); reverting two of the fixes made 5 of its tests fail. Backend in 4 shards, exit 0 each (shard 1 needed two reruns after tests that predate the flag were corrected; 126 of 126 files; [exit codes](docs/evidence/plan80/backend-shards-d2-exit.txt)). One `ECONNRESET` in one run of the new file while another session's vitest ran on this machine; 3 later runs passed ([output kept](docs/evidence/plan80/d2-review-3.txt)). Real migration output: [d2-migration-demo.txt](docs/evidence/plan80/d2-migration-demo.txt).

**Limit:** a deal beyond 2^53 minor units (like 1e300) can never be stored: `--apply` and `--check` exit 1 until someone decides about it.

**Next:** push, read CI; then the 3,000-run deal-history test and the two-session browser test.

---

## 2026-12-25 · Plan 80, stage 2: a removed member's records, a deleted record's links (D6 to D11)

**Goal:** no record owned by nobody, no link to a deleted record ([ADR 0040](docs/adr/0040-a-removed-members-records-move-and-a-deleted-records-links-are-cleared.md)).

**Changed:** removing a member moves their records to a member the admin chooses (default: the remover), in one transaction with one audit entry; deleting a company, contact, deal or lead clears what pointed at it; a note keeps its author's name; screens say what will move or unlink; two backfill scripts. The review found saves that overlapped a delete or a removal passing it unseen, so saves now write the row they depend on (references, the owner's user row, the import batch's user row, the team's members).

**Verified:** each defect has a test that failed first ([D6](docs/evidence/plan80/d6-before.txt), [D7](docs/evidence/plan80/d7-before.txt), [overlap: 17 of 19 failed](docs/evidence/plan80/overlap-before.txt)). Backend 4 shards, frontend 1109 tests, e2e 54, lint, typecheck, format, docs, `any` and size checks. Lock cost: 20 parallel creates by one user p95 413 to 1,017 ms (none lost); at 100 about 3 s.

**Limit:** the `a lead is created` overlap row passes without its lock; only the random rounds guard it. The agent's confirm has no overlap test of its own.

**Next:** push, read CI; stage 3 (`credentialVersion`).

---

## 2026-12-25 · Plan 80, stage 3: a password change or reset ends every older session and link (D12 to D15)

**Goal:** after a password change nothing signed before it works, and a reset request does not say who has an account ([ADR 0041](docs/adr/0041-a-password-change-or-reset-ends-every-older-session-and-link.md)).

**Changed:** `User.tokenVersion`, the `tv` claim, `minVersion` on the revocation rows and one merged standing per user (removed is final, newest role, highest version); `credentialService.js` does a change or reset as one conditional update in one transaction (two changes at once: 200 and 409); the Profile screen signs this device out with a notice; a reset request answers in the same time for every address (60 ms floor).

**Verified:** `credential-version.test.js` failed first (7 of 10, [before](docs/evidence/plan80/d12-d14-before.txt)); the timing test failed first (7.9 vs 4.2 ms) and now shows 77.7 vs 77.6 ms over 200 requests each. Backend 4 shards exit 0, frontend 1111 tests, e2e 55 (a change-password flow added to `reset-password.spec.js`).

**Limit:** another replica keeps an old token for up to 5 seconds; a change signs every device out.

**Next:** push, read CI; stage 4 (forms, D16 to D20).

---

## 2026-12-26 · Plan 80, review of stage 3

**Changed:** a session is only started while the `tokenVersion` that was read is still current (sign-in, refresh, the grace-window sibling; 401 and nothing issued otherwise); a successful reset clears that account's own login counters and nobody else's ([ADR 0042](docs/adr/0042-a-successful-reset-clears-that-accounts-login-counters-and-nobody-elses.md)); the front end ends a session only on a 401 and otherwise shows "Reconnecting" and asks again; an overlap test for the agent's confirm.

**Verified:** each had a test that failed first (6 of 8, 2 of 4, 10 of 10). Backend 4 shards exit 0, frontend 1121, e2e 56 (a reconnect spec in a real browser).

**Limits:** the random 40-round session race passed before the fix too (the window is too narrow); the agent-overlap rows also pass with the note lock off, because the delete conflicts with the confirm through another write.

**Next:** stage 4 (D16 to D20).


---

## 2026-12-26 · Plan 80, stage 4: the forms say what the user typed and reach every field (D16 to D20)

**Goal:** a cleared field stays cleared, a manager can give a record to a colleague and set a company, contacts and currency from the UI, an event cannot end before it starts, and the email templates are used ([ADR 0043](docs/adr/0043-a-blank-clears-in-an-update-is-not-given-in-a-create-and-every-daily-field-has-a-control.md)).

**Changed:** first, CI on a997a21 was red (entry chunk gzip over its budget): the refresh retry loop and its banner load only when the server is out of reach, budget untouched. Then `clearable` in the update schemas and `$unset` in `crudService` update (a required field or an owner refuses a blank), `activitiesService.update` checks one-sided `endAt`/`startAt` against the stored record, one `OwnerField`/`RecordField`/`ContactsField` (on `Combobox`, server search) on the lead, deal, contact, company, task and event forms, owner columns in the lists, the demo answers the same, `Combobox` reopens on a click after a choice, "Email this lead" (`mailto:`). `''` in a create is still "not given" (CLAUDE.md §7.1 now says both). The redactor change and `scripts/redact-secrets.mjs` in the working tree were mine (the `?token=` rule, committed in bf48993); nothing else of it is left.

**Verified:** `clear-fields.test.js` failed first (31 of 56) and passes (56, then a 57th for the audit, outbox and queues); frontend tests for the forms, pickers, demo, parity, mailto; 4 backend shards exit 0, frontend 1161 tests and coverage gate, e2e 60 (clear a phone and reload, assign with the keyboard and see it as the colleague, a deal with a searched company at 360 px, axe on the open picker).

**Limits:** the visual baselines (Linux only) need `visual-baselines.yml` for the changed dialogs; email templates are on the recommended option and the owner may still choose to remove them ([OWNER-TASKS 12](docs/OWNER-TASKS.md)).

**Next:** push, read CI; stage 5 (walk it as users).

---

## 2026-12-26 · Plan 80, stage 5: walk it as users, and why CI failed

**Goal:** browser journeys for what stages 1 to 4 changed, and an explanation of every failed CI run.

**Changed:** one shared refresh retry loop and banner; a cleared field with a default goes back to it (ADR 0043); four journeys in `frontend/e2e/journeys.spec.js` (the control port got `/worker` and `/issue-invite`); an event's cleared end is now sent (found by the journey); the step-down test keeps the old primary out 60 s; the brief leak check looks for the whole phone number; the rate-limit overshoot test pins the clock mid-window; [ci-failures.md](docs/quality/ci-failures.md) and a workflow-to-spec map in [docs/testing.md](docs/testing.md).

**Verified:** each journey fails with its protection undone (scratch copy). Backend 4 shards exit 0, frontend coverage gate, e2e 64 passed, root checks. Evidence in docs/evidence/plan80/.

**Limits:** one unexplained journeys failure (1 in the first 10 runs; log lost); the board keyboard flake is open; the entry chunk is 3 bytes over its budget on this Windows build (CI passed); mutation floors wait for stage 7.

**Next:** stage 6.

