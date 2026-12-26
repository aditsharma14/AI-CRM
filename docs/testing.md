# Testing

What each kind of test proves, what it does not, where it runs, and what it has found. The decision and its alternatives are in
[ADR 0030](adr/0030-testing-strategy-property-mutation-fuzz-and-chaos.md). Rules for writing tests are in
[CLAUDE.md](../CLAUDE.md#7-coding-rules) (rule 3) and [conventions.md](conventions.md).

## The layers

| Kind | Proves | Does not prove | Runs |
|---|---|---|---|
| **Example tests** (Vitest + supertest + in-memory MongoDB; pytest; Vitest + Testing Library + MSW) | the behaviours somebody thought of, through the real app | the ones nobody thought of | CI, every push |
| **Property tests** (fast-check in `backend/tests/properties/`; Hypothesis in `AI/tests/test_properties.py`) | an invariant holds for generated inputs: cursor round trip and a tampered or foreign cursor refused, list-query strictness, the ownership policy against a model of the rule over every role, resource and action, idempotency under 2 to 8 parallel requests with one key (the handler runs once; every answer is that one or a retryable 409), CSV escape and parse round trip, limiter overshoot bound, stage totals equal the sum of deals after random writes, the agent's plan schema is closed and self-contained, scoring features are finite and bounded | that the invariant is the right one | CI, every push |
| **Contract and spec checks** ([docs/openapi.json](openapi.json) generated from the routes and their Zod schemas; [contracts/](../contracts/)) | the published spec is exactly what the routes accept; the demo's shapes match the API's | behaviour | CI, every push (`backend/tests/openapi.test.js`) |
| **API fuzzing** (Schemathesis against the generated spec) | no input the spec allows makes the server answer 5xx or an undeclared shape | business rules | **local**: `node scripts/fuzz/schemathesis.mjs` ([below](#api-fuzzing)) |
| **Mutation testing** (Stryker) | the tests fail when the code is changed: they would notice a regression | that the code is right | **weekly gate** (the `mutation` job of `weekly.yml` fails below a total of 90 or under a per-file floor), and local: `npm run mutation` in `backend/`; not a per-push gate ([below](#mutation-testing)) |
| **Chaos in CI** (`backend/tests/chaos/`) | a primary step-down during writes leaves no half-write (lead, audit entry, outbox event in step; an Idempotency-Key retry leaves one lead); a worker process killed mid-lease is replaced by another that finishes the job exactly once | anything about a real network or disk | CI, every push |
| **Chaos, local-only** (`scripts/chaos/drill.mjs`) | what a person sees when the worker dies, the AI service is gone, a webhook receiver hangs; each run is written up in [docs/runbooks/drills/](runbooks/drills/README.md) | | **local** (real processes over a local MongoDB; needs the AI service's Python environment) |
| **Backup round trip** (`backend/tests/backup.test.js`) | a dump restores into a scratch database with the same counts, records and indexes; a non-empty target is refused | restore of a production-size database | the refusal in CI every push; the real round trip in [weekly.yml](../.github/workflows/weekly.yml) and locally |
| **Accessibility** (`frontend/e2e/accessibility.spec.js`, axe) | no serious or critical WCAG 2.0/2.1 A and AA violation on any main page; a path done with the keyboard alone works | everything axe cannot see (reading order, meaning, real screen readers) | CI, in the `e2e` job |
| **Supply chain** (`scripts/ci/check-actions-pinned.mjs`, `check-licenses.mjs`, SBOM job) | every action is pinned to a commit; no GPL, AGPL or SSPL ships; a CycloneDX SBOM is produced | that a dependency is safe (that is `audit` and Trivy) | CI, the Security workflow |
| **Tail sampling** (`scripts/ci/observability-smoke.sh`) | the collector keeps every error, every trace over 500 ms and about 10% of the rest | the same on production traffic | CI, the `observability` job (needs Docker: it has run only there) |

## Workflows and the browser test for each

Each core workflow has one browser test through the real stack (API, worker, AI service, Vite). A test is named by file and title; it fails
if the workflow breaks, and the stage 5 ones were each shown to fail with the protecting code undone (evidence in
[docs/evidence/plan80/](evidence/plan80/), `mut-*.txt`).

| Workflow | Browser test |
|---|---|
| Register, create a lead, convert, win the deal, the dashboard win rate moves | `frontend/e2e/win-rate.spec.js` |
| The owner invites a member, who accepts, signs in and sees only what a member may do | `frontend/e2e/journeys.spec.js::"the owner invites a member, who accepts, signs in and sees only what a member may do"` |
| A manager gives a lead to a member, who works it and converts it | `frontend/e2e/journeys.spec.js::"a manager gives a lead to a member, who works it and converts it"`; the hand-over alone, with the keyboard: `frontend/e2e/forms.spec.js::"a manager gives a lead to a colleague with the keyboard, and the colleague sees it as theirs"` |
| The owner removes a member and the work carries on under a colleague | `frontend/e2e/member-removal.spec.js` |
| Two people edit one record and the second is told | `frontend/e2e/two-sessions.spec.js` |
| Create, edit, clear, reload, for each record type | `frontend/e2e/journeys.spec.js::"create, edit, clear and reload, for every record type"` (contact, company, deal, task, event); the lead: `frontend/e2e/forms.spec.js::"a cleared phone number is still cleared after a reload"` |
| The worker is down, a brief is asked for, the worker comes back, the brief arrives | `frontend/e2e/journeys.spec.js::"the worker stops, a brief is requested, the worker comes back and the brief arrives"` |
| The lead brief cites its history | `frontend/e2e/ai-brief.spec.js` |
| The pipeline board (pointer, keyboard, a refused move) | `frontend/e2e/pipeline-board.spec.js` |
| Forgot password, reset, change password | `frontend/e2e/reset-password.spec.js` |
| A server that is down or busy keeps the session | `frontend/e2e/reconnect.spec.js` |
| The chat and its confirm cards | `frontend/e2e/chat.spec.js` |
| Import and webhooks | `frontend/e2e/integrations.spec.js` |

The e2e server has a control port (`backend/scripts/e2e-server.js`, loopback only) for what a browser cannot do: plant a reset or invite
token, add a member with a role, and stop or start the worker.

**When a browser test fails** it leaves a trace, a screenshot and a video in `frontend/test-results/`, and `npm run e2e`
(`frontend/e2e-support/run-e2e.mjs`) writes everything the run printed, the three servers included, to
`frontend/e2e-logs/last-run.log`. CI uploads both folders. A flaky browser test is never hidden with a retry
(`retries: 0`) or a longer timeout; it is repeated (`--repeat-each`) until it fails or the count is written down, and a
spec that did not fail is "not found", not "fixed". The run limit (10 minutes) is not raised: a long repeat runs in chunks.

## Property tests

fast-check (backend): `tests/properties/{cursor,list-query,csv,limiter,stage-totals}.property.test.js`. Hypothesis (AI):
`AI/tests/test_properties.py`. A failing property prints the smallest input that fails; keep it as an example test when fixing.

Found by them:

- **CSV export:** a cell starting with U+FEFF was dropped on import (read as a byte order mark). `csvLine` now quotes such a cell.
- **Agent plan schema:** `plan_schema` stripped every key named `title`, including the *argument* `title` of `create_activity`,
  so the grammar required an argument it did not define and the closed object could never be satisfied for that tool.

## Mutation testing

Stryker (`backend/stryker.config.mjs`), manual and weekly (the `mutation` job in [weekly.yml](../.github/workflows/weekly.yml), which
fails below a total score of 90 and, through `npm run mutation:floors`, under any per-file floor in [mutation-floors.json](../scripts/ci/mutation-floors.json): the weekly run is a gate), **not a per-push gate**: a full pass takes up to 30 minutes. It tests a **copy** of `backend/` in `backend/.stryker-tmp/` (git-ignored), never the working tree, and runs only
the tests that exercise the targets (`vitest.mutation.config.js`). It is incremental: `npm run mutation` re-tests only mutants whose
code or tests changed (`reports/stryker-incremental.json`, git-ignored). One file: `npm run mutation -- --mutate src/utils/ssrf.js`.

Targets and scores, first run then now (killed or timed out of all mutants; the run is saved in
[docs/evidence/mutation/phase5-scores.txt](evidence/mutation/phase5-scores.txt)):

| File | First | Now | Note |
|---|---|---|---|
| `policies/ownership.js` | 77.3% | **100%** | Phase 5: the role and resource tables became call-time functions, so Stryker can switch them (they were module-load constants it cannot toggle) |
| `policies/references.js` | 83.7% | 92.9% | weekly 50846932965 (was 95.9% in Phase 5; the drop has not been investigated) |
| **policies/** | 83.3% | **97.2%** | target 80% met (weekly 50846932965) |
| `middleware/rateLimit.js` (the limiter) | 61.8% | **90.2%** | target 80% met; weekly 50846932965 (was 97.7% in Phase 5; the drop has not been investigated) |
| `utils/ssrf.js` | 51.2% | **93.4%** | Phase 5 target 90% met (security code); tables made call-time functions, short number hosts tested; audit R2 and R3: the local-use NAT64, SIIT, discard-only, benchmarking and ORCHID rules are tested byte by byte ([round2-scores.txt](evidence/mutation/round2-scores.txt), [weekly-50846932965-all-targets.txt](evidence/mutation/weekly-50846932965-all-targets.txt)); floor 90.9 |
| `utils/ssrfHost.js` | new (split out of ssrf.js, ADR 0034) | **90.8%** | each blocked name and suffix, bracketed literals and number hosts tested in [ssrf-host.test.js](../backend/tests/ssrf-host.test.js); floor 88 |
| `utils/webhookCrypto.js` (signing) | 80.5% | 96.3% | |
| `middleware/idempotency.js` | 84.8% | **93.9%** | Phase 5: no-user 400, an answer too large for `saveInside`, the replay Content-Type and the OpenAPI flag are tested |
| `services/outboxService.js` | 60.0% | **93.6%** | Phase 5: the past-tense table became a call-time function; the 2 survivors are the `eventType` arrow and its `\W` regex |
| `policies/membership.js` | 89.7% | **100%** | audit R2-06: message and 404/403 branches asserted in [membership.unit.test.js](../backend/tests/membership.unit.test.js); floor 100 |
| `services/agentProposalView.js` | 60.5% | **100%** | audit R1-16: [agent-proposal-view.test.js](../backend/tests/agent-proposal-view.test.js) |
| `services/authRecoveryService.js` | 58.1% | **90.1%** | audit R1-16: below 90, so it has its own floor (below) |
| `services/leadsService.js` | 60.4% | **85.3%** | audit R1-16: below 90, so it has its own floor (below) |
| **all targets** | | **92.8%** | weekly run 50846932965 on 2026-12-21 (the job passed, floors included); it breaks below 90 ([weekly-50846932965-all-targets.txt](evidence/mutation/weekly-50846932965-all-targets.txt); local run of the four files that had failed the floors: [phase9-scores.txt](evidence/mutation/phase9-scores.txt)) |

**Per-file floors (audit R1-16).** A file that cannot reach 90 has a floor at its measured score in [mutation-floors.json](../scripts/ci/mutation-floors.json), checked after the weekly run by `npm run mutation:floors` ([check-mutation-floors.mjs](../scripts/ci/check-mutation-floors.mjs)): it can rise, never fall. Why leads stays under 90 (and why authRecovery did until Phase 9):

- `leadsService.js` (85.3% in weekly run 50846932965, 88.1% in a local run; the gap of almost 3 points between the two is not explained, and the floor stays at 85, 0.3 under the CI score; R2-01 added dependents code, so the cascade test joined the mutation run and an already-converted test was added): 9 of its 16 survivors are module-level options of `createCrudService` (`searchFields`, `populate`, `activityLabel`, `indexAs`, `references`) and the `alreadyConverted` arrow: Stryker's runner reports them as survivors, but applied by hand each one fails tests (`searchFields: []` 1, `populate: {}` 2, `activityLabel: ''` 1, `indexAs: ''` 1, `references` 4, `alreadyConverted` 6 failing tests). Counting them as killed would give 93.4%; the floor does not. Five more are equivalent: `scopeFor(..., '')` for `'write'` and `'delete'` (every non-read action gives the same own-records scope), the `status === 'converted'` pre-check (the conditional write that follows refuses the same convert), `returnDocument: 'after'` (the result is only tested for truthiness). The last two (the `enqueueScore` `after` check, the `{ session }` of the audit write at the end of `remove`) need a fault injected after the last write.
- `authRecoveryService.js` (90.1%, was 89.5%): `invite.expiresAt < new Date()` against `<=` and `!org || !invite` against `!org && !invite` are equivalent (equal milliseconds; an org found by the hash always has the invite); the `$unset` values and `returnDocument` do not change what the reset returns; the message of a lost invite race (`modifiedCount !== 1`) is reached only by a write conflict; `issueSession(user, { session })` needs a fault inside the transaction. The `$pull` object is killed since Phase 9 by a test that accepts one invite while another is pending.

**Stage 7 of plan 80: the files that hold data, money, sessions and member removal.** Every backend file that plan 80 changed for
integrity, leavers and links, account security, editing and the email fix is measured one at a time with
`npm run mutation:file -- <file>` ([mutation-file.mjs](../backend/scripts/mutation-file.mjs): only that file's tests from
[mutation-targets.json](../backend/mutation-targets.json), then its floor), and the weekly `mutation-files` job runs the same list as a matrix
(a run takes 10 to 40 minutes, so the files cannot share one job). Each has a floor at its measured score in
[mutation-floors.json](../scripts/ci/mutation-floors.json). The first number is the first Stryker run of the file; the second is after the
killing tests of the stage ([pass 1](evidence/mutation/pass1/), [final](evidence/mutation/)). Never lower a floor.

| File | First | Final | Killing tests |
|---|---|---|---|
| `utils/money.js` | 64.7% | **100%** | [money.unit.test.js](../backend/tests/money.unit.test.js) (the type check was redundant with `Number.isFinite` and was removed) |
| `services/stageTotalsService.js` | 64.8% | **97.7%** | [stage-totals-read.test.js](../backend/tests/stage-totals-read.test.js): own org only, not-ready orgs, negative counters, empty deltas |
| `services/dealsService.js` | 81.9% | **95.0%** | [deals-details.test.js](../backend/tests/deals-details.test.js): create and move undone with their audit entry, counters and revision; the conflict words |
| `services/dealBoardService.js` | 83.3% | **94.4%** | the same file: currencies added in minor units and sorted, newest first with a tie-break, orphans |
| `services/memberRemovalService.js` | 71.0% | **93.5%** | [leavers-unit.test.js](../backend/tests/leavers-unit.test.js): one transaction, the names kept for the removed member only, the words |
| `services/ownedRecordsService.js` | 68.2% | **88.6%** | the same file: counts per org, the new-owner lock, the move rolled back as one |
| `services/referenceCleanupService.js` | 71.2% | **93.2%** | the same file: nothing crosses an org, each unlink rolls back |
| `services/dependentsService.js` | 76.5% | **88.2%** | the same file |
| `services/revocationService.js` | 77.7% | **92.9%** | [revocation-unit.test.js](../backend/tests/revocation-unit.test.js): rows, expiry, oldest-first folding, notes made during a reload |
| `services/loginThrottleService.js` | 81.5% | **94.6%** | [login-throttle-unit.test.js](../backend/tests/login-throttle-unit.test.js) |
| `services/credentialService.js` | 67.6% | **93.0%** | [credential-unit.test.js](../backend/tests/credential-unit.test.js): a reset confirms the address, a change does not; one transaction |
| `services/authSession.js` | 63.3% | **92.5%** | [auth-session-unit.test.js](../backend/tests/auth-session-unit.test.js): claims, expiry rule, the cap of 10 sign-ins |
| `services/authService.js` | 81.3% | **91.5%** | [auth-service-unit.test.js](../backend/tests/auth-service-unit.test.js): refresh rotation, the grace window to the millisecond, logout, parallel registration |
| `services/authEmailService.js` | 70.0% | **90.0%** | [auth-email-unit.test.js](../backend/tests/auth-email-unit.test.js): subjects, a spent link touches only its own account, the resend floor |
| `services/pendingRegistration.js` | 79.3% | **100%** | the same file |
| `services/authRecoveryService.js` | 90.1% | **90.9%** | floor raised from 89.5; the weekly default run also runs the takeover tests now |
| `services/agentConfirmService.js` | 71.6% | **92.0%** | [agent-confirm-unit.test.js](../backend/tests/agent-confirm-unit.test.js): who may touch an action, each refusal, what is left |
| `services/orgAdminService.js` | 59.6% | **91.4%** | [org-admin-unit.test.js](../backend/tests/org-admin-unit.test.js): role change and invite are one transaction |
| `services/crudService.js` | 71.3% | **86.7%** | [crud-details.test.js](../backend/tests/crud-details.test.js): who may be named owner, write plus audit plus index job stand or fall together |
| `services/activitiesService.js` | 54.8% | **91.1%** | the same file |
| `services/notesService.js` | 12.9% | **90.3%** | the same file |

The first run of `authRecoveryService.js` in this stage printed no table (its run passed the 90 break); its floor now follows the measured 90.9. A score
here is the local one: the weekly CI run of the new matrix has not happened yet, and the note above about local and CI scores differing by
up to 3 points on `leadsService.js` applies. If a first CI run is under a floor, that is a finding to read, not a floor to lower in the same commit.

Survivors left in these files, by class (the lists are in the run files named `s7-<file>.txt` in [evidence/mutation/](evidence/mutation/)):

- **`$unset` values** (`{ field: '' }`): MongoDB ignores the value of an `$unset`, so changing it changes nothing (credentialService, authEmailService, referenceCleanupService, dealsService).
- **Static initialisers** (`LOGIN_LIMITS = {}`, `LOGIN_WINDOW_MS`, a default argument): Stryker's Vitest runner cannot switch a mutant evaluated at import; the values are asserted by tests anyway ([login-throttle-unit.test.js](../backend/tests/login-throttle-unit.test.js)).
- **`scopeFor(actor, resource, 'write' | 'delete')` with another non-read word**: every non-read action gives the same own-records scope (CLAUDE.md section 5), so the word cannot change the answer (crudService, activitiesService).
- **A guard that is harmless where it does not apply** (`if (parentOf)`, `if (indexAs)` for a resource without it, `bulkWrite([])`, `notes.length`): the call it guards does nothing for an empty or absent input.
- **`{ session }` left out of a `save()` of a document that already carries its session**: Mongoose remembers the session a document was loaded with, so the save is in the same transaction either way. Every other `{ session }` is killed by a test that fails after the audit entry and counts what is left.
- **A projection or `select` that returns more fields**, and **`returnDocument`** where the caller does not read the result: the output is mapped to the same fields.
- **Millisecond boundaries** of an expiry (`<` against `<=` on `invite.expiresAt`, the cache age): equal only when two clocks read the same millisecond.
- **A pending registration's `emailVerificationSentAt` written in the create** and **`discardPending` called with nothing to discard**: the mail step sets the same field a moment later and the discard of nothing is a no-op; the gap is the one ADR 0044 documents.
- **A removed organisation's 404 words** (`Organization not found.`): reachable only when the org document is gone under a valid token.

**Survivors accepted, and why.** Each class below is a reason, not an excuse; the numbers are from the final run.

- **Module-level initialisers (static mutants), fixed in Phase 5.** Stryker's Vitest runner cannot switch a mutant that is evaluated when
  the module is imported, so it reported tables such as `V4_BLOCKS`, `BLOCKED_NAMES`, `ORG_WIDE_ROLES` and `PAST` as surviving even
  though emptying them by hand failed 74, 13, 3 and 29 tests. They are now functions evaluated per call (`v4Blocks`, `blockedNames`,
  `isOrgWide`, `past`), so the runner switches them and the tests kill them. What is left of this class: `systemResolver` (it needs a
  real DNS answer) and the `eventType` arrow.
- **Equivalent mutants.** `parts.length < 1` in `parseIPv4` (`split` never returns fewer than one part); the branches in
  `parseIPv6` that reject a malformed address *after* `isIP` has already accepted its shape (`!v4`, `extra !== undefined`,
  `all.length !== 8`); the `%` zone split (`parseInt` ignores what follows); `Bearer ` prefix test in the limiter (an unprefixed
  header fails `jwt.verify` and falls back to the address anyway); the limiter's `flushing = true` (pending is moved to in-flight
  synchronously, so the guard is never reached).
- **Message text only.** `membership.js` (4: the human-readable 403 texts), the idempotency error-log text, the `JSON_TYPE` default.
- **Needs a fault inside a transaction.** `idempotency.js`'s `saveInside` guards (`!answer`, `{ session }`, `savedStatus === status`):
  telling them apart needs the done-record write to fail between two statements of lead conversion.
- **The system resolver.** `dnsLookup` options (`all`, `verbatim`) in `systemResolver` need a real DNS answer.

**What the first run found missing,** and the tests now added: the exact SSRF reason for every range and its edges, the IPv6 forms
(mapped, NAT64, 6to4, Teredo, documentation, site-local, zone ids), every blocked name and suffix, the numeric-host forms, the
messages; `missOrForbidden` asking only about the caller's own org (a cross-tenant 403 leak would have survived); the references
guards (empty-string ids, the transaction session, `scopedPopulate`); the limiter's headers, batch arithmetic, window expiry, the
duplicate-key retry, the sweep and its timer; the receiver's edge cases for signatures (header order, tolerance edge, wrong-length
signature, key id). Two tests that were missing entirely, found by hand-mutating earlier phases' code (below): the default trace
sampler, and the alert-to-runbook links.

### Red-first debt from phases 6 to 9

Tests written together with their code, so never seen failing, were checked by breaking the code and showing the test fail.
Results are in the [WORKLOG](../WORKLOG.md) entry for phase 10.

## API fuzzing

[docs/openapi.json](openapi.json) is generated from the routes and their Zod schemas (`z.toJSONSchema`, `io: "input"`) by
`npm run openapi` in `backend/`, and `tests/openapi.test.js` fails when it is stale, when a mounted route is missing, or when a list
of schemas that **cannot** be represented changes: `z.date()` bodies (POST `/activities`, PATCH `/activities/{id}`), listed under
`x-unrepresentable`. Preprocessed optional fields (the `optional*` helpers, `''` read as omitted) are widened to accept `''`.

`node scripts/fuzz/schemathesis.mjs` starts its own API against the local **nimbus-bench** database only, signs in as the bench
owner and runs Schemathesis (checks `not_a_server_error`, `response_schema_conformance`). The AI chat and brief routes are
excluded: they answer 503 `AI_UNAVAILABLE` by design with `AI_ENABLED=false`.

Findings, each with a failing test first and then the fix:

1. A malformed `Content-Type` (for example `;`) made the JSON parser throw: 500 on 57 operations. Now 415 `UNSUPPORTED_MEDIA_TYPE`
   from `middleware/contentType.js` (`tests/content-type.test.js`).
2. `GET /search?q=` containing U+2028 was a 500: the deal title filter was built with `new RegExp`, whose source writes U+2028 as an
   escape MongoDB 7.0.24's PCRE refuses. Now a `$regex` string (`tests/insights.test.js`). The end-to-end cases of that test were not
   red before the fix (the in-memory mongod accepts the pattern); the mechanism test is.
3. Audit round 1 (R1-04), a case Schemathesis can generate with its `Content-Type` and `Content-Encoding` header strategies: a charset body-parser cannot decode
   (`charset=iso-8859-1`) or an unknown `Content-Encoding` was a 500 logged at error level, and an invalid gzip, deflate or brotli body too. Now 415
   `UNSUPPORTED_MEDIA_TYPE` (a warning in the log, without the error object) and 400 `BAD_REQUEST` ([content-type.test.js](../backend/tests/content-type.test.js),
   `backend/src/middleware/errorHandler.js::errorHandler`). The next Docker-stack fuzz run covers it; no new run is claimed here.

**Against the Docker stack (Phase 5).** The same spec was fuzzed through nginx on `:8080` against the compose stack (base file only:
client, api, worker, ai on the fake provider, mongo, qdrant), signed in as a throwaway registered owner, with the `/api` rate limit
raised for the run by a compose override kept outside the repo (a fuzzer would otherwise get 429s). All 92 operations, the chat and
the brief included: **5,556 cases generated, 5,556 passed, 0 server errors**, and the api container logged no error-level line during
the run. Output: [docs/evidence/fuzz/docker-stack-schemathesis.txt](evidence/fuzz/docker-stack-schemathesis.txt) (the token redacted).
The same warnings apply (38 operations repeatedly 404 for lack of test data, 54 mostly rejected as invalid).

```bash
docker compose -f docker-compose.yml -f <override with RATE_LIMIT_MAX> up -d --build
schemathesis run docs/openapi.json --url http://localhost:8080 --checks not_a_server_error,response_schema_conformance \
  --header "Authorization: Bearer <access token of a registered user>" --max-examples 25 --workers 1
```

Earlier run against the bench database: 89 of 91 operations, **5,817 cases, all passing**. Limits to know about: Schemathesis warns that about 37 operations lack
test data (a random id is a 404 almost every time), about 52 operations are mostly rejected as invalid (the spec describes an
ObjectId and refined fields as plain strings), one operation only ever sees 401 or 403, one is rate limited. So the fuzzer
exercises validation paths far more than business paths.

## Chaos

Two in CI (`backend/tests/chaos/`):

- `stepdown.test.js`: a 3-node replica set; the primary steps down while 80 lead creates are in flight. The test asserts that an
  election really happened and that commands failed meanwhile (otherwise it proves nothing), that every answer is a 201 or a clean
  5xx envelope, and that the leads, their audit entries and their outbox events are equal in number. A second test retries with the
  same Idempotency-Key and ends with exactly one lead per key.
- `worker-kill.test.js`: a worker process is SIGKILLed while it holds a job's lease; a second worker process finishes the job; one
  brief, two AI calls (the dead one and the finishing one), attempts 2, and nothing runs it a third time after waiting out several
  leases. (`ai-jobs.test.js` has a similar test with an in-process second worker; it does not assert the single brief or that
  nothing runs again, which is why this one was written.)

**Local only**, because they need real processes, the AI service's Python environment and minutes: `scripts/chaos/drill.mjs`
(`worker-down`, `ai-down`, `webhook-hang`), against a local MongoDB named `nimbus-drill*`. Each run so far has a write-up in
[docs/runbooks/drills/](runbooks/drills/README.md). Not drilled, and not claimed: a hung (not dead) AI service, Qdrant down on its
own, a full disk, the observability stack under load.

## Accessibility

`e2e/accessibility.spec.js` scans the dashboard, leads, a lead, contacts, companies, the board, tasks, calendar, chat, settings,
sign-in, register and forgot-password with axe (WCAG 2.0/2.1 A and AA): **0 violations of any impact** on the final run. It found,
and the same change fixed: tabs whose panel the caller renders had `aria-controls` pointing at an element that is not in the page
(critical, `aria-valid-attr-value`; `components/ui/Tabs.jsx`), and the links in the sign-in and register sentences were
distinguished by colour alone (serious, `link-in-text-block`; now underlined; the Linux visual baselines for those two pages need
refreshing with the `visual-baselines` workflow). The keyboard-only path (Tab, Enter, Space and arrows; no click and no fill) signs
in, opens a lead, moves a deal one stage and has the chat add a note and confirm the proposed change.

## Running everything

```bash
cd backend && npm test && npm run test:coverage   # example, property, contract, chaos, backup refusal
cd frontend && npm test && npm run e2e            # unit; e2e including the axe scans and the keyboard-only path
cd AI && pytest                                   # example and Hypothesis tests
cd backend && npm run mutation                    # manual; minutes
node scripts/fuzz/schemathesis.mjs                # manual; needs the nimbus-bench database and Schemathesis
node scripts/chaos/drill.mjs worker-down          # manual; also ai-down, webhook-hang
```

**The suites assume an idle machine.** Run beside a compose stack, a build or a load probe, six tests missed their budgets in the
round 5 audit (one backend test at 30 s, five frontend tests at 5 s) and passed alone; the five frontend tests and the
backend one (`email-verification.test.js`, "sends a new link, once a minute…") now carry a longer per-test timeout. Two more
files timed at 171 s and 1,055 s while the machine itself stalled; if a test fails with a timeout, rerun that file alone before
looking for a bug ([audit round 5](evidence/final/audit/round-5.md), N5-04).
