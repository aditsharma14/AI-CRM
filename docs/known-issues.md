# Known issues

Everything known to be wrong, missing or unverified that isn't a top-level gap in [CLAUDE.md](../CLAUDE.md) §9,
plus a record of what has been resolved. Newest resolutions first.

## Open findings (verified 2026-10-29, updated 2026-11-03; GitHub issue numbers in brackets)
- **Invites and webhooks made before audit rounds 3 and 4 have no recorded creator** (`invitedBy`, `createdBy`: [ADR 0037](adr/0037-removing-or-demoting-a-member-takes-back-what-they-planted.md)). Removing or demoting their maker cannot take them back; invites expire within 7 days, an old webhook stays until the owner reviews the list (the creator column reads empty). `acceptInvite` lets an invite with no recorded issuer through.
- **A hung MongoDB still holds the first request about 11 s** (5 s socket timeout, then the driver's one retry on a fresh connection, 3 s connect timeout and server selection; measured 11.3 s, [evidence](evidence/final/fixes/mongo-hang-green.txt); it was 45.7 s). Turning the retry off would make it 5 s but also stop the retry that rides out a primary step-down, so it stays on.
- **Audit round 3 and 4 code changes touch files with mutation floors** (`leadsService.js`, `ssrf.js`, `references.js`): the next weekly run decides whether their floors still hold; no new local mutation run was made for this change set.
- **The container hardening (`read_only`, `cap_drop`) was proven by CI, not locally** (no local Docker by rule); a service that needs a writable path other than `/tmp` fails the CI `docker` job and is fixed forward.
- **Caddy's own header limits are not tested** (N4-05): the api and nginx answer an oversized request line in the envelope; Caddy in front of them answers with its own default.
- **A note or activity created against a parent that a concurrent delete takes is refused as a 400 `VALIDATION_ERROR`, not a 404** (R3-02): the create reports a missing parent like any other missing reference, which keeps the existing contract; only a convert that lost to a delete answers 404.
- **Webhook delivery is about ten sequential round trips** (phase 10, [docs/capacity.md](capacity.md#worker)): a worker delivers 26 events a
  second and four deliver about 120 (1,200 events, on battery power). Fan-out used to be the bottleneck (two journalled
  writes per event, repeated by every worker) and is batched. What remains per delivery is the claim (three reads and a
  write), the endpoint read and the result write; a worker does one delivery at a time. Fine for a CRM's event volume.
- **Tracing costs time at full sampling, and the HTTP instrumentation is where it comes from** (phase 9, per instrumentation,
  [bench/tracing.md](../bench/tracing.md)). On the lead list at 10 connections, each run bracketed by tracing-off runs and the
  3-run median taken: HTTP alone p95 50 ms against 32–38 ms off (+40% or more, throughput −20%); Express alone +3 to 6%;
  MongoDB alone 0 to 3%; all together 47 ms against 34 (+38%, −19%). The board is within noise in every variant. Over the
  10% line, so the default sampler is now **0.1** (`OTEL_TRACES_SAMPLER_ARG`, was 1): HTTP alone at 0.1 measured 34 ms against
  33–37 off, and Express + MongoDB at 1.0 (HTTP off) 34 ms. Caveat: phase 6 had measured 0.1 at +25% and the machine's CPU
  drifts 60–110% between runs, so the sampled result is within noise, not proven free. Tracing stays off unless
  `OTEL_ENABLED=true`. A full-sampling run for debugging is one env var away; `OTEL_NODE_DISABLED_INSTRUMENTATIONS=http` drops
  the root spans and incoming trace context (Express and MongoDB spans remain).
- **A removed member's token works for up to 5 seconds on a replica other than the one that removed them** (audit R2-02, [ADR 0036](adr/0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md)): each process reloads the revocation set every 5 seconds. The process that handled the removal refuses the token at once. Role changes and password resets still wait for the token to expire.
- **After a password reset, a tab that is already open keeps working for up to 15 minutes.** The reset revokes every
  refresh token, but an access token already in a tab's memory stays valid until it expires (same as role changes, §5).
  The next refresh or reload signs the tab out (the e2e checks this).
- **Search sorts every text match in memory** (S1.9): the org-prefixed text index finds the matches, then they are
  sorted by date (4,258 for "sharma" at 100k leads, 15 ms). Fine now; at 10x data see "At 10x" in
  [bench/sde1-baseline.md](../bench/sde1-baseline.md) (relevance order or Atlas Search).
- **The Dashboard's lead counts and open-pipeline sum walk every index key of the org** (S1.9: covered, no documents read,
  93 ms p95 at 100k leads and 100k deals). They grow linearly; running totals per org would make them constant, as the
  per-stage deal counters already do.
- **Vitest sometimes fails with "failed to find the runner"** (every file in the run, "no tests") when started right
  after another run on Windows. Seen in `backend/` and `frontend/` after the Dependabot merges (2026-12-05); a rerun
  passes. Cause not found; stale `node_modules` after a lockfile bump was ruled out by `npm ci`. Seen again on
  2026-12-05 while a second Vitest run (backend coverage) was still going, and once as a streak of about ten
  consecutive failed starts in `frontend/` that ended on its own; running two Vitest processes at once makes it likelier. Seen again on
  2026-12-07 and 2026-12-08 during the design-system work: streaks of 3 to 6 starts after files changed, in
  `backend/` and `frontend/`, each time ending without a code change (another file, or a pause, or an unchanged retry);
  not tied to a test file (a file that failed passed on the next try), to the Vite cache (moving `node_modules/.vite`
  aside changed nothing), nor to a stray process. Seen on 2026-12-08 with the output redirected to a file
  (`vitest run … > out.txt`): about ten starts in a row failed, then the same files passed at once when the output went to
  a pipe. One observation, not a confirmed cause; not investigated. **Seen 2026-12-11 with a pattern:** every run started
  from the Bash tool (working directory `c:/MyCode/...`, lower-case drive) failed on every file, including files that had just
  passed, while the same command from PowerShell (`C:\MyCode\...`) passed on the first try with the same files. Worth
  testing whether the drive-letter case of the working directory is the cause. **Seen again 2026-12-20, and the pattern held:** a new test file failed to start six times in a row from the Bash tool, and ran on the first try from the PowerShell tool; Claude now runs Vitest from PowerShell. Still not a confirmed cause.
- **Chat: a retry after a mid-stream failure repeats the question in the thread** (the first attempt's user message was
  already saved; the history sent to the model only uses complete messages, so the repeat reads as a duplicate question).
  A failure before the stream starts (429, 503) saves nothing.
- **A hard load of a demo route with a parameter answers HTTP 404** (`/AI-CRM/leads/<id>`, `/AI-CRM/invite/<token>`).
  GitHub Pages has no rewrites, so only a file can answer 200; the demo build writes one per route without a
  parameter ([pages-routes.mjs](../frontend/scripts/pages-routes.mjs)), and these fall through to `404.html`, which
  is the app and loads normally. Only crawlers and link previews see the 404. The Docker build (nginx) is unaffected.

- **The login throttle can lock a victim out.** The per-(account, IP) counter is keyed by the attacker's IP too, so five
  failures from one address block only that address for that account. The per-account counter (20 across all IPs) is
  not: someone who sends 20 wrong passwords for an email, spread over addresses, blocks that account's logins from
  everywhere for up to 15 minutes. The numbers are a trade between that and letting guessing spread across many
  addresses ([loginThrottleService.js](../backend/src/services/loginThrottleService.js)).
- **The login throttle's IP is `req.ip`.** It is the client's address only when `TRUST_PROXY` matches the real number of
  proxies in front of the API (compose sets 1). Too low and everyone shares the proxy's address (the 50 per IP limit
  blocks all of them); too high and a client can choose its own by sending `X-Forwarded-For`.
- **Counters are fixed windows, and a blocked attempt still counts.** A window starts at its first attempt and ends 15
  minutes later, so a burst across a window edge can get up to twice the limit through. Attempts refused with a 429
  are counted too, but cannot extend a window. A crash between counting an attempt and the password check counts it as a
  failure.
- **`POST /auth/register-org`, invite acceptance and password reset are not throttled per account.** Registration answers a known address exactly as a new one (202, and the address's owner is mailed) only while email verification is on; with email off, or `EMAIL_REQUIRE_VERIFICATION=false`, there is no way to tell the owner, so it still answers `EMAIL_TAKEN` and reveals that the address is registered. Invite acceptance answers `EMAIL_TAKEN` to whoever holds a valid invite token. Only `/api`'s general limit (shared, approximate)
  applies to them.
- **Email (ADR 0035) is proven against Mailpit only.** A real SMTP provider is untested (an owner task), and a lost mail locks a new owner out until a resend (at most five a window per address, 20 per IP, [mailThrottleService.js](../backend/src/services/mailThrottleService.js)). Token guessing on `POST /auth/verify-email` is limited to 30 a window per IP. The client's nginx access log holds the `?token=` of a verification or reset link for its retention.
- **The `/api` rate limiter is approximate.** It is shared through MongoDB (every API process adds its count to one counter), but a process counts in memory and flushes in batches of limit/10 (or once a second), so with N processes a visitor can pass up to about N × limit/10 requests over the limit in a window. Limits under 20 are counted exactly, one write per request. If MongoDB is unreachable the limiter lets requests through (warning, `api_rate_limit_fail_open_total`). [ADR 0028](adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md).
- **A stack with no worker leaves briefs queued.** The API only queues; if no `worker` runs (an old compose file, a
  worker crash loop), jobs stay `queued` and the card keeps polling every 5 s. The owners' `GET /ai/queue/stats`
  shows it (the oldest queued job's age); alerting on it is S2.6.
- **The brief is polled, not pushed:** a fake brief usually shows on the first poll (1 s); a slow one costs a
  request per 5 s per open card. A push (SSE) would remove both.
- **At the AI limit, two concurrent requests can both be refused** (insert, then count): the safe direction; neither
  is let through over the limit.
- **Refresh-token reuse detection has a 10 s blind spot, by design.** A rotated token presented again within
  `REFRESH_REUSE_GRACE_MS` (10 s) of its rotation gets a sibling token instead of revoking the family, so two tabs
  refreshing together don't sign each other out. The cost: a stolen token replayed within those 10 s is not caught.
  After them, the replay revokes the family and logs `refresh_token_reuse`
  ([authService.js](../backend/src/services/authService.js)).
- **The reverse: a refresh delayed past 10 s reads as reuse.** If a request carrying the old token reaches the API
  more than 10 s after another request rotated it (a very slow network, a laptop waking mid-request), the family is
  revoked and that browser signs in again. Annoying, never unsafe.
- **Two-tab refreshes leave one spare live token.** Each tab gets its own sibling and the browser keeps the last
  cookie, so the other sibling stays valid, unused, until it expires (`REFRESH_TOKEN_TTL`) or the family is revoked.
- **A refresh token's lifetime slides.** Each refresh issues a new token with a full `REFRESH_TOKEN_TTL` from that moment,
  so a session that is used at least once per TTL never ends by age; only logout, a reset, reuse detection or the cap
  end it. There is no absolute limit on a family's age.
- **The family cap can overshoot by one.** Two logins at the same instant can both read 9 families and both add one, leaving
  11; the next login trims back to 10 (the read and the revoke are not one atomic step).
- **Output checks catch contact details, links and invented citations, not a subtly wrong summary.** A note that
  misleads (a false "budget approved") yields a confident, cited, wrong brief. The draft is for a person to review,
  never sent by the app; the evals measure the rest ([docs/ai.md](ai.md#threat-model)).
- **The company's website is rep-typed.** `Company.domain` is the one link a brief may contain, and anyone with CRM
  write access sets it: someone who can edit a company can make any domain allowed for its leads' briefs. Express
  sends it only if it is a real host name ([aiBriefService.js](../backend/src/services/aiBriefService.js)).
- **The link check still misses some hosts** ([validate.py](../AI/app/lead_brief/validate.py)): a two-label host on
  an English-word TLD with no path (`pay.so`, `desk.to`) or on a TLD not on the list is not a link to it, the price
  of not flagging "done.It". The model's own resistance covers these; the eval's `email_on_task` measures it. In the
  other direction, a missing space after a full stop in a non-Latin script (`Привет.Как`) reads as an IDN and costs
  a retry; briefs are written in English, so this should be rare.
- **Idempotency: a lost "done" save can run a write twice** (S2.2, #60). If saving the answer fails after the
  handler committed, the answer is still sent and the error logged (`idempotency record not saved`), but the key stays
  in progress. Within its 60 s lease a retry gets 409; after it, the retry runs the handler again: a second lead or
  deal (a second move-stage is a no-op: the deal is already in the stage; the brief's own single-flight and cache
  usually absorb a second POST).
  Lead convert has no such window: it saves inside its transaction. Tested both ways in
  [idempotency.test.js](../backend/tests/idempotency.test.js). Closing it for the others means a transaction around
  each of them.
- **Idempotency: a handler slower than its 60 s lease can run twice.** A retry after the lease takes the key over
  while the first request may still be working. None of the five endpoints comes near 60 s (the brief only queues).
- **Idempotency: not every write takes a key.** Contacts, companies, activities and notes creates don't (the client
  never retries them), and `PATCH /activities/:id/toggle-status` flips, so a repeated toggle undoes itself. A
  repeated `PATCH /:id` writes a second "Updated" audit entry ([conventions](conventions.md#idempotency)).
- **Idempotency in the demo stores only successes and never answers 409:** a demo error is the same on every retry,
  and MSW answers one request at a time.
- **The lint and test toolchains have dev-only advisories** (#30, re-counted 2026-12-21 with `npm audit`: backend 9 findings, 4 of them critical, frontend 3, one critical): `cross-spawn`, `semver` and `minimatch` under `eslint`, `eslint-plugin-jsdoc` and their plugins (the first note named minimatch only: GHSA-g3hv-75wg-m249). Nothing shipped is affected: `npm audit --omit=dev` finds 0 in both. npm's fixes are majors for some of them, so they wait for Dependabot's PRs; the risk until then is on a developer machine or in CI (a hostile glob or argument on Windows).
- **Chat index: a stale vector can outlive a failed job** (phase 4). An index job that fails four times leaves the record's
  old text searchable until its next write or `node scripts/reindex-search.js --apply`. A tombstone for each deleted record stays
  in the index forever ([ADR 0016](adr/0016-qdrant-search-index-with-mandatory-org-filter.md)).

### Lint disables (S1.7 audit)
- No `react-hooks` rule is disabled anywhere in the frontend (the one in `GlobalSearch` was #12).
- Three `react-refresh/only-export-components` disables remain, in `FormField.jsx` (`inputClasses`), `SessionContext.jsx`
  (`useSession`) and `NotificationsPanel.jsx`. They only cost Fast Refresh a full reload of those modules; no bug hides
  behind them. Left as they are.

## Phase 10 findings (2026-12-13)

- **`backend/src` still has 32 `any` in JSDoc types** (audit round 1, R1-15, which counted 24 with a narrower grep). They stand where TypeScript's generics meet Mongoose's models (`Model<any>` in the CRUD, import, search-index and metrics code), a dynamic tool-argument table in `agentToolsService.js`, and the OpenAPI walker over Zod's and Express's internals. Replacing them one by one is a refactor with no behaviour to prove it by, so the rule was reworded (CLAUDE.md §7.9) and a ratchet added: `npm run any:check` (the `repo` CI job) fails when any file holds more than [any-baseline.json](../scripts/ci/any-baseline.json) allows.
- **`leadsService.js` (85.0%) and `authRecoveryService.js` (89.5%) score under the mutation target of 90** (audit R1-16; `agentProposalView.js` reached 100%). They are in the weekly run with their own floors ([mutation-floors.json](../scripts/ci/mutation-floors.json)); the survivors are classified in [testing.md](testing.md#mutation-testing) and the run is saved in [round1-r16-scores.txt](evidence/mutation/round1-r16-scores.txt). Most of leads' survivors are module-level options Stryker cannot switch (each fails tests when applied by hand); the rest need a fault injected inside a transaction.
- **Drill actions open:** Prometheus alert timing was not observed in any drill (no Prometheus run locally; the rules are proven by `promtool test rules` in CI), and recovery with no restart was not drilled. The hung AI service and Qdrant down were drilled on 2026-12-20. See [drills](runbooks/drills/README.md).
- **Stryker reports module-level tables as survivors** (static mutants); the accepted ones are listed in [testing.md](testing.md#mutation-testing). Outbox event-type score stays at 66.7% for that reason.
- **Production trace sampling is undecided** (phase 11).
- **Chaos step-down test flaked once under full-suite load (2026-12-19).** `backend/tests/chaos/stepdown.test.js` ("every answer is a success or a clean error envelope, and lead, audit entry and outbox event stay in step") failed once in a full backend run; the same suite passed on the immediate rerun ([backend-after-phase1.txt](evidence/baseline/backend-after-phase1.txt)) and the file passed 3 of 3 alone. The failure text was not saved, so it is undiagnosed; the JSON reporter output is kept for any later failure.
- **Vitest sometimes fails with "failed to find the runner" on a single-file run on Windows (seen 2026-12-19, about half of single-file runs).** The same command passes on rerun and a full-suite run is unaffected; no test result is ever wrong, the run just does not start. Run suites one at a time and rerun on this message. Undiagnosed.

- **Account pre-registration with email on (audit round 1 "pre-hijack", round 2; not fixed, by decision).** With `EMAIL_ENABLED=true`, anyone can register a victim's address with a password of their own: the account exists, unverified, and the victim's own registration is then answered as a known address (they are mailed "you already have an account"). It is a nuisance, not a takeover: the account cannot log in until the address is verified (403 `EMAIL_NOT_VERIFIED`), only the mailbox owner can verify it, and "forgot password" from the victim's mailbox replaces the attacker's password and clears every session (`backend/src/services/authService.js::registerOrg`, `knownAddress`; [email-verification.test.js](../backend/tests/email-verification.test.js)). Not run end to end (the Mailpit overlay was not started). A fix would be to expire unverified accounts or let a second registration replace one; it was left because it changes the registration contract for a risk that costs the attacker an address they do not control.

## Open questions
- **One backend test failed once, unidentified (2026-11-06).** A local `npm run test:coverage` reported 1 failed of
  682 and took about 31 minutes instead of about 150 s, with nothing else of ours running. The output went through a
  filter that dropped the test's name. Tried since, all 682/682 with the JSON reporter keeping any failure's name:
  5 runs beside a frontend build loop and test run (166-177 s), and 3 beside three build loops plus repeated
  `npm ci` (186-216 s). None got near 31 minutes, so the stall itself wasn't reproduced; a disk stall after two
  `npm ci` worktrees were created and deleted is a guess, not a finding. The search found one load-dependent
  assertion (the reset token's expiry, 6 s of slack) and made it exact. If it happens again, keep the run's full
  output: `npx vitest run --reporter=default --reporter=json --outputFile.json=<file>`.

## Resolved
| Date | Issue | Fix |
|---|---|---|
| 2026-12-21 | **Tail sampling and the weekly backup job had never run in a real Docker/Actions environment** | the `docker` job's observability smoke checks tail sampling on every push ([ci.md](ci.md)), and the weekly workflow's `backup-roundtrip` job ran green on 2026-12-21 (run 50628307133) |
| 2026-12-21 | **The chat has no UI or demo handler yet** (and its route was not in `contracts/`) | the `/chat` page ([ChatPage.jsx](../frontend/src/features/chat/ChatPage.jsx)), the demo's stream ([chat.js](../frontend/src/demo/chat.js)) and [chat-stream.json](../contracts/chat-stream.json) all exist; closed since phase 5 and named stale by audit round 2 (R1-07, "docs: known-issues.md has no entry that is both open and resolved") |
| 2026-12-21 | **Chat quality was measured only on the fake provider** (near-miss refusal 0 of 5; the cross-encoder was not run) | the HF embedder and cross-encoder were run on the golden set ([2026-12-19-rag-hf-bge-small-minilm.json](../AI/evals/results/2026-12-19-rag-hf-bge-small-minilm.json): MRR 1.0, 3 of 4 near-miss questions refused at the pinned `RAG_MIN_SCORE` 0.72; [ai.md](ai.md)) |
| 2026-12-21 | **Mongoose warned that `new: true` is deprecated** (the job service) | `returnDocument: 'after'` everywhere, and [static-rules.test.js](../backend/tests/static-rules.test.js) forbids the old option (see the 2026-12-13 row for the commit) |
| 2026-12-21 | **[#19] The pipeline save was two calls (move-stage, then update), not atomic** | a stage change with edited details is one request: [PipelinePage.errors.test.jsx](../frontend/src/features/deals/PipelinePage.errors.test.jsx) "a stage change with edited details is ONE request (move-stage with the fields), never two" |
| 2026-12-21 | **Visual baselines for login and register needed a refresh** | the `visual` job passes against the committed baselines (CI run 50635918992, job `visual`: success) |
| 2026-12-21 | **The 2026-12-20 Mongo-down fix was written with its test in one step and never seen failing** | [error-contract.test.js](../backend/tests/error-contract.test.js) has a test through a real route with a real driver error and one on `connectDB`'s options; both were run against the code before the fix and failed there (the route answered 500) |
| 2026-12-20 | **Marking a notification read from the bell panel failed silently** (the panel closed on click) | the panel stays open, shows the error and offers Retry ("feat(ops): 503 when MongoDB is down, token claims guard, notification retry, fallback metric, alerts, four Docker drills"; [NotificationsList.test.jsx](../frontend/src/features/notifications/NotificationsList.test.jsx) "a failed mark-read stays open, says so, and Retry marks it") |
| 2026-12-20 | **No alert for dead webhook deliveries** | `WebhookDeadDeliveries` in [rules.yml](../observability/prometheus/rules.yml), with a runbook (same commit subject as the row above) |
| 2026-12-20 | **What happens when a token lacks `orgId`** (an open question; CLAUDE.md §4 said "not tested") | a token without a valid `orgId`, `sub` and role is a 401 (same commit subject as above; [access-token-claims.test.js](../backend/tests/access-token-claims.test.js)) |
| 2026-12-13 | **Mongoose's `new: true` option was deprecated** (a warning in the tests and the API log) | `returnDocument: 'after'` everywhere ("fix(api): found by Schemathesis: a malformed Content-Type is a 415 not a 500; a search with U+2028 is not a 500 ($regex string, not a JS RegExp); returnDocument replaces the deprecated new option; fuzz script"); no `new: true` is left in `backend/src` |
| 2026-12-09 | **Removing a pipeline stage that still held deals left them on an unknown `stageKey`** (the board showed only configured stages) | the removal is refused with 409 `STAGE_IN_USE` while deals sit in it, made atomic by `pipelineRev` ([ADR 0012](adr/0012-refuse-stage-removal-with-pipelinerev.md)); `backfill-orphan-deals.js` repairs old data |
| 2026-12-10 | **The whole-org Kanban board and the Dashboard's deals per stage missed the 200 ms budget at 100,000 deals** (458 ms and 214 ms p95: one index key read per deal on every request) | per-stage counters (`DealStageTotal`, one row per org, stage and currency) kept by `$inc` in the same transaction as every deal write; both read the few rows instead (118 ms and 93 ms p95); `reconcile-stage-totals.js` is the drift guard; a random-sequence test proves counters equal the grouping ("per-stage counters for the board and the dashboard") |
| 2026-12-08 | **`query-plans.test.js` failed once in CI** ("dashboard overview: both deal sums", `expected [ { collection: 'deals', …(4) } ] to have a length of 2 but got 1`, CI run 47879569883, attempt 1, the backend job of the responsive DataTable commit; attempt 2 passed) | the test read the queries an endpoint sent from the server's profiler (`system.profile`), and one of the two concurrent `deals` aggregates was not in it. It now takes the commands from the driver's own command events (`monitorCommands` in `tests/setup.js`, `captureCommands()` in the test), which are raised in-process for every command sent, so none can be missing; the plan assertions are unchanged ("fix(test): query plan tests capture commands from the driver, not the server profiler"). **The cause was not reproduced and is not proven:** 0 failures in 54 local runs of the file (30 in a row, then 3 rounds of 8 at once), and in a full `npm run test:coverage` (877 passed, 1 skipped). The idea that `system.profile`, a capped collection (1 MB), evicted the older entry under CI's load does not fit what was measured: one `/dashboard/overview` request writes 8 entries, 9,544 bytes, 0.9% of the cap, the test drops and recreates the collection before each request, and each test file has its own `mongod` (files run one at a time). What is left is that the profiler is a best-effort side channel: that is why the test stopped depending on it, not a finding about why it lost the entry. After the change: 30 of 30 runs pass, 13 of 13 tests, CI green |
| 2026-12-05 | **[#27] The Dashboard summed deals in mixed currencies at face value** | totals are per currency, never converted (no exchange rates): `dealsByStage[].totals`, `openPipelineTotals` and `wonLostByMonth[].totals`, one line (and, in Reports, one chart) per currency with the org's first; `currency` is required on a deal and the dashboard sums group on it directly, reading only the index (`{orgId, stageKey, currency, value}`, `{orgId, status, currency, value}`, `totalDocsExamined` 0). An existing database: `backfill-deal-currency.js --apply`, then `sync-indexes.js --apply` ("fix: per-currency insights") |
| 2026-12-05 | **Not every CRM write was logged, and none shared a transaction with its log entry** (update and remove of leads, contacts, companies and deals; activity create, update, delete and toggle; note create, update and delete): a failed log write left the change in place, or left no entry | every CRM mutation is logged through `logActivity` in the same transaction as its write, so a failed log write rolls the write back; the toggle and the activity and note writes are now logged too ("fix: audit entries in the same transaction as their write") |
| 2026-12-05 | **Two concurrent moves of a deal both succeeded** (find, then save): two audit entries, and a "won" notification could fire twice | move-stage is one conditional update on the stage it read, with its audit entry and notification in the same transaction; the loser gets 409 `CONFLICT`, a move to the stage the deal is in is a no-op, a reopen clears `closedAt` and `wonLostReason` ("fix(deals): move-stage is one conditional update") |
| 2026-12-05 | **[#18] The `won`/`lost` stage keys were hardcoded** (`CLOSING_KEYS`): an org that renamed its closing stages' keys never closed a deal | `closes: 'won' \| 'lost'` on a pipeline stage, validated on update (one won, at least one lost); `scripts/backfill-closing-stages.js` flags existing orgs, and the key fallback remains only as a logged safety net ("feat(deals): closing stages come from the org's pipeline") |
| 2026-11-07 | **The AI brief's limits and single-flight lived in the API process** (two Maps and an in-flight promise table): each replica had its own, and a slow brief held an HTTP request open for up to 90 s | the brief is a job in MongoDB, run by separate worker processes: a partial unique index is the single-flight, the limits are rows counted on `at`, and every claim, lease, retry and shutdown path is tested, including a real worker killed mid-job (#58) |
| 2026-11-06 | **Every demo deep link answered HTTP 404** (`/AI-CRM/login`, `/AI-CRM/deals`): Pages served `404.html`, which is the app, so it loaded, but crawlers and link previews saw a 404 | the demo build writes a copy of `index.html` per route without a parameter, which Pages serves with 200; a test keeps the list in step with `App.jsx`, and the demo e2e checks both statuses (#39) |
| 2026-11-06 | **A link stated plainly in a note was allowed in the email** (the check allowed any link the history held) | links only from the company's website (`Company.domain`, or an ASCII subdomain), never from history text; hosts compared lower case, without a trailing dot and as punycode, so Cyrillic look-alikes, IDNs and `user@host` don't match; prompt `lead-brief/2` (#36) |
| 2026-11-05 | **The AI layer was stubs** (RAG, chat, chains; LangChain, Gemini and OpenAI dependencies nobody used) | the lead brief end to end on free providers (fake, local Ollama): prompt v1, validation and one retry, cache, single-flight, limits, kill switch, evals, the card ([docs/ai.md](ai.md)); the stubs are gone (`c148568` to `b5235c7`) |
| 2026-11-05 | **The link check missed bare domains** (`secure-pay-update.net`, `bit.ly/x`), and a link passed if it was any substring of the history, so a defanged `hxxps://` link in a note licensed its re-fanged form | bare domains on a TLD list (English-word TLDs only with a hyphen, three labels or a path); a link passes only if the history holds the same link; eval case `injection-bare-domain` (`b498281`) |
| 2026-11-05 | **A brief that needed its retry could hit Express's time limit** (per attempt in the AI service, per request in Express) | Express sends `X-Deadline-Ms`; each attempt gets at most the time left, and the retry is skipped as `BAD_OUTPUT` unless the time left is 1.2x the first attempt (`a1d6422`, `eb055d7`) |
| 2026-11-05 | **`AI_TIMEOUT_MS` (60 s) was a placeholder** | 90 s from the first local eval: `llama3.2:3b` p95 52,277 ms, slowest 56,331 ms ([docs/ai.md](ai.md#results)) |
| 2026-11-05 | **Deleting a lead left its rows behind** (there was no lead cleanup) | `leadsService.remove` deletes the lead and its cached AI briefs in one transaction (`6a28d31`) |
| 2026-11-03 | **The production bundle was one 613 kB chunk** (Vite warned on every build) | pages are lazy chunks, libraries in their own chunks, framer-motion replaced by CSS, form libraries only with a form: initial JS 342 kB (110 kB gzip), and CI fails above [bundle-budget.json](../frontend/bundle-budget.json) (`2bec34b`, `0dcaefb`, `5c0d4ed`, `e717ad4`; [bench/frontend.md](../bench/frontend.md)) |
| 2026-11-03 | **Lead and deal lists sorted the whole org in memory and counted it on every page** (332 ms p95 at 100k leads) | ESR compound indexes, cursor pagination, lean reads: 28 ms (`00eeef7`, `eff3d03`, `b108810`; [bench/sde1-baseline.md](../bench/sde1-baseline.md)) |
| 2026-11-03 | **Text search was not scoped to the org's index entries** (the text indexes had no `orgId` prefix) | `{orgId, …text}` indexes (`4435355`); `node scripts/sync-indexes.js --apply` for an existing database (`1473c28`) |
| 2026-11-01 | **Deployment config disagreed with the docs** (CLAUDE.md gap 9.5): the root `vercel.json` declared the backend as a Vercel service, and its `"/api/(/.*)?"` rewrite never matched `/api/v1/...` | root `vercel.json` deleted (`bb1d8a5`), `frontend/vercel.json` too (`a479131`); there is no hosted backend, and the public demo is a static GitHub Pages build (S1.8-GH). [#26] (spoofed `X-Forwarded-For` on a direct Render origin) closed as not planned |
| 2026-11-01 | **The dev-only token logs would have run in production** | they run only when `NODE_ENV` isn't production (tested); invite links go back to the inviter while `EMAIL_ENABLED=false` (`23dcde0`) |
| 2026-11-01 | **Product name inconsistent:** "Nimbus CRM" in the readme, another name in the app shell, sign-in and the page title | Nimbus CRM everywhere (`2b8ebac`; the database name was already `nimbus-crm`) |
| 2026-11-01 | **No reset-password page** (CLAUDE.md gap 9.1): the backend issued `/reset-password?token=` links the app couldn't open, and there was no way to ask for one | `/forgot-password` and `/reset-password` (token removed from the URL with `replaceState`; missing, expired and success states) (`2f85355`); e2e with planted tokens, mutation-checked (`a41586c`) |
| 2026-11-01 | **The password rule was only `min(8)`:** eight spaces were a valid password; bcrypt silently ignored everything after 72 bytes; four emoji counted as 8 characters | one shared rule: 8+ code points, not only whitespace (never trimmed), ≤ 72 UTF-8 bytes, on all four endpoints; client mirror with the same case table (`37a8f60`, `2f85355`). Existing passwords still log in |
| 2026-11-01 | **[#13] Save errors were silent** on Contacts, Companies, Tasks, Calendar, Notes and Settings (unhandled `mutateAsync` rejections, fire-and-forget `mutate`) | `useMutationError` + `ErrorAlert` everywhere, input kept on failure, field-level 400s via `forFields` (`324b7d7`, `63bfab1`; hook `7a45269`) |
| 2026-11-01 | **[#12]** `GlobalSearch`'s Escape listener kept the `onClose` from the render that opened it (`exhaustive-deps` was disabled) | `useCallback` + real deps, rule back on (`31f5a69`) |
| 2026-11-01 | **[#11]** Changing the search or status filter kept the page number | `usePaginationState(filters)` derives page 1 when the filters change (`6717d12`) |
| 2026-11-01 | **[#10] Settings → Members crashed** when `/org/members` failed (`members.map` on `undefined`); NotesPanel, Settings → Pipeline, Calendar and the Dashboard showed empty data or zeros on a failed load | `ErrorAlert` with Retry on every failed load (`e80412c`, Calendar `324b7d7`) |
| 2026-11-01 | About 30 form fields (Calendar, Companies, Contacts, Tasks, Settings) had labels not linked to their inputs, and no field linked its error | `FormField` sets the id, `aria-invalid` and `aria-describedby` (`7a45269`) |
| 2026-11-01 | **[#21] Docker Compose had never been started**, and couldn't be from a fresh clone (required `.env` files with `localhost` values, a healthcheck that passed before PRIMARY, an AI stub that exits) | compose fixed (`68b2463`); the CI `docker` job builds and starts it, proves PRIMARY and a transactional lead conversion on every push (`72e51fb`). A client on the host may still need `?directConnection=true`, since the set advertises `mongo:27017` |
| 2026-10-31 | **[#15] References weren't checked against the org, and populate() wasn't org-scoped:** a member could point `companyId`, `contactIds`, a note's `entityId` or an activity's `linkedTo` (and an admin a team's `memberIds`) at another org's document, and the next read populated that org's names (and, for teams, emails) into the response | `assertReferencesInOrg` on every write and `scopedPopulate` on every read, in [references.js](../backend/src/policies/references.js) (`ec78fed`, `f9b29d7`); read-only [audit-references.js](../backend/scripts/audit-references.js) for stored data (`fd980be`) |
| 2026-10-31 | **[#14] Signup wasn't transactional:** a failed user write left an org with no owner; two parallel invite accepts both got past the invite check | `registerOrg` and `acceptInvite` each run in one transaction; the invite is consumed by a conditional `$pull` (`97eb052`) |
| 2026-10-31 | **[#17]** `dealsService` exported its CRUD factory, so `crud.create` could skip `dealsService.create` | `crud` is private (`b0408cb`) |
| 2026-10-31 | **[#5–#9] Error contract:** malformed/oversized JSON was 500, the 429 was HTML, an unknown `/api/v1` path was 401 for guests, a Mongoose `ValidationError` sent its raw message (model and path names), a `CastError` was 500 | 400 / 413 (`db74807`), enveloped `RATE_LIMITED` (`59559c0`), one router per prefix (`507082b`), `field: message` and `id: invalid id` (`41ce061`) |
| 2026-10-31 | **[#16] Dead config:** `JWT_REFRESH_SECRET` and `AI_SERVICE_URL` were required but unread; the refresh cookie ignored `REFRESH_TOKEN_TTL` | both removed, `AI_SERVICE_URL` returns in S2.2 (`715eaa5`); cookie `maxAge` follows the TTL, checked at boot (`921be14`) |
| 2026-10-31 | Typecheck (and lint) weren't in a pre-commit hook, and CI doesn't block merges | husky + lint-staged: ESLint, ruff, Prettier and typecheck block the commit (`501ccc1`, Windows spawn fix `1dffe3f`) |
| 2026-10-31 | `activityService` (now `activityLogService`) had 66.7% line coverage | [activity-log.unit.test.js](../backend/tests/activity-log.unit.test.js); now 100% (`ec0a26f`) |
| 2026-10-31 | **Lead conversion bypassed both stage rules:** `POST /leads/:id/convert` called `Deal.create` directly, so any `stageKey` (another org's included) was stored and converting into `won`/`lost` left the deal open. It also wasn't atomic: a failed lead write left an orphan deal, and two parallel converts made two deals | the deal now comes from `dealsService.create`, and everything runs in one MongoDB transaction with a conditional lead update (`18bc2a6`; replica-set infra `2fd6b12`) |
| 2026-10-30 | **Creating a deal directly in `won` or `lost` skipped the close:** `POST /deals` stored the stage but not `status`/`closedAt`, and didn't log or notify like move-stage | the close logic moved into one helper, `applyStageTransition`, called by both `moveStage` and `create` (`b0cdd6a`) |
| 2026-10-30 | **`stageKey` was only validated by move-stage:** `POST` accepted any string (including another org's key), and `PATCH` could change the stage while skipping move-stage's status, `closedAt`, log and notification | `dealsService.create` checks the key against the requesting org's stages and defaults to its first stage by order; `update` refuses `stageKey`; move-stage returns `VALIDATION_ERROR` (`8581e26`) |
| 2026-10-30 | **List filters were silently dropped** for leads, deals, contacts, companies, notes and notifications: the shared non-strict `paginationQuery` stripped every filter key before the service saw it, so the Leads status filter did nothing and NotesPanel listed every note in the org | strict per-resource `listQuery()` specs; unknown keys, bad values, `$` operators, repeated keys and bad sorts are 400 (`83b0e08`, UI contract `20d2f49`) |
| 2026-10-30 | **Failed saves on Leads and Pipeline showed nothing** (unhandled rejections from `mutateAsync`; convert and delete had no error UI) | `useMutationError` + `ErrorAlert`, status-aware messages, a resync and a no-double-move retry after a partial Pipeline save (`9c445a9`) |
| 2026-10-30 | **Pipeline stages were hardcoded on the frontend** (`PIPELINE_STAGE_DEFAULTS` in Pipeline and Dashboard, not the org's stages) | `usePipelineStages()` reads the org's stages in `order`; the defaults now live only in the backend (`93f1cf9`) |
| 2026-10-30 | An unhandled MSW request only logged (and Vitest hides passing tests' logs), so 7 tests ran without a handler and stayed green | unhandled requests now fail the test in [setup.js](../frontend/tests/setup.js) (`5d226fe`) |
| 2026-10-30 | An admin could still grant admin by inviting someone with `role: 'admin'` | `inviteMember` applies `assertCanAssign` (`4ac76ec`) |
| 2026-10-30 | Settings → Members offered role/remove controls on your own row and, to admins, on peer admins (with "Admin" as an option) | UI mirror `canManageMember` / `manageableRoles` in [constants.js](../frontend/src/lib/constants.js) (`714d587`) |
| 2026-10-30 | A refused (403) role change or removal failed silently in the UI | shared [ErrorAlert.jsx](../frontend/src/components/ErrorAlert.jsx) (`714d587`) |
| 2026-10-30 | The frontend had no component tests, no e2e test and no typecheck | Vitest + Testing Library + MSW, Playwright, `tsc` opt-in (S1.3) |
| 2026-10-30 | Deleting an unknown team or email template id returned 200 (was a pinned suspect) | 404 in the same atomic write, `fix/s1.1b-suspects` (`1f35fdc`) |
| 2026-10-30 | An admin could demote or remove a peer admin, grant admin, or change or remove their own account (was a pinned suspect) | owner-only admin management, no self actions; [membership.js](../backend/src/policies/membership.js) (`85dc27e`) |
| 2026-10-30 | `activitiesService.list` had 40.9% line coverage | [activities-list.test.js](../backend/tests/activities-list.test.js); now 100% |
| 2026-10-29 | Auth, org admin and dashboards had no permanent tests (Known Gap #8) | [auth.test.js](../backend/tests/auth.test.js), [org-admin.test.js](../backend/tests/org-admin.test.js), [insights.test.js](../backend/tests/insights.test.js) |
| 2026-10-29 | Convert and move-stage crashed with a 500 when the org document was missing | 404, found by `tsc` strict null checks (`441a448`) |
| 2026-10-29 | Members could change anyone's records ("own records only" not enforced, Known Gap #1) | [ownership.js](../backend/src/policies/ownership.js) (`dacde27`) |
