# WORKLOG

Append-only log of work sessions on Nimbus CRM. Newest entry at the bottom.
Each entry: **date · goal · changed · verified · next**. Rules for working in this repo are in [CLAUDE.md](CLAUDE.md).
The last few sessions stay here; older ones move to [docs/history.md](docs/history.md) (N0 to the audit round 4 pass).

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

---

## 2026-12-26 · Plan 80, stage 6: room in the entry chunk, flakes explained, files split

**Goal:** 500 bytes of room in the entry chunk, the two open flakes either explained or written down as not found, then the code-size cuts.

**Changed:** the search palette loads when first opened and the module-preload polyfill is off (entry 9723 to 7678 bytes gzip, budget untouched); a failing browser test keeps trace, screenshot, video and the server log; **a new deal opened before the stages loaded could not be saved and said nothing** (the journeys flake: fixed, with a unit test and a browser test that fail without the fix); the board's arrow keys keep the chosen column, so presses that arrive together are not lost; the worker journey checks the cause instead of sleeping; six frontend files split, `size:check` covers `frontend/src`, ESLint caps a function at 250 lines; `any` 32 to 30; WORKLOG and readme shorter.

**Verified:** journeys 200 of 200 and board 300 of 300 in 50 repeats with no retries; backend 4 shards, frontend 1167 tests with coverage gate, e2e 66, root checks. Evidence in docs/evidence/plan80/ (s6-*, x50*).

**Limits:** the board flake from CI is **not found**, not fixed (the lost-press weakness is real, but not shown to be the cause). Three demo files stay over 300 lines (one closure each) and the longest page components were not shortened. The unrelated CI-only 10-minute Playwright limit is unchanged, so a long repeat runs in chunks.

**Next:** stage 7.


---

## 2026-12-26 · Two email gaps with EMAIL_ENABLED=true (ADR 0044)

**Goal:** a link must not activate a password chosen by a stranger; a sign-in must not reveal whether an address has an account.

**Changed:** the verification link now also takes the registration password (5 wrong tries spend it); registering over an unconfirmed address replaces the pending registration, a confirmed one is never touched; a reset confirms the address; unknown, wrong and unconfirmed sign-ins are one 401; resend and forgot answer alike for every address (a timing bug in forgot fixed); `backfill-email-verified.js` for accounts from before email.

**Verified:** see progress.md (new tests failed before, 4 backend shards, frontend, e2e, root checks).

**Limits:** unconfirmed pending registrations are never expired; with email off `EMAIL_TAKEN` still shows a known address. **Next:** stage 7.

---

## 2026-12-26 · Stage 7: mutation floors for the files plan 80 changed

**Goal:** every file changed by prompts 01 to 04 and the email fixes gets a Stryker floor at its measured score; each survivor in tenancy, ownership, sessions, money and member removal is killed by a test or explained.

**Changed:** 13 new backend test files (money, stage-totals-read, deals-details, leavers-unit, revocation-unit, login-throttle-unit, credential-unit, auth-session-unit, auth-service-unit, auth-email-unit, agent-confirm-unit, org-admin-unit, crud-details); `mutation-targets.json`, `npm run mutation:file`, `stryker.files.config.mjs`, a weekly matrix job; 20 new floors, one raised; `utils/money.js` lost a redundant type check.

**Verified:** see progress.md (4 backend shards, lint, typecheck, format, docs, any, size, the floors tests, one per-file run through the new script).

**Limits:** the weekly matrix has not run in CI; scores are local and CI scores have differed by up to 3 points before. Webhook files and agent tools are not covered. **Next:** read the first weekly run.
