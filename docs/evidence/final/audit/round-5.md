# Audit round 5 (the last one, N = 5)

- `git log --oneline -1`: `0d7a637 docs: Phase 9 ticked, CI, Security and Pages runs recorded`
- `git status --short`: `?? hiring-evaluation.md` (never opened)
- Stack under test: `docker compose -f docker-compose.yml up -d --build`, port 8080, fake AI provider, built from the working tree.
- Date of the run: 2026-12-22. Raw outputs: [round-5/](round-5/).

**Independence statement.** I did my own pass from the code, the docs and the live stack first, and saved the notes to
[round-5/own-pass-notes.txt](round-5/own-pass-notes.txt) (with an addendum, still before) before opening `round-1.md` to
`round-4.md`, `round-1-fixes.md`, `round-2-fixes.md` or `round-3-4-fixes.md`. Each finding below says "independent" (in the notes
before I read anything) or "after reading" (found or sharpened once I had read the earlier rounds). N5-08 and N5-09 are **after
reading**: I found them while re-checking earlier fixes, and neither is in any earlier round. I have not read a CI log or a secret.
I did use `gh run view` once, read-only, to confirm that CI run 50820929780 exists, succeeded, and is on `fa8d1f5`.

## Verdicts

- **SDE-1: yes.** Layering, tenancy, tests and docs are well above the level. A reviewer would learn from this repository.
- **SDE-2: yes.** Every `:id` route, list, search, export and chat probe I ran held across tenants, and the role matrix equals the table.
- **SDE-3 / Senior: not yet, by one finding.** The last class of bug rounds 3 and 4 fixed (a removed or demoted member keeps what
  they planted) is still open for requests that are in flight when the removal commits: 56 of 60 runs left an active webhook
  owned by a person who was already gone (N5-01). A fixed-and-documented "at once" that fails under a 40 ms race is the thing a
  senior reviewer finds first.
- **AI roles: yes, with the caveat the repository already states.** Org filter on retrieval held, writes need a confirm card, AI
  down and worker killed degrade cleanly; evals on the fake provider prove plumbing, not a model.
- **Founding engineer: yes, after N5-01 and N5-08.** The breadth and the honesty are unusual. Two of the three bugs below are
  the kind a production incident teaches, and they are one-line to small fixes.

## Findings (new in round 5), most severe first

