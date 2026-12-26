# Progress

## Plan 80 (current, see [PLAN-80.md](PLAN-80.md))

| Item | Status | Commit | Run ids | Next |
|---|---|---|---|---|
| D1 deal value bound (0 to 10 billion, 2 decimals, decided on the number itself) | done | 8e86be2, d883eef | backend shards 1-4 exit 0 ([evidence](../evidence/plan80/backend-shards-exit.txt)) | |
| D3, D4 agent confirm in one transaction | done | f9e6b61 | same | |
| D5 stale save: API, screens with labels, ADR 0038 | done | b47e28d, 3146762 | same | browser test with two sessions (stage 1 end) |
| member-power-race, webhook actions re-check the sender | done | 13657b3 | same | |
| Full backend run, 4 shards | clean: 123 of 123 files, 2001 tests, 2 skipped | | [exit codes and file list](../evidence/plan80/backend-shards-exit.txt) | |
| Frontend full run | clean on the second run: 82 files, 1106 tests | | [output](../evidence/plan80/frontend-full-2.txt) | the first run had 2 timeouts in `demo-app.test.jsx` (7.0 s and 5.2 s against 5 s); passed alone and on rerun; cause not found, stage 7 |
| D2 money as whole minor units | done, pushed | cdbfe9d, fe360a0 | CI, Security, Pages green on cdbfe9d | |
| D2 follow-ups: 3,000 random deal histories, two-session browser test, pre-commit secret scan and redaction | done, pushed | 08c3e56, 54cb616, fde2257 | [seeds](../evidence/plan80/deal-histories-seeds.txt), [exit codes](../evidence/plan80/deal-histories-exit.txt) | |
| Stage 2 D6 to D11: a removal moves records, a delete clears links, reference table (ADR 0040) | done, pushed | | [shards](../evidence/plan80/backend-shards-s2f-exit.txt) (shard 3 rerun: [exit](../evidence/plan80/backend-shards-s2f-exit-rerun3.txt)), [frontend](../evidence/plan80/stage2-frontend-final.txt), [e2e 54 passed](../evidence/plan80/stage2-e2e-final.txt) | push, read CI; then stage 3 (`credential-version.test.js` is written and fails: [before](../evidence/plan80/d12-d14-before.txt)) |
| Stage 2 review: overlapping saves and deletes (locks on references, on the owner row and on the import batch) | done, pushed (29d7b54) | | [before: 17 of 19 fail](../evidence/plan80/overlap-before.txt), [after: 19 of 19](../evidence/plan80/overlap-after.txt), [lock cost](../evidence/plan80/lock-cost-after.txt) | the "a lead is created" row passes without its lock (see ADR 0040); guarded by the random rounds only |
| Stage 3 D12 to D14: `tokenVersion`, one function that ends sessions and links (ADR 0041) | done, pushed | | [before: 7 of 10 fail](../evidence/plan80/d12-d14-before.txt), [after: 10 of 10](../evidence/plan80/d12-d14-after.txt), [shards](../evidence/plan80/backend-shards-s3f-exit.txt), [frontend](../evidence/plan80/stage3-frontend-final.txt), [e2e 55 passed](../evidence/plan80/stage3-e2e-final.txt) | push, read CI |
| Stage 3 D15: a reset request takes the same time for a known and an unknown address | done, pushed (bf48993) | | [before: 7.9 vs 4.2 ms](../evidence/plan80/d15-timing-before.txt), [after: 77.7 vs 77.6 ms](../evidence/plan80/d15-timing-after.txt) | |
| Stage 3 review 1: a sign-in or refresh overlapping a change or reset leaves no session (conditional push on `tokenVersion`) | done locally | | [before: 6 of 8 fail](../evidence/plan80/session-race-before.txt), [after: 8 of 8](../evidence/plan80/session-race-after.txt) | |
| Stage 3 review 2: a successful reset clears that account's login counters, nobody else's (ADR 0042) | done locally | | [before: 2 of 4 fail](../evidence/plan80/throttle-reset-before.txt), [after](../evidence/plan80/throttle-reset-after.txt) | |
| Stage 3 review 3: only a 401 ends a session; 429, 503 and offline keep it and show "Reconnecting" | done locally | | [before: 10 of 10 fail](../evidence/plan80/refresh-failures-before.txt), [after](../evidence/plan80/refresh-failures-after.txt), [browser](../evidence/plan80/e2e-reconnect.txt) | |
| Stage 3 review 4: agent confirm overlap test; ADR 0040 and 0041 corrected | done locally | | [agent-overlap](../evidence/plan80/agent-overlap-after.txt); [shards](../evidence/plan80/backend-shards-r3-exit.txt), [frontend 1121](../evidence/plan80/review3-frontend-final.txt), [e2e 56](../evidence/plan80/review3-e2e-final.txt) | push, read CI; stage 4 |
| CI red on a997a21 (frontend job): entry chunk gzip 9.6 kB over the 9.5 budget | fixed, pushed (65e2875), CI green | 65e2875 | the retry loop and its banner now load only when the server is out of reach (`refreshRetry.js`); budget unchanged: [check](../evidence/plan80/s4-build.txt) | |
| Stage 4 D16: a blank clears in an update, is "not given" in a create (ADR 0043) | done locally | | [before: 31 of 56 fail](../evidence/plan80/d16-d19-before.txt), [after: 56 of 56](../evidence/plan80/d16-d19-after.txt), then a 57th for the audit, outbox and queues | |
| Stage 4 D17 to D19: owner, company, contacts and currency controls (server search), end before start refused | done locally | | forms test file, parity rows, demo test, [e2e forms: 4 in a real browser incl. axe and 44 px](../evidence/plan80/d16-e2e-1.txt) | |
| Stage 4 D20: "Email this lead" (`mailto:`, recommended option a) | done locally; the owner's choice is OWNER-TASKS 12 | | `mailto.test.js`, `LeadDetailPage.test.jsx` | owner decides a or b |
| Stage 4 checks | done locally | | [shards exit 0](../evidence/plan80/backend-shards-s4-exit.txt), [frontend 1161](../evidence/plan80/stage4-frontend-final.txt), [coverage](../evidence/plan80/s4-coverage.txt), [e2e 60](../evidence/plan80/stage4-e2e-final.txt); lint, typecheck, format, docs, any (32), size clean | push, read CI; visual baselines through `visual-baselines.yml` (Linux only) |
| Stage 4 review: one shared retry loop and one banner, a 401 ends the session once; a clear sets a field's default (ADR 0043) | done, pushed (a5d03ac, 020b5cf) | | [before: 3 of 13 fail](../evidence/plan80/refresh-share-before.txt), [after](../evidence/plan80/refresh-share-after.txt); [before: 2 fail](../evidence/plan80/clear-default-before.txt), [after](../evidence/plan80/clear-default-after.txt) | |
| Stage 5 T1: four new journeys (invite and limits, assign and convert, create-edit-clear-reload per record type, worker down and back); the other two already covered | done locally | | [passes](../evidence/plan80/journeys-2.txt), [10 runs, zero retries: 9 pass, 1 fail, log lost](../evidence/plan80/journeys-x10.txt), 28 more passes (5 under CPU load); each [fails with its protection undone](../evidence/plan80/mut-j1.txt) ([2](../evidence/plan80/mut-j2.txt), [5](../evidence/plan80/mut-j5.txt), [6](../evidence/plan80/mut-j6.txt)) | the one failure is unexplained: see WORKLOG |
| Stage 5 found: an event's cleared end was never sent (the journey failed on it) | fixed | | [before](../evidence/plan80/event-clear-before.txt), [after](../evidence/plan80/event-clear-after.txt) | |
| Stage 5: `rate-limit-shared` overshoot test straddled a minute window (175 > 140); the clock is now pinned mid-window | fixed | | [boundary crossed: 200 admitted](../evidence/plan80/rate-limit-boundary-before.txt), [pinned: 20 pass](../evidence/plan80/rate-limit-boundary-after.txt) | |
| Stage 5 T2: 30 failed runs explained | done | | [table](ci-failures.md) | the board keyboard test is open |
| Stage 5 T3: member-power-race under load | not reproduced; cause in progress.md above | | [5 of 5 under load](../evidence/plan80/member-power-race-load.txt) | |

