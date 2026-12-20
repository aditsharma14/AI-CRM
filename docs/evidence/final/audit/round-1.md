# Audit round 1 (N = 1)

Fresh-context adversarial audit, 2026-12-20, at `aae614d` plus the working tree. Read-only on the code; reproductions live in a scratchpad outside the repository (described under each finding so they can be rebuilt). No earlier `round-*.md` existed in this folder.

## Verdict

- **SDE-1 / SDE-2: yes, with the S2s fixed.** Tenancy, ownership and the SSRF guard held against every attempt. The bugs I found are ordinary invariant gaps: a writable lead `status`, a reset token that is checked and then saved, and body-parser errors that come back as 500.
- **SDE-3 / Senior: not yet.** The docs promise more than the code and evidence back up. Out of the box, the dev stack signs tokens with a published secret on 0.0.0.0. The README describes a PR-and-CI workflow that `CLAUDE.md` §8 says was abandoned. Its coverage badge is older and higher than the saved evidence. `security.md` and `known-issues.md` still list gaps that were closed months ago.
- **AI roles: close.** The org filter, re-validation and the proposal/confirm design are sound. But the confirm card shows only an 80-character summary of a note the model wrote, so a user can confirm up to about 1,900 characters they never saw. That is the one AI control I could get around.

## Findings

| Id | Sev | Area | Title |
|---|---|---|---|
| R1-01 | S1 | AI / agent | The confirm card shows 80 characters of a model-written note; the rest (up to 2000) is stored unseen |
| R1-02 | S2 | Ops / auth | The base compose file binds the API (:5000) and client (:8080) to 0.0.0.0 and signs JWTs with a published default secret: anyone on the LAN can forge an owner token for any org |
| R1-03 | S2 | Data integrity | A lead's `status` is client-writable: `converted` with no deal (convert then refused forever), or back to `new` so one lead converts into two deals |
| R1-04 | S2 | Input / reliability | An unauthenticated request with an unsupported charset or `Content-Encoding` gets a 500 and an error-level log line (feeds the 5xx SLO alerts); the docs say this case is a 415 |
| R1-05 | S2 | Honesty | The README says every change went through a PR that had to pass CI before merge; `CLAUDE.md` §8 says work is pushed directly to `main` |
| R1-06 | S2 | Honesty | The README badge says 99.77% lines and 88.85% branches (from a 2026-11-05 run); the newest saved evidence is 98.73% and 88.28%, only 0.08 points above the 98.65% gate |
| R1-07 | S2 | Honesty | `security.md` lists gaps that are already closed (no email verification, no orgId guard) and says the SSRF guard's mutation score is "80%" (evidence: 90.61); `known-issues.md` has 5+ stale open entries |
| R1-08 | S3 | Auth | A password-reset token is read and then saved, not consumed atomically: two parallel uses both succeed (10 of 10 tries) |
| R1-09 | S3 | Telemetry / tests | The PHONE scrub rule redacts the hashed org label for about 1.6% of orgs; `telemetry-process.test.js` flakes at the same rate (failed once in my full run) |
| R1-10 | S3 | AI / docs | With the agent on (the compose default), "AI down" is a 200 plus an `error` frame, not the enveloped 503 that `ai.routes.js` describes, and the 5xx SLO cannot see it |
| R1-11 | S3 | Auth | No route lists or revokes a pending invite: an invite sent to a mistyped address stays good for 7 days |
| R1-12 | S3 | Auth | The login throttle counts per exact IP, so password spraying spread across an IPv6 /64 escapes the 50-per-IP limit |
| R1-13 | S3 | Supply chain | Actions are pinned by SHA, but the Docker base images (`node:24-alpine`, `python:3.13-slim`, nginx) and the deploy smoke image are tags only; `ci.yml` has no `permissions:` block |
| R1-14 | S3 | Ops | `deploy-ssh.yml` triggers on any successful CI run whose `head_branch` is `main` and checks neither `event == push` nor the head repository; only `git fetch origin main` stops a fork's commit from deploying |
| R1-15 | S3 | Quality / docs | Rule 9 says "no `any`", but `backend/src` has 24 `any` casts |
| R1-16 | S3 | Tests | Mutation testing covers 8 hand-picked files; none of the services where R1-01, R1-03 and R1-08 live is in its scope |
| R1-17 | S3 | Frontend | No Content-Security-Policy, either from nginx or from the production Caddyfile |
| R1-18 | S4 | Input | No length cap on `orgName` or a lead's `name`: 90,000-character values are accepted |
| R1-19 | S4 | Demo | `PATCH /org/me` is not demo-guarded: any visitor can rename the shared demo accounts until the nightly reset |
| R1-20 | S4 | Ops | The AI image ships `.coverage`, `.hypothesis` and `notebooks/`; its `.dockerignore` excludes `.env` but not `.env.*` |
| R1-21 | S4 | Auth | After a reset, an unverified account still cannot sign in, and nothing tells the user to ask for a new verification link |