| Id | Sev | Area | Title | Provenance |
|---|---|---|---|---|
| N5-01 | **S1** | Auth / integrations | A webhook create or update already past `auth` when a removal or demotion commits lands as an **active** endpoint owned by the removed or demoted member; ADR 0037's "at once" fails (56 of 60 runs) | independent |
| N5-08 | **S2** | Reliability | With MongoDB hung, 20 of 30 requests answer **500 `INTERNAL_ERROR`** instead of the documented 503 `SERVICE_UNAVAILABLE` + `Retry-After`: `PoolClearedOnNetworkError` is not in the handler's list | after reading (new) |
| N5-09 | **S2** | Honesty | `docs/security.md` says nginx's 414 and 400 for oversized requests "answer in the error envelope"; nginx answers its own HTML page (no `error_page`) | after reading (new) |
| N5-04 | S3 | Tests | A backend test and five frontend tests fail by timeout on a loaded machine (30 s and 5 s budgets); each passes alone | independent |
| N5-06 | S3 | Honesty / ops | "Every image runs non-root, the CI docker job checks each container's uid" is false for Qdrant in the default stack (uid 0, writable root, no `cap_drop`), and `docker-smoke.sh` skips it | independent |
| N5-02 | S4 | Integrations | The parent lock bumps `version` on a lead, contact, company or deal without an event, so a receiver sees gaps in an entity's versions | independent |
| N5-03 | S4 | SSRF | A webhook URL may name any port of a public host (`https://example.com:22/` accepted) | independent |
| N5-05 | S4 | Ops | `GET /ready` through nginx is the SPA shell (200 HTML), not the API's readiness | independent |
| N5-07 | S4 | Privacy | Any role incl. `member` can bulk-export every lead and contact (matches the table; no separate permission) | independent |
| N5-10 | S4 | Frontend headers | The SPA shell from nginx has a CSP but no `X-Content-Type-Options` or `Referrer-Policy` (the API's own responses have them) | after reading |
| N5-11 | S4 | Honesty | known-issues says a hung MongoDB holds a request "about 11 s"; I measured 3.0 to 5.3 s on this stack | after reading |
| N5-12 | S4 | Honesty | `after.md` headline says 1928 backend tests, while ci.md and the saved CI table say 1889 and 1890 (the 39 mutation tests explain it, and it is footnoted, but two numbers for one suite sit one page apart) | independent |

Counts: **S0 0, S1 1, S2 2, S3 2, S4 7.**

## Detail, S1 to S3

### N5-01 (S1): `webhookService::create` and `::update` judge the actor only in middleware, never inside the transaction

- **Where:** `backend/src/services/webhookService.js::create` (awaits `checkUrl`, a DNS lookup, then `WebhookEndpoint.create`
  in a transaction that never reads or writes the actor), `::update` (loads the document, then saves it);
  `backend/src/services/memberPowerService.js::takeBackPower` (its `updateMany` runs on the removal transaction's snapshot);
  `backend/src/middleware/auth.js::auth` (the only place the actor's standing is checked).
- **What I saw.** A request that passed `auth` before the removal and reaches the insert after the removal's snapshot creates an
  endpoint with `active: true` and `createdBy` = the removed user. Nothing conflicts (different documents), and `takeBackPower`
  cannot see it. The `DNS lookup` in `checkUrl` widens the window to tens of milliseconds, so an admin who simply loops creates
  keeps one on the way out.
- **Reproduction** (needs the compose stack and a free `@audit.test` org; script in the scratchpad, raw output saved):
  1. Owner invites an admin (`POST /org/members/invite`, `POST /auth/accept-invite`), admin logs in.
  2. Fire five `POST /integrations/webhooks` (`https://example.com/…`, events `["*"]`) with the admin's token at random 0 to 20 ms
     offsets and, at a random 0 to 40 ms offset, `DELETE /org/members/<admin id>` (or `PATCH /org/members/<id>/role {"role":"manager"}`)
     with the owner's token; then `GET /integrations/webhooks` as the owner.
  3. Repeat 60 times (alternating removal and demotion), deleting the endpoints between rounds to stay under the cap.
- **Observed:** [probe-race-webhook.txt](round-5/probe-race-webhook.txt): `DONE iters=60 violations=56 webhooks_created=295`; for
  example `iter 0 remove: 5 ACTIVE webhooks by removed creator … creator={"id":"…","name":null}` and `iter 1 demote: 5 ACTIVE
  webhooks by demoted creator`. The timeline run [probe-race-timeline.txt](round-5/probe-race-timeline.txt) shows why: `DELETE`
  returned 200, the audit entry reads `Removed tl (admin); took back 2 webhooks`, yet three of the five endpoints
  (`createdAt` .663, .666, .674, all **before** the audit entry at .677) are `active true` with `creator name null`. A create
  sent after the `DELETE` returned is 401 (the sequential case is fixed, as round 4's evidence shows).
- **Impact:** a removed (or demoted) admin keeps a live channel that receives every event of the organisation (lead, deal and
  contact payloads) until the owner reads the webhook list and notices a creator with no name. The same hole exists for
  `PATCH …/webhooks/:id {"active":true}` on an endpoint `takeBackPower` has just switched off (the saved document wins). Invites
  are covered by `inviteGuard::assertInviterStillMayInvite` at acceptance; imports by the worker's per-batch user check;
  proposals by the confirm needing the user; only the webhook has no second line.
- **Smallest fix I would accept:** in the `create` and `update` transactions, write-touch the actor's own row with the role
  filter (`User.findOneAndUpdate({ _id: actor.id, orgId, role: { $in: roles with integrations:manage } }, { $inc: { … } }, { session })`)
  and throw 401 on a miss, so a concurrent delete or role change write-conflicts and retries instead of passing unseen; then a
  50-run race test beside `member-power.test.js` that fails on the old code.

### N5-08 (S2): a hung MongoDB gives 500 on two thirds of requests, not 503

- **Where:** `backend/src/middleware/errorHandler.js::DB_UNAVAILABLE_NAMES` and `::isDatabaseUnavailable`: the list holds
  `MongooseServerSelectionError`, `MongoServerSelectionError`, `MongoNetworkError`, `MongoNetworkTimeoutError`. The driver's
  `PoolClearedOnNetworkError` (and `PoolClearedError`, `PoolClosedError`, `WaitQueueTimeoutError`) has its own `name` and is none of them.
- **Reproduction:** with the stack up and a token: `docker pause ai-crm-mongo-1`, immediately send three parallel
  `GET /api/v1/leads`, `docker unpause ai-crm-mongo-1`, wait 3 s, repeat 10 times
  ([probe-mongo-hung-poolcleared.txt](round-5/probe-mongo-hung-poolcleared.txt)).
- **Observed:** of 30 requests, 10 were `503 SERVICE_UNAVAILABLE` and **20 were `500 INTERNAL_ERROR`**; every run had at least one
  500 except run 0. The log line is `"type":"PoolClearedOnNetworkError","message":"Connection to mongo:27017 interrupted due to
  server monitor timeout"`. After a wait of 6 s (the pool already cleared) the answers are 503
  ([probe-mongo-hung.txt](round-5/probe-mongo-hung.txt)), which is why round 4 and the saved drill did not see it.
- **Impact:** `CLAUDE.md` §3 and `docs/runbooks` promise 503 with `Retry-After: 5` when MongoDB is unreachable; a client that
  follows that contract does not retry a 500, the 500s count as server bugs in the SLO burn-rate alerts, and the first requests
  of every outage are the ones affected.
- **Smallest fix:** classify by `err instanceof MongoNetworkError` or by the four extra names; add a test that throws a
  `PoolClearedOnNetworkError` into a route and expects 503 with `Retry-After`.

### N5-09 (S2, a doc claim the evidence contradicts): nginx's oversize refusals are HTML

- **Where:** `docs/security.md` ("Oversized request lines and headers (N4-05): Node's refusal and nginx's (414 and 400) answer in
  the error envelope"); `docs/evidence/final/audit/round-3-4-fixes.md` row N4-05 ("fixed (api and nginx)"); `frontend/nginx.conf`
  has no `error_page` and no `large_client_header_buffers`.
- **Reproduction:** `GET http://localhost:8080/api/v1/leads?q=<100000 a>` and any request with one 20 kB header.
- **Observed:** [probe-misc-recheck.txt](round-5/probe-misc-recheck.txt): `N4-05 100kB query -> 414 <html><head><title>414
  Request-URI Too Large`; [probe-nginx-oversize.txt](round-5/probe-nginx-oversize.txt): `400 Request Header Or Cookie Too
  Large`, `Content-Type: text/html`. Only the API's own refusal (behind nginx's 8 kB limit) is an envelope.
- **Smallest fix:** either an `error_page 400 414 431 = @envelope` that returns the JSON envelope, or change the sentence in
  `security.md` and the fixes table to "the API's refusal is an envelope; nginx's own is HTML".

### N5-04 (S3): the suites are load-sensitive

- **Seen:** the first full backend run, taken while I was also building the stack and probing, failed
  `tests/email-verification.test.js > resending the link > sends a new link, once a minute, and the old one stops working` with
  `TestTimeoutError: Test timed out in 30000ms` (48 s), and the first frontend run failed five tests at `5000ms`
  ([gate-backend-test.txt](round-5/gate-backend-test.txt), [gate-frontend-test.txt](round-5/gate-frontend-test.txt)). Alone:
  29 of 29 passed in 38.6 s ([rerun-backend-email-verification.txt](round-5/rerun-backend-email-verification.txt)), and the whole
  frontend suite 80 files, 1091 passed ([rerun-frontend-test.txt](round-5/rerun-frontend-test.txt)).
- **Impact:** a reviewer who runs the suite on a busy laptop sees red; the 30 s budget leaves little margin on an 8 to 25 s test.
- **Smallest fix:** raise or per-test the timeout of that test, and say in `docs/testing.md` that the suite assumes an idle machine.

### N5-06 (S3): "every image runs as non-root" is not true of the default stack's Qdrant

- **Where:** `docker-compose.yml` (qdrant service, no `user`, no hardening), `scripts/ci/docker-smoke.sh` (loops over
  `client api worker ai mongo`); claims in `CLAUDE.md` §6, `docs/security.md` and `docs/ci.md` ("checks the real uid of PID 1 in each container").
- **Observed:** [probe-containers.txt](round-5/probe-containers.txt): `ai-crm-qdrant-1 user=0:0 ro=false capdrop=[] secopt=[]` and
  `Uid: 0 0 0 0` for PID 1. The production overlay does fix it (`qdrant-init` and `user: 10002`), and `prod-overlay-proof.sh` checks it.
- **Impact:** the claim holds for production, not for what a reviewer gets with `docker compose up`.
- **Smallest fix:** add `qdrant` to the loop (and give the base service the same `user`/hardening, or say "production overlay" in the three docs).

## Earlier findings re-checked

"live" = I ran it against this stack; "code" = read only; "not rerun" = not rerun, nothing claimed.

| Finding | Verdict | How |
|---|---|---|
| R3-01 invite outlives the admin | **fixed** | live: admin invites a manager, owner removes admin, `accept-invite` → 400 `INVALID_INVITE`, invite list empty ([probe-invite-audit.txt](round-5/probe-invite-audit.txt)). In-flight variant for webhooks is N5-01. |
| N4-01 webhook outlives / 15-min demotion | **partly fixed** | sequential: live, `took back 2 webhooks` and old token 401; in-flight creates still win: N5-01. |
| R3-02 cascade loses to a concurrent create | **fixed** | live, 54 iterations of note + activity + delete across leads, contacts, companies: 0 orphan notes, 0 orphan activities, creates answered 201 or 400 ([probe-cascade-race.txt](round-5/probe-cascade-race.txt)). |
| N4-04 convert vs delete | not rerun | code: `leadsService` answers 404 on a lost race. |
| R3-03 import user once per job | **fixed** (code) | `importWorkerService` re-reads the user in every batch's session. Not run live. |
| R3-04 / R3-05 revocation reload | **fixed** (code) | `revocationService::reload` keeps `noted`, times out in 1 s; live, a paused MongoDB did not hang or lock out requests, but see N5-08. |
| N4-02 hung MongoDB 45.7 s | **fixed, better than documented** | live: 3.0 to 5.3 s (N5-11); but N5-08 for the status code. |
| R3-06 any role reads admin audit | **fixed** | live: owner sees `member_remove, member_invite, member_join`; the member sees none; a member forcing `entityType=member` gets 400. |
| R3-10 join not audited | **fixed** | live: `member_join` in the owner's list. |
| R3-07 coverage at its gate | **fixed on paper** | saved table `services` 99.56 lines, gate 98.65 (ci.md); CI run 50820929780 exists, `success`, on `fa8d1f5` (read-only `gh run view`). Local `test:coverage` not rerun. |
| R3-08 mongo tools hash | not rerun | needs network and the vendor feed. |
| N4-03 / R3-12 container hardening | **fixed for api, worker, client, ai; not qdrant, mongo** | live `docker inspect`: `readonly=true, cap_drop=[ALL], no-new-privileges`; mongo and qdrant have none (N5-06). |
| N4-05 oversized headers | **partly fixed** | the API's own is an envelope (not rerun), nginx's is HTML (N5-09). |
| R3-11, R3-14 | not rerun | code only. |
| R1-02 ports | fixed | live: nginx on `127.0.0.1:8080`, api on `127.0.0.1:5000`, nothing else published. |
| R1-03 writable `status` | fixed | live: `PATCH {status:'converted'}` → 400. |
| R1-04 charset / encoding | fixed | live: `charset=bogus` 415, `;;;` 415, `utf-16` 400, no 500. |
| R1-17 CSP | fixed (nginx page) | live header present, `frame-ancestors 'none'`; N5-10 for the missing companions. |
| R1-18 length caps | fixed | live: 90,000-character lead name → 400. |
| R1-10 AI down | fixed | live: chat streams an `AI_UNAVAILABLE` error frame in 327 ms; the rest of the app stays 200. |
| R1-11 invites list and revoke | fixed | live list shape and the removal case above. |
| R1-01, R1-05 to R1-09, R1-12 to R1-16, R1-19 to R1-21, R2-03 to R2-09 | not rerun | not claimed; spot reads only. |

## Suspected, not reproduced

- **Stale `PATCH …/webhooks/:id {"active":true}` re-enabling an endpoint `takeBackPower` just disabled** (same mechanism as N5-01):
  from the code, the saved document sets `active` after the disable; I did not build the race separately.
- **Fail-open on a cold process:** `revocationService::isRevoked` keeps an empty map if the first reload fails (MongoDB slow at
  boot), so a removed member's old token is admitted until the next successful reload (at most 5 s apart). Needs a restart during a hang.
- **A backend suite that passes in one clean pass on this machine:** I do not have one. The first pass was 1927 passed, 1 timeout under load; each file that failed passes alone (`email-verification` 29, `mongo-hang` 2); two later full runs were wrecked by the machine stalling, which I judge environmental (timings of 171 s to 1,055 s for tests that take seconds) but cannot prove. The per-run counts in `after.md` therefore stand unconfirmed by me for the backend total.
- **`GET /org/members` shows emails to every role:** per the table (members:manage is for actions only); not a defect, a design note.

## Checked and found sound (what I attacked that held)

- **Tenancy:** org B against org A's company, contact, lead, deal, note and activity: GET, PATCH, DELETE, `convert`,
  `move-stage`, `toggle-status` all 404; cross-org references on create 400 with no existence leak; lists, `/search`, `/deals/board`,
  activity log, dashboard, reports, both exports, members, invites and webhooks contain nothing of A ([probe-tenancy.txt](round-5/probe-tenancy.txt)).
- **Roles:** 15 routes × 4 roles equal `CLAUDE.md` §5 ([probe-role-matrix.txt](round-5/probe-role-matrix.txt)).
- **SSRF:** 28 of 29 hostile webhook URLs refused (127.x forms, hex and decimal, `::ffff:`, NAT64, 6to4, `100.64/10`, `192.0.0/24`,
  nip.io and localtest.me, compose service names, credentials, `ftp:`, `file:`); the connect-time guard handles `all: true`
  ([probe-ssrf.txt](round-5/probe-ssrf.txt)); only the port is open (N5-03).
- **RAG and chat:** tenant B asking for tenant A's note got nothing of A; A got its own note; an injection sentence stored in B's own
  note deleted nothing ([probe-rag-tenancy.txt](round-5/probe-rag-tenancy.txt); fake provider, so this proves the filter and the
  plumbing, not a model).
- **Failure modes:** AI container stopped: chat error frame, app up. Worker killed: the brief job stays `queued` 26 s and is `done`
  after the worker restarts ([probe-worker-killed.txt](round-5/probe-worker-killed.txt)). Hung MongoDB: no process crash, full
  recovery on unpause without a restart.
- **Removal side doors:** invite acceptance, old access token (401), the invite list; the audit trail's admin entries hidden from
  `member` and unfilterable by query.
- **Frontend:** no `dangerouslySetInnerHTML` or `innerHTML` outside tests and the demo; the access token is only in memory.
- **Input:** 5,000-deep JSON → 400; malformed content types never 500 ([probe-misc-recheck.txt](round-5/probe-misc-recheck.txt)).
- **Honesty:** the two README coverage badges equal the `services` row of the saved CI table (99.56 / 89.37).

## Commands run and exit codes

| Command | Exit | Result |
|---|---|---|
| `npm run lint` (root) | 0 | eslint zero warnings, ruff |
| `npm run typecheck` | 0 | |
| `npm run format:check` | 0 | |
| `npm run docs:check` | 0 | |
| `npm run size:check` | 0 | |
| `npm --prefix backend test` (first, loaded machine) | **1** | 117 files, 1927 passed, 2 skipped, 1 failed by timeout (N5-04) |
| `npm --prefix backend test -- tests/email-verification.test.js` | 0 | 29 passed |
| `npm --prefix backend test` (two full reruns) | **not completed** | both were disrupted by the machine stalling (a file of 80 skipped tests was timed at 1,055 s, `mongo-hang.test.js` at 171 s, `dependents-race.test.js` at 261 s); I stopped my own vitest processes. [rerun-backend-full.txt](round-5/rerun-backend-full.txt), [rerun-backend-full-2.txt](round-5/rerun-backend-full-2.txt) |
| `npm --prefix backend test -- tests/mongo-hang.test.js` | 0 | 2 passed alone ([rerun-mongo-hang.txt](round-5/rerun-mongo-hang.txt)) |
| `npm --prefix frontend test` (first, loaded machine) | **1** | 5 timeouts at 5 s |
| `npm --prefix frontend test` (rerun, idle) | 0 | 80 files, 1091 passed |
| `pytest` in `AI/` | 0 | 321 passed, 1 skipped, 5 warnings |
| `npm run e2e` in `frontend/` | 0 | 52 passed (3.4 min) |
| `docker compose -f docker-compose.yml up -d --build` | 0 (second attempt) | the first attempt collided with a concurrent run of my own; I removed my two half-created containers with `docker compose down -v` and started again |
| probes (Node scripts against `:8080`) | n/a | files named above in [round-5/](round-5/) |
| `docker compose -f docker-compose.yml down -v`, then `docker ps -a` | 0 | volumes and network removed; `docker ps -a` is empty ([compose-down.txt](round-5/compose-down.txt), [docker-ps-a-after.txt](round-5/docker-ps-a-after.txt)) |

Gate files: [gates-exit.txt](round-5/gates-exit.txt), `gate-*.txt`, `rerun-*.txt`, `gate-e2e.txt`.

## Not verifiable here, and why

- **Mutation scores** (92.82% all targets, per-file floors): a Stryker run takes hours and CI-only; I read the saved weekly outputs' presence but did not rerun.
- **GitHub Pages demo, ARM image, Trivy, `npm audit`, `pip-audit`, CodeQL and the visual-regression baselines** (Linux only): not run; their claims rest on CI I could only confirm for run 50820929780's existence and outcome.
- **The production overlay, Caddy, the VM, backups and the restore drill, Mailpit, SMTP:** need secrets or a deploy, both forbidden here.
- **A real model (Groq, Ollama):** no key; the fake provider only. Prompt-injection resistance of a real model is unmeasured by me.
- **Another replica's 5 s revocation window:** one `api` process only.

## Would I put my name on this repository's claims?

Almost. Most claims I tested held, and the ones that did not are specific, small and fixable. I would not sign the sentence
"removal and demotion take back what they planted at once" (N5-01), the sentence "a down or hung database is a 503" (N5-08), or
the two security-doc sentences about nginx's envelope and about every container being non-root (N5-09, N5-06) until each has
been corrected or proven. I would sign everything else I attacked: tenancy, the role table, SSRF, the AI filter, graceful degradation.

**The three fixes I would make first**

1. **N5-01:** make `webhookService::create` and `::update` (and, for the same reason, `inviteMember`) write-touch the actor's row
   with the role filter inside their transaction, plus a 50-run race test.
2. **N5-08:** make `errorHandler` treat every driver connection-pool error as "database unavailable" (503 + `Retry-After`), with a test.
3. **N5-09 and N5-06 together:** a one-commit honesty pass: nginx `error_page` (or the sentence), and `qdrant` in the smoke loop (or the sentence).

## Verdict line

**NOT CLEAN: S0 0, S1 1, S2 2, S3 2, S4 7.**