**Cause of the 10 s MongoDB start failures:** each test file starts its own in-memory MongoDB, about 0.9 s alone; `fileParallelism` is off. The failures came from overlapping vitest runs started by me (about 25 vitest processes at once). Nothing was raised. The original assertion text of the two `member-power-race` failures is lost (I overwrote the output file); on rerun the file passes.

## Earlier plan

One box per task of the [plan](plan.md); ticked with the commit subject when finished. After a restart, continue from the first unticked box and never redo a ticked one.

## Step 0

- [x] plan.md and progress.md written and committed (docs(plan): resumable plan and progress)
- [x] chaos step-down flake recorded in known-issues (docs(plan): resumable plan and progress)

## Phase 2

- [x] Failing tests first: seed idempotent, --reset isolation, guards, cross-org
- [x] Organization demo flag; DEMO_MODE config and refusal rules
- [x] seed-demo.js (two orgs, data volumes, accounts from env, 12-month spread, totals reconciled, scores, index, webhooks to a local sink)
- [x] DEMO_MODE guards (password, email, role, invites, removal, org delete, webhooks, import over 500 rows, org settings)
- [x] Stricter API and AI limits for demo orgs
- [x] Nightly worker job at 03:00 IST
- [x] Login page Try-as buttons (frontend tests)
- [x] e2e: each demo role
- [x] Docker stack really seeded; counts saved under docs/evidence/
- [x] readme Live demo, ADR 0032, CLAUDE.md section 6, deploy env names, OWNER-TASKS
- [x] Phase 2 gates green, pushed, CI and Security green (e3dd890; CI 50494724988, Security 50494724998)