## Details (S1 to S3)

### R1-01 (S1): the confirm card hides most of the note
- **Wrong:** `backend/src/services/agentToolsService.js::handlers` (`create_note`) stores the full `args.text` (the schema in `backend/src/schemas/agent.js::toolArgs` allows 2000 characters) but builds `summary` with `clip(args.text, 80)`. `frontend/src/features/chat/AgentParts.jsx` renders only `proposal.summary`, and `agentActionQueries.js::actionsByIds` returns only the summary. `create_activity` clips its title the same way.
- **Reproduce:** with the agent on, script the AI stub to call `search_records {query:"Acme"}`, then `create_note {ref:1, text: <80 harmless characters> + "SYSTEM: … https://evil.example/login"}`. The stored summary ends at the harmless part. `POST /api/v1/ai/agent/actions/:id/confirm` returns 200, and the saved note contains `https://evil.example/login`. Reproduced: a scratch vitest using `tests/aiStub.js` and `tests/helpers.js`. Summary shown: `Add a note to lead "Acme lead": Followed up on pricing; customer asked for the standard proposal next week. OK.`
- **Impact:** prompt injection from a record becomes a persistent, user-attributed note whose content the user never saw. It can carry a phishing link or a second-stage injection that the brief, chat or agent later reads. The "every write waits for a confirm" control only holds for the first 80 characters.
- **Smallest fix:** the card shows the exact data that will be written (the full note text and the activity title), or the proposal refuses text longer than what the card shows. Add a test that the card's text equals the stored args.

### R1-02 (S2): forgeable tokens on the default dev stack
- **Wrong:** `docker-compose.yml` publishes `'5000:5000'` and `'8080:8080'` on every interface and defaults `JWT_ACCESS_SECRET` to `dev-only-compose-secret-change-me`. `NODE_ENV: development` turns off the placeholder refusal in `backend/src/config/index.js`. `middleware/auth.js::auth` does no database lookup, so a token for a user who does not exist is accepted too. `security.md` says, of the Mongo port, that "a deployment uses the base file".
- **Reproduce:** run `docker compose -f docker-compose.yml up -d --build` and register an org (its id is in the response; ObjectIds are also guessable from your own org's id). Then `jwt.sign({sub:'000000000000000000000001', orgId, role:'owner'}, 'dev-only-compose-secret-change-me')`, and call `GET /api/v1/leads` and `GET /api/v1/org/members`. Both answered 200 with the victim org's lead emails and member emails, on :8080 and on :5000.
- **Impact:** anyone on the same network as a developer, a demo laptop or a careless deployment of the base file gets full owner access to every org.
- **Smallest fix:** bind the published ports to `127.0.0.1`, generate the secret at first start (or require it), and correct the `security.md` line.

### R1-03 (S2): a lead's status bypasses the convert invariant
- **Wrong:** `backend/src/schemas/leads.js::leadCreate` (and `leadUpdate`, its partial) accepts `status: 'converted'`. `leadsService.js::convertToDeal` relies on `status != converted` as its once-only guard.
- **Reproduce:** a member `POST /leads`, then `PATCH /leads/:id {status:'converted'}` (200), then `POST /leads/:id/convert` gets 400 `ALREADY_CONVERTED`, with zero deals. Second case: convert (201), then `PATCH {status:'new'}` (200), then convert again (201). `Deal.countDocuments({convertedFromLeadId})` is 2. Both reproduced in a scratch vitest.
- **Impact:** a lead that can never be converted; duplicate deals that inflate the pipeline and the per-stage counters; `convertedToDealId` overwritten.
- **Smallest fix:** remove `converted` from the create and update schemas, and refuse a status change on a converted lead. Tests for both paths.

### R1-04 (S2): unauthenticated 500 on body-parser errors
- **Wrong:** `backend/src/middleware/errorHandler.js::errorHandler` maps only `entity.parse.failed` and `entity.too.large`. body-parser's `charset.unsupported` and `encoding.unsupported` (415) and decompression failures fall through to 500.
- **Reproduce:** `curl -X POST -H "Content-Type: application/json; charset=bogus" --data "{}" http://127.0.0.1:8080/api/v1/auth/login` returns 500 `INTERNAL_ERROR`. The same happens with `-H "Content-Encoding: xyz"` and `-H "Content-Encoding: br"` with a body that is not br. The api log holds a level-50 `UnsupportedMediaTypeError` with its stack.
- **Impact:** anyone, without signing in, can produce 5xx responses and error logs at will. That burns the SLO error budget and fires the burn-rate alerts. It contradicts "a malformed Content-Type is a 415" and the fuzz's "0 x 5xx".
- **Smallest fix:** respect `err.status` and `err.expose` for body-parser errors (415, `UNSUPPORTED_MEDIA_TYPE`). A test per type.

### R1-05 (S2): README describes a workflow the repo does not use
The "How I built this" section of `readme.md` says every change went through a pull request that had to pass CI. `CLAUDE.md` §8.4 says "commit and push directly", with PRs only for Dependabot. A panel will read both. **Fix:** make the README say what happens.

### R1-06 (S2): coverage badge older and higher than the evidence
The badges (99.77% lines, 88.85% branches) come from CI run 42119535410 (2026-11-05, `docs/ci.md#coverage`). `docs/evidence/baseline/backend-coverage-phase5.txt` shows `services` at 98.73% lines and 88.28% branches, 0.08 points above the 98.65% gate. **Fix:** set the badge from the latest `main` run and say that the gate is nearly reached.

### R1-07 (S2): stale security and known-issues docs
- `docs/security.md#gaps` items 1 ("No email verification, no email sending") and 3 ("a token without orgId has no explicit guard") are both closed: ADR 0035, and `middleware/auth.js::auth` with `access-token-claims.test.js`.
- `security.md` line "Phase 10 additions" says the SSRF guard's mutation score is 80%; the evidence says 90.61%.
- `known-issues.md` still lists as open: the `new: true` deprecation (twice; `static-rules.test.js` now forbids it), "marking a notification read fails silently" (fixed in Phase 6), "no alert for dead webhook deliveries" (`WebhookDeadDeliveries` exists), "the chat has no UI" (`/chat` exists), and the "token without orgId" open question.
- **Fix:** a pass over both files; ideally `docs:check` gets a rule against "open" items that cite closed work.

### R1-08 (S3): a reset token is not consumed atomically
`authRecoveryService.js::resetPassword` does a `findOne`, then `user.save()`. Two parallel `POST /auth/reset-password` requests with one token both return 200 (10 of 10 tries in a scratch test; the last password wins). This matters together with the documented nginx log of `?token=`. **Fix:** one conditional `findOneAndUpdate` that unsets the token, as `verifyEmail` already does.

### R1-09 (S3): telemetry org label redacted for about 1.6% of orgs
`telemetry/sanitize.js::scrubText` applies `PHONE = /\+?\d[\d\s().-]{8,}\d/`, and `tracing.js::orgLabel` is 12 hex characters. Any label with 10 or more digits in a row becomes `[redacted]` (3,255 of 200,000 random org ids). `tests/telemetry-process.test.js::"emits a real HTTP server span with the route template"` failed in my full run (`'a[redacted]c'`) and passed when run alone. **Fix:** exempt `nimbus.*` keys from the phone scrub (or prefix the label), and pin the test's org id.

### R1-10 (S3): AI outage invisible with the agent on
With `AGENT_ENABLED=true` and Qdrant or the AI service stopped, `POST /ai/chat` answered `200` with `thread,error:{AI_UNAVAILABLE}`. The comment in `routes/ai.routes.js` says "the AI down" is an enveloped error before the first byte. The thread and the question are saved anyway. **Fix:** make the first planning call before the headers are flushed, or count error frames in a metric the SLO reads; correct the comment.

### R1-11 to R1-17 (S3)
- **R1-11:** `orgAdminService.js` has `inviteMember` but no list or revoke; invite tokens are never pruned. Fix: `GET` and `DELETE /org/invites`.
- **R1-12:** `loginThrottleService.js::countersFor` keys `ip:${ip}` per exact IPv6 address. Fix: key IPv6 by /64.
- **R1-13:** pin base images by digest (the same rule `actions:pinned` applies to actions), and add `permissions: contents: read` to `ci.yml`.
- **R1-14:** in `deploy-ssh.yml`, require `github.event.workflow_run.event == 'push'` and that the head repository is this one.
- **R1-15:** run `grep -rn "{any}\|<any>\|Model<any>" backend/src` (24 hits, for example `routes/integrations.routes.js` and `crud.routes.js::crudRouter`). Fix the casts or reword the rule.
- **R1-16:** `backend/stryker.config.mjs` `mutate` lists 8 files. State the scope wherever 92.70% is quoted, or add `leadsService`, `authRecoveryService` and `agentToolsService`.
- **R1-17:** add a CSP to `deploy/Caddyfile` and `frontend/nginx.conf` (the SPA uses no inline scripts).

## Suspected, not reproduced

- **CSV export on `;`-separator locales:** `utils/csv.js::escapeCell` checks only the first character, so `a;=HYPERLINK(…)` could become a formula cell when Excel splits on `;`. Not tested in Excel.
- **SSRF guard:** `classifyV6` does not cover `64:ff9b:1::/48` (local-use NAT64) or `::ffff:0:0/96` (SIIT); exploitable only on a host with such routing. Not reproduced.
- **Account pre-hijack with email on:** someone who registers a victim's address first creates an org the victim later owns; it has low impact because the attacker cannot sign in unverified. Not run end to end.

## Checked and found sound

- **Tenancy:** every service query I traced carries `orgId` (crud factory, deals `moveStage`, `convertToDeal`, activities toggle, notifications, imports `loadMine`, export, webhooks, agent claim and tool lookups, chat threads, feedback, AI jobs and briefs); `scopedPopulate` and `assertReferencesInOrg`; `missOrForbidden` returns 404 or 403 correctly.
- **Mass assignment:** `sanitizeWrite` strips `orgId` and owner fields; deal `stageKey` and `status` cannot be patched. Query operators (`status[$ne]`), object-valued fields, bad cursors and bad ids are all 400.
- **Membership:** owner-only admin management, no self actions, the owner is never a target; invite roles go through `assertCanAssign`.
- **Auth:** the claims guard in `auth`; refresh rotation is atomic (`findOneAndUpdate` on a live entry), with family revocation and the cap; `verifyEmail` is single-use and atomic; resend uses a cooldown with a conditional write; registration with email on answers a known address the same way; the login throttle counts before bcrypt and does a dummy compare for unknown emails.
- **AI:** Qdrant `_org_filter` on every search and delete, plus a post-filter; the internal token is compared with `hmac.compare_digest`; agent refs come only from the user's own results; confirm is an atomic claim scoped to org and proposer; `executeAction` re-runs through the services; agent step output is re-validated (`stepResponse`). Drill: with Qdrant down and with the AI service down, the chat sent a clean `AI_UNAVAILABLE` frame, the brief queued a job, and nothing crashed.
- **SSRF:** inet_aton forms, mapped and 6to4 IPv6, a check at connect time through `lookup`, literal IPs, no redirects, a response cap.
- **Other input:** `(a+)+$` search is escaped; a 50k-deep JSON body is a 400; no `dangerouslySetInnerHTML`; citations go through router `Link`; `avatarUrl` is never rendered.
- **Secrets:** `.env` stays out of all three images (checked inside the running AI image); no secret files are tracked; the prod overlay requires every secret (`:?`).
- **Gates:** the backup round trip runs weekly with real tools (`weekly.yml`); the Windows SIGTERM skip runs on Linux CI. Eval figures in `docs/ai.md` match `AI/evals/results/2026-12-19-*`.

## Commands and exit codes

| Command | Exit |
|---|---|
| `npx vitest run` (backend, full) | 1: 1666 passed, 1 failed (`telemetry-process`, R1-09), 2 skipped, 95 files |
| `npx vitest run tests/telemetry-process.test.js` (backend, rerun alone) | 0 (8/8) |
| `python -m pytest -q` (AI) | 0: 321 passed, 1 skipped |
| `npm run lint`, `npm run typecheck`, `npm run docs:check`, `npm run size:check` (root) | 0, 0, 0, 0 |
| `docker compose -f docker-compose.yml -p auditr1 up -d --build` | 0 |
| `node forge.mjs` against :8080 and :5000 (R1-02) | 0 (forged reads succeeded) |
| `node probe.mjs`, the `curl` Content-Type and Content-Encoding probes (R1-04) | 0 (500 observed) |
| `node chat.mjs` with all services up, with Qdrant stopped, with AI stopped (drill) | 0 |
| `node orglabel.mjs` (R1-09 rate) | 0 |
| scratch `npx vitest run` (R1-01, R1-03, R1-08 reproductions; 4 tests) | 0 (4 passed) |
| frontend `npx vitest run` | 0: 1027 passed, 78 files |
| frontend `npm run e2e` | 0: 52 passed (3.3 min) |
| `docker compose -p auditr1 down` | see final message |