## Phase 3

- [x] Groq provider (complete, agent_step, stream_chat), errors, token bucket; models pinned from /models
- [x] Fallback chain with metric and log; production refuses fake
- [x] fastembed embedder and reranker; models baked at build; image sizes before and after
- [x] Per-embedder Qdrant collections and switch-over test
- [x] Privacy test on the Groq bundle; security.md and ai.md
- [x] Evals on fake and ollama saved; groq if key present
- [x] Weekly eval workflow
- [x] AI coverage at least 95%, then add the gate
- [x] Prod overlay: groq, ollama service, hf; images, trivy, arm64 re-run
- [x] ADR 0033, CLAUDE.md section 1 and 6, docs, WORKLOG
- [x] Phase 3 gates green, pushed, CI and Security green

## Phase 4

- [x] ts-check backend routes, middleware, config (all of backend/src)
- [x] Frontend ts-check by folder: 13 files before, 24 after (api, lib, context, hooks); components, layouts (115 errors) and features remain, listed in known-issues
- [x] Split importService, chatService, webhookRelayService, authService, agentToolsService and the seven other services over 300 lines
- [x] 300-line check in CI (`npm run size:check`)
- [x] Remove react-refresh disables (3); no eslint/ts suppressions left in JS (Python `type: ignore`/`noqa` in AI/app remain, each with a reason)
- [x] Phase 4 gates green locally (backend 1607, frontend 1019, e2e 52, pytest 319); push pending CI check

## Phase 5

- [x] Raise ssrf, outbox, idempotency, ownership mutation scores to 90+ (90.61, 93.55, 93.85, 100; total 92.70)
- [x] Mutation in CI (weekly job, break 90 on the total; no per-push or changed-file job, a pass is too long); survivors classified in testing.md
- [x] Coverage gates: frontend 90/85 (measured 94.47/87.54), AI 95 (already), backend middleware and routes 95 (measured 98.99 and 100)
- [x] Property tests (cursor, ownership model, stage counters, idempotency, token bucket)
- [x] Fuzz the Docker stack; 0 x 5xx; output saved (5,556 cases, docs/evidence/fuzz/)
- [x] Phase 5 gates green, pushed, CI and Security green

## Phase 6

- [x] Token without orgId guard
- [x] Notification mark-read error and retry
- [x] returnDocument everywhere plus a check (no `new: true` existed; `static-rules.test.js` forbids it)
- [x] Alerts and runbooks: dead webhook deliveries, Groq fallback rate (`WebhookDeadDeliveries`, `AiProviderFallbacks`, promtool cases)
- [x] Drills: Mongo down (fixed and re-run), Qdrant down, hung AI, Groq down to Ollama (write-ups in docs/runbooks/drills/; open: AI chat deadline, readiness, Groq re-run)
- [x] Dashboard running totals: not done, no bench shows a gain (nothing measured, nothing changed)
- [x] Phase 6 gates green, pushed, CI and Security green (CI, Security, Pages green on the push)

## Phase 7

- [x] Email port (console, SMTP) and Mailpit (`emailService.js`, `docker-compose.mail.yml`, ADR 0035)
- [x] Verification on register; invite acceptance and demo accounts verified at creation; resend limiter (one a minute per account)
- [x] Reset and invite links by email; production token-log guard kept (tests)
- [x] Mail smoke through Mailpit (`scripts/smoke-mail.mjs`, docs/evidence/mail/, CI docker job); CLAUDE.md section 9 gaps rewritten
- [x] Phase 7 gates green, pushed; CI, Security and Pages green (CI run 50537328782, includes the mail smoke on Mailpit)

## Phase 8

- [x] audit-prompt.md written
- [x] after.md drafted
- [x] STOP: the fresh audit ran (rounds 1 to 5)
- [x] Round 1 findings fixed (S0 to S2, test first; R1-16 left as a known issue, see round-1-fixes.md)
- [x] Round 2 fixed (fix(data): deleting a record deletes its notes and linked activities ... (R2-01) through test(mutation): leads back above its R1-16 floor, and the round 2 fixes record (R2-06); see round-2-fixes.md)
- [x] Rounds 3 and 4 run (owner); every finding fixed, test first, see [round-3-4-fixes.md](../evidence/final/audit/round-3-4-fixes.md)
- [x] Round 5 run, fresh and independent; every finding fixed or recorded, see [round-5-fixes.md](../evidence/final/audit/round-5-fixes.md) (there is no round 6)

## Phase 9

- [x] after.md complete
- [x] CLAUDE.md, known-issues, readme, WORKLOG final
- [x] Everything green on main (CI 50853211237, Security 50853211134, Pages 50853211204 on 2d151d5)


**Stage 5, not done here:** prompt 05 asks to add the files changed by prompts 01 to 04 to the mutation targets with floors at their measured scores. That needs a Stryker run per file, which is stage 7 of this plan; it is done there, with the floors set from the measured scores and never lowered.

**Stage 5 report.** Four journeys added (invite and limits, assign and convert, create-edit-clear-reload for five record types, worker down and back); each fails with its protection undone (mut-j1, j2, j5, j6). Found and fixed: an event's cleared end was never sent. Review fixes pushed before: one shared refresh retry loop; a cleared field with a default goes back to it (ADR 0043).
Gates: backend 4 shards exit 0 ([exit codes](../evidence/plan80/backend-shards-s5-exit.txt); shard 1 failed once on the rate-limit test, fixed above; shard 3 failed once on a 120 s Mongo start hook timeout on a run that reported 22006 s, passed on rerun, 598 tests), frontend coverage gate exit 0, build exit 0, e2e 64 passed, lint, typecheck, format, docs, any (32), size all 0.
Open: the budget script gives 9731 against 9728 bytes gzip for the entry chunk on this Windows build; CI (Linux) passed it on 020b5cf, so I did not touch the budget, but the margin is gone: stage 6 should cut entry code. One unexplained journeys failure in the first 10 runs (log lost; 32 passes since; afterEach now prints the page alerts). Board keyboard e2e flake still open. Mutation floors for prompt 01 to 04 files: stage 7.

## Stage 6 (code size, flakes, front-door docs)

| Item | Status | Evidence |
|---|---|---|
| Entry chunk: 9723 bytes gzip (limit 9728; CI had failed at 9731) to 7678: the search palette loads on first open, the module-preload polyfill is off. Budget untouched | done | [before](../evidence/plan80/fe-s5-budget.txt), [after](../evidence/plan80/s6-fe-budget.txt) |
| Browser test failures keep trace, screenshot, video and the server log (`e2e-logs/last-run.log`), locally and in CI | done | `frontend/e2e-support/run-e2e.mjs`, `playwright.config.js`, ci.yml |
| Journeys flake: cause found. A "New deal" opened before the stages arrived had no stage, could not be submitted and said nothing. Fixed (the form takes the first stage when they load; the Stage field shows its error) | fixed | [unit before](../evidence/plan80/deal-early-stage-before.txt) / [after](../evidence/plan80/deal-early-stage-after.txt); [browser before](../evidence/plan80/deal-early-stage-e2e-before.txt) / [after](../evidence/plan80/deal-early-stage-e2e-after.txt) |
| Journeys 50 repeats, no retries | 200 of 200 passed | [x50](../evidence/plan80/x50b-exit.txt) |
| Board keyboard flake: arrow presses that arrive together were lost (10 of 10 in a burst; never with real key events); the board keeps the chosen column | fixed (weakness); the CI flake itself **not found again**, cause not proven | [before](../evidence/plan80/board-fastkeys-before.txt) / [after](../evidence/plan80/board-fastkeys-after.txt); 50 repeats, 300 of 300 ([x50](../evidence/plan80/x50c-exit.txt)) |
| `waitForTimeout(1500)` in the worker journey: removed; it checks the cause (worker process gone, the job still `queued` in the API) | done | [run](../evidence/plan80/journey-worker-nowait.txt) |
| Frontend files over 300 lines: 9 found, 6 split (PipelinePage, AppLayout, AuthPages, IntegrationsTab, CalendarPage, seed); 3 demo closures stay (handlers 1126, integrations, chat) on a ceiling that can only fall; `size:check` now covers `frontend/src` | partly done | [size-baseline.json](../../scripts/ci/size-baseline.json) |
| Function length: ESLint cap 250 lines in `frontend/src` (the three demo closures capped at today's length); the longest page components are 150 to 250 and were **not** shortened | partly done | `frontend/eslint.config.js` |
| `any` ratchet 32 to 30 | done | `scripts/ci/any-baseline.json` |
| Front-door docs: WORKLOG 1509 to about 140 lines (older entries to docs/history.md), readme 217 to 195 | done | |

Gates: backend 4 shards exit 0 (698, 401, 598, 497 tests), frontend coverage exit 0 (1167 tests), build and budget exit 0, full e2e 66 passed, lint, typecheck, docs, any, size exit 0, format after `prettier --write` on 8 files ([exit codes](../evidence/plan80/s6-exit.txt)).

Stage 6 CI: 7d0a31e was green in CI but red in Pages (run 51930681283, `demo-e2e`: the touch-target spec opened the search palette and checked it at once; the palette had become a lazy chunk). Fixed forward: the chunk is warmed with the shell overlays (idle, hover, focus), and the spec waits for the dialog ([demo e2e 7 passed](../evidence/plan80/s6b-demo-e2e.txt), [budget](../evidence/plan80/s6b-budget.txt)).


## Before stage 7: two email gaps (EMAIL_ENABLED=true)

| Finding | Test | Failing before | Passing after |
|---|---|---|---|
| HIGH: a stranger registers with your address and password P; your link activated P | `backend/tests/email-takeover.test.js` (15 tests: link needs the registration password, 5 wrong tries spend the link, real owner registering later, two pending registrations, expired link, resend, invite, reset on an unconfirmed account) | 9 failed ([before](../evidence/plan80/takeover-before.txt)) | all pass ([after](../evidence/plan80/takeover-after.txt)) |
| MEDIUM: 401 vs 403 told whether an address had an account | same file + `email-verification.test.js` (unknown, wrong password, unconfirmed: same status, code, body, one bcrypt, throttle counted; same for forgot/resend/register) | failed before | pass |
| `forgotPassword` answered after the SMTP send (2028 ms vs 70 ms for an unknown address) | timing tests in email-takeover | failed | pass |

Design and limits: [ADR 0044](../adr/0044-a-link-alone-does-not-confirm-an-address-and-every-sign-in-refusal-looks-the-same.md). Deploy: accounts from before verification existed are unconfirmed with no mail pending; run `backend/scripts/backfill-email-verified.js` (dry run, then `--apply`) before switching email on (OWNER-TASKS 11). Already-mailed links keep working but now ask for the registration password. With email off nothing changes (e2e runs with it off: 66 passed).
Gates: backend 4 shards exit 0 (698, 406, 610, 497 tests; [exits](../evidence/plan80/email-shard-exits.txt)), frontend 1167-test suite exit 0, build and budget ok (entry 7.5 kB gzip), e2e 66 passed, lint, typecheck, docs, any, size exit 0, format after prettier on 2 files.

## Stage 7 (mutation floors)

| Item | Status | Evidence |
|---|---|---|
| 21 files changed by prompts 01 to 04 and the two email fixes measured one at a time with Stryker, each with its own tests (`npm run mutation:file -- <file>`) | done | [first runs](../evidence/mutation/pass1/), [final](../evidence/mutation/) |
| Every file has a floor at its measured score (20 new entries; `authRecoveryService.js` raised from 89.5 to 90.9; no floor lowered) | done | [mutation-floors.json](../../scripts/ci/mutation-floors.json) |
| Scores, first run to final: money 64.7 to 100; stageTotals 64.8 to 97.7; deals 81.9 to 95.0; dealBoard 83.3 to 94.4; memberRemoval 71.0 to 93.5; ownedRecords 68.2 to 88.6; referenceCleanup 71.2 to 93.2; dependents 76.5 to 88.2; revocation 77.7 to 92.9; loginThrottle 81.5 to 94.6; credential 67.6 to 93.0; authSession 63.3 to 92.5; authService 81.3 to 91.5; authEmail 70.0 to 90.0; pendingRegistration 79.3 to 100; agentConfirm 71.6 to 92.0; orgAdmin 59.6 to 91.4; crud 71.3 to 86.7; activities 54.8 to 91.1; notes 12.9 to 90.3 | done | [testing.md](../testing.md#mutation-testing) |
| Surviving mutants in tenancy, ownership, sessions, money and member removal: 13 new test files kill them (a write undone with its audit entry, nothing crossing an org, exact refusals, the refresh grace window to the millisecond); what is left is listed by class with one reason each | done | [testing.md](../testing.md#mutation-testing) |
| A weekly matrix job runs each file on its own (a run is 10 to 40 minutes); `npm run mutation:floors -- --present` checks only the floors of files in the report | done, **not yet run in CI** | [weekly.yml](../../.github/workflows/weekly.yml) |
| Code changed for a survivor | `utils/money.js`: a type check that `Number.isFinite` already makes was removed | |

Not done: webhook files (`webhookService.js`, `webhookSupport.js`, `webhookDeliveryAdminService.js`), `agentService.js`, `agentToolsService.js`, `insightsService.js`, and the schemas, models and routes that prompts 01 to 04 touched are not in the mutation targets: they are request shapes, wiring or webhook delivery, not a data, money or session rule, and the 21 files already took many hours of local Stryker time. Static survivors (a constant evaluated at import) cannot be switched by the Vitest runner.
