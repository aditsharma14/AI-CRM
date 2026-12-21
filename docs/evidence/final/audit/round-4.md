# Audit round 4 (final, N = 4)

## 1. Commit audited and independence

- `git log --oneline -1`: `30b3a06 docs: round 2 fixes recorded, README badges from CI run 50781373243's services row, WORKLOG and progress`
- `git status --short` at the start: `?? docs/evidence/final/audit/round-3.md` and `?? hiring-evaluation.md` (the second was never opened). At the end the only change is this report and `docs/evidence/final/audit/round-4/`.
- **Independence.** I read `CLAUDE.md`, `audit-prompt.md`, `security.md` and `after.md`, then attacked the code and a live compose stack (base file only, port 8080/5000 on loopback) before opening any `round-*.md` or `*-fixes.md`. My own list was saved first: [round-4/own-pass-notes-before-reading-earlier-rounds.txt](round-4/own-pass-notes-before-reading-earlier-rounds.txt). Each finding below is marked "independent" or "after reading".
- **There is no round-3 fixes file and no commit after round 3** (HEAD is the round 2 record). So every round 3 finding is open unless I say otherwise; I re-checked each one.
- `frontend/e2e/accessibility.spec.js` was never opened; `npm run e2e` executes the whole spec folder, so it ran as part of that suite.

## 2. Verdicts

| Role | Verdict | Reason |
|---|---|---|
| SDE-1 | **Yes** | Breadth and discipline are far above the level: strict envelope, 1834 backend tests, a 196-cell permission table that matches its docs, honest known-issues. |
| SDE-2 | **Yes** | Transactions, idempotency, outbox, throttles and an SSRF guard that held 31 hostile URLs. |
| SDE-3 / Senior | **Not yet** | Two S2 holes named in round 3 are still open and reproduce on demand (a removed admin's invite still redeems; a delete loses to a concurrent note, 50 of 50). I found a third (a removed admin's webhook keeps receiving events). A senior reviewer would ask why a known S2 was left through the final round. |
| AI roles | **Yes, with the stated limit** | Org filter, minimal bundle, confirm cards and honest "AI down" behaviour all held; the docs themselves say the eval gate proves plumbing on a fake provider, not model quality. I could not test a real model (no key, by rule). |
| Founding engineer | **Not yet** | Strong, but the access-removal story (what a person leaves behind) is the one place the product's own claim ("a removed member is refused at once") is false in practice. |

## 3. New findings (this round)

| id | Sev | Area | Title | Found |
|---|---|---|---|---|
| N4-01 | S2 | Auth / integrations | Removing or demoting a member does not remove what they planted: a webhook they created stays active and keeps getting every event; the 15-minute demotion window lets a demoted admin create both webhooks and invites | independent |
| N4-02 | S3 | Reliability | No `socketTimeoutMS` or `maxTimeMS` anywhere: with MongoDB hung (not down) the first request waits 45.7 s for its 503 | independent (R3-05 is the same family) |
| N4-03 | S3 | Ops / supply chain | No container in the base or the production compose file drops capabilities, sets `no-new-privileges` or a read-only root | independent |
| N4-04 | S4 | API | Two converts racing a delete of the same lead: both answer 400 `ALREADY_CONVERTED` in 47 of 50 runs, though no conversion happened (should be 404) | independent |
| N4-05 | S4 | Input | A 100 kB query string gets Node's bare `431` with no JSON envelope | independent |

No S0 or S1 found.

### N4-01 (S2): what a removed or demoted user planted still works

- **Where:** `backend/src/services/orgAdminService.js::removeMember` and `::updateMemberRole`; `backend/src/models/WebhookEndpoint.js` (no creator field); `inviteMember` (R3-01 is the invite half).
- **What I saw:** removal revokes the person's token and keeps their audit name, but nothing they created is touched, and webhooks do not record who made them.
- **Reproduce** ([repro/t19.mjs](round-4/repro/t19.mjs), output in [removed-admin-invite-and-webhook.txt](round-4/removed-admin-invite-and-webhook.txt)):
  1. Owner invites an admin and the admin accepts. The admin `POST /integrations/webhooks {url:'https://example.com/attacker', events:['lead.created']}` → 201.
  2. Owner `DELETE /org/members/<admin>` → 200. The admin's token now gets 401.
  3. Owner `POST /leads`. Twelve seconds later `GET /integrations/webhooks/<id>/deliveries` shows one delivery of `lead.created`, created after the removal. The list shows `active: true` and no creator field.
  4. Demotion ([repro/t13.mjs](round-4/repro/t13.mjs), [demoted-admin.txt](round-4/demoted-admin.txt)): after the owner demotes an admin to member, that admin's token still creates a webhook (201), invites a manager (201), and exports leads (200).
- **Impact:** an admin who is removed because they are compromised or leaving keeps a live feed of org events to their URL, and (R3-01) a pending invite they can hand to a friend. The owner can find both only by reading the audit trail and the webhook list by hand; the product says the member is "refused at once".
- **Smallest fix:** on removal, in the same transaction, delete or disable the endpoints and invites created by that user (store `createdBy` on both). Add `role` to the revocation check, or revoke the token on a role change (the same `RevokedUser` row), so demotion is as immediate as removal.
- **Severity note:** S2, not S1: the owner can see and delete both artefacts, the audit trail names the creator, and the invite grants at most manager.

### N4-02 (S3): a hung MongoDB holds requests for 45 s

- **Where:** `backend/src/config/index.js::connectDB` sets only `serverSelectionTimeoutMS: 3000`; `grep -rn "socketTimeoutMS\|maxTimeMS" backend/src` finds nothing.
- **Reproduce:** [repro/t10.mjs](round-4/repro/t10.mjs); `docker pause ai-crm-mongo-1` then request ([mongo-hung.txt](round-4/mongo-hung.txt)).
- **Observed:** first `GET /leads` → 503 `SERVICE_UNAVAILABLE` after **45,722 ms**; the next `POST /leads` and the login → 503 after 3,010 ms; `/health` → 200 throughout; recovery after `docker unpause` took 19 ms. The 503 is in the envelope, which is good; the first wait is the problem (the same family as R3-05, where the revocation reload has no timeout).
- **Impact:** during a hang every in-flight request holds a connection and a user's screen for most of a minute; `/health` stays green, so a liveness probe would not restart anything.
- **Smallest fix:** `socketTimeoutMS` (e.g. 15 s) on the client and `maxTimeMS` on reads; a timeout around the revocation reload.

### N4-03 (S3): no container hardening beyond a non-root user

- **Where:** [docker-compose.yml](../../../../docker-compose.yml) and [docker-compose.prod.yml](../../../../docker-compose.prod.yml): `grep -n "cap_drop\|no-new-privileges\|read_only\|security_opt"` → no match in either.
- **Impact:** `security.md` lists "a process escaping its container as root" as handled by non-root users alone; the production overlay is the file a reviewer would expect to carry `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]` and `read_only: true` with tmpfs.
- **Smallest fix:** add those three keys to the prod overlay for `api`, `worker`, `client`, `ai`; keep the check in `docker-smoke.sh`.

### N4-04 (S4) and N4-05 (S4)

- N4-04: [repro/t20.mjs](round-4/repro/t20.mjs) → [race-convert-vs-delete.txt](round-4/race-convert-vs-delete.txt): 50 runs of two parallel converts and one delete gave `400/400/200` 47 times and `400/201/200` 3 times; no double deal in any run (good), but the 47 answers say `ALREADY_CONVERTED` for a lead that was deleted unconverted. Sequentially the same call is a correct 404.
- N4-05: `GET /search?q=<100000 a's>` → 431 with an empty body (Node's header limit, before the envelope exists). Behind nginx this is nginx's own error page.

## 4. Earlier findings re-checked

### Round 3 (all open: no fix commit exists)

| id | Sev | Status | How I checked | Found |
|---|---|---|---|---|
| R3-01 invite outlives the admin | S2 | **Not fixed** | live: admin invites a manager, owner removes admin, `POST /auth/accept-invite` → 200 `manager`; the pending-invite list still holds it and has no inviter field ([removed-admin-invite-and-webhook.txt](round-4/removed-admin-invite-and-webhook.txt)) | independent |
| R3-02 cascade loses to a concurrent create | S2 | **Not fixed** | 50 iterations of parallel `DELETE /leads/:id`, `POST /notes`, `POST /activities`: all 50 gave 200/201/201 and all 50 left a stored note and a stored activity for a deleted lead ([race-delete-vs-note-activity.txt](round-4/race-delete-vs-note-activity.txt)). Sequentially the same note is a 400, so only the race is open. CLAUDE.md says deleting also deletes its notes and activities | independent |
| R3-03 import user checked once per job | S3 | **Not fixed** | code: `importWorkerService.js` checks the user before the batch loop only (`UserGone` thrown once); not run live | after reading |
| R3-04 revocation overwritten by an in-flight reload | S3 | **Not fixed** | code: `revocationService.js::reload` assigns `cache.ids = fresh`, the comment above says a noted revocation is kept; not run live (timing) | independent (noted while reading, rated S4) |
| R3-05 revocation reload has no timeout | S3 | **Not fixed, and measured** | the 45.7 s first request in N4-02 | independent |
| R3-06 any role reads admin audit entries | S3 | **Not fixed** | live: a plain member and a manager both get `member_invite: Invited <email> as admin` and `webhook_create` from `/notifications/activity-log`, while `/org/invites` is 403 for them ([repro/t14.mjs](round-4/repro/t14.mjs)) | independent |
| R3-07 coverage exactly at its gate | S3 | **Not fixed** | CI run 50781373243 `services` row: 98.65 lines against the gate 98.65 (statements 96.46, branches 88.66); `ci.md` still says the gate is "measured 99.65 minus 1" | independent |
| R3-08 mongo tools hash is trust-on-first-use | S3 | **Not re-verified** | needs network and a vendor page; not claimed | after reading |
| R3-09 mutation "not a CI gate" in CLAUDE.md §6 and ADR 0030 | S4 | **Not fixed** | CLAUDE.md §6 still says `npm run mutation` is "not a CI gate"; `testing.md` and the weekly job call it a gate | after reading |
| R3-10 joining leaves no audit entry | S4 | **Not fixed** | `authRecoveryService.js::acceptInvite` has no `logAdmin`/`logActivity` call | after reading |
| R3-11 hex-form mapped IPv6 share a bucket | S4 | **Not fixed** | code: `ipKey.js::throttleIpKey` matches only the dotted `::ffff:` form | after reading |
| R3-12 api image holds dev files | S4 | **Not fixed** | `ls /app/scripts` in the running api image lists `e2e-server.js`, `stryker-bridge.js`, `seed-demo.js`, `generate-openapi.js`, `check-ts-optin.js`; `/app` holds `Dockerfile` and `.env.example` | independent |
| R3-13 `after.md` stale | S4 | **Not fixed** | `after.md` is still "Status: draft", says 1651 backend / 1027 frontend / 52 e2e and "Fresh-session audit: pending"; today's runs: 1834, 1091, 52 | independent |
| R3-14 `classifyV6` misses `100::/64`, `2001:2::/48` | S4 | **Not re-run** | my 31-URL SSRF sweep did not include them | after reading |

### Rounds 1 and 2

I re-checked these by live request or by the run noted; "after reading" for all because I read the list second.

| id | Status | How |
|---|---|---|
| R1-01 confirm card shows the full note | fixed (as round 3) | not run live (fake provider makes no proposal); `agent.test.js` is in the green full run |
| R1-02 compose ports / JWT secret | fixed | `docker ps`: `127.0.0.1:8080->8080`, `127.0.0.1:5000->5000`, nothing else published |
| R1-03 writable `status` | fixed | not re-sent; `convert` race gave no double deal in 50 runs |
| R1-04 charset / encoding 500 | fixed | `charset=utf-16` → 400 envelope; no 500 in the 14 hostile inputs of [repro/t17.mjs](round-4/repro/t17.mjs) |
| R1-05, R1-06, R1-07 honesty items | R1-06 **regressed to a zero margin** (R3-07); R1-05 and R1-07 not re-checked line by line (I only saw `after.md` and `ci.md` go stale: R3-13) | `ci.md` and the CI evidence file |
| R1-08 reset token race | fixed by code (`findOneAndUpdate`); not run live (link is not printed on the stack) |
| R1-10 AI down | partly fixed, as before | live: chat answers 200 with an `error` frame, brief answers 503 `AI_UNAVAILABLE` in 192 ms ([ai-down.txt](round-4/ai-down.txt)) |
| R1-11 list and revoke invites | fixed, but see R3-01 | live: list → keys `id,email,role,expiresAt,createdAt`; parallel accept versus revoke, 50 runs: always `accept 400 / revoke 200` |
| R1-12, R2-05 IPv6 /64 | fixed | code of `throttleIpKey`; see R3-11 for the edge |
| R1-13, R1-14, R2-07 pins | fixed | all `FROM` and compose `image:` lines carry `@sha256:` (viewed) |
| R1-15 to R1-21 | fixed | R1-17: CSP in nginx and Caddy (docs); R1-18: not re-sent |
| R2-01 cascade | **partly fixed** | sequential: a note on a deleted lead is refused; the race is R3-02 |
| R2-02 removed member refused | **partly fixed** | live: removed admin's token → 401; side doors are N4-01 and R3-01 |
| R2-03 admin audit | fixed | live: invite, webhook create appear in the trail; who can read it is R3-06 |
| R2-04 `closes` | fixed | not re-run; `pipeline-closes.test.js` in the green run |
| R2-06 mutation floors | partly (R3-09) | docs disagree |
| R2-08 api image | fixed | no `tests/`, `reports/`, `.stryker-tmp`, and no vitest, stryker or eslint in `node_modules/.bin` (viewed) |
| R2-09 CLAUDE.md rule 5 | fixed | read |

## 5. Suspected, not reproduced

- **Hostile model output on the real provider.** The prompt-injection defences are proven on a fake or scripted model only; I had no key by rule.
- **The revocation overwrite (R3-04) as a live bug.** The code reads as a race, but the window is one read wide; I could not time it.
- **The convert-versus-delete 400s (N4-04)**: I did not find the cause (a write conflict mapped to `ALREADY_CONVERTED` is my guess). Only the answer's wrongness is certain.
- **A webhook delivery reaching a third party.** The delivery row was created after removal; I did not run a receiver, so actual egress is unproven (it is the relay's job and `webhook-relay.test.js` covers it).
- **Counter drift under a worse mix.** After 60 iterations of five racing calls per deal, the reconcile dry run said all 34 orgs match. A longer run might still find one.

## 6. Checked and found sound

| What I attacked | How | Result |
|---|---|---|
| Tenancy, every `:id` route | org B owner and org B manager sent 72 GET, PATCH, DELETE and action calls on org A's lead, company, contact, deal, note, activity, webhook, invite, team, template, member and chat thread ([repro/t9.mjs](round-4/repro/t9.mjs)) | all 404 (or 403 for a manager on admin-only routes: permission first, never a leak) |
| Tenancy, lists, search, exports, chat | org B read 19 list and report endpoints, 6 exports, and asked the chat about org A's titles | no org A text anywhere |
| Role table | compared `hasPermission` in backend and frontend over all 196 role x resource x action cells and against the `CLAUDE.md` §5 table | 0 differences, 0 mismatches |
| Invite accept race | 50 iterations x 4 parallel accepts of one token | exactly one 200 each time |
| Idempotency | 25 iterations x 4 parallel creates with one key (the other 25 were rate-limited); same key, other body; same key, other org | one deal each, same id; 422 `IDEMPOTENCY_KEY_REUSED`; independent per org |
| Stage counters under races | 60 iterations of five racing move, edit and delete calls per deal, then `reconcile-stage-totals.js` | "the stage counters of all 34 org(s) match their deals" |
| Refresh tokens | 6 parallel refreshes of one token, then replay after the 10 s grace | six 200s (the documented grace), then 401 and the family dead |
| SSRF at save | 31 URLs: decimal, octal and hex hosts, `127.1`, IPv4-mapped and NAT64 and 6to4 IPv6, `localhost.`, nip.io, the compose service names, userinfo | all refused except a public host on port 22 (accepted by design) |
| CSV export | 11 names starting `= + - @ \t \r` and quotes | formula prefixes neutralised |
| Hostile bodies | 49k-deep array, 20k-deep object, `__proto__`, `$ne` and `$gt` operators, bad cursor, huge limit, regex bomb, bad charset | 400, 413, 415 or harmless 201; no 500 |
| Failure modes | AI container stopped; worker killed with a job queued | brief 503 `AI_UNAVAILABLE` in 192 ms; chat `error` frame; queued job stayed `queued`, then `done` 2 s after the worker restarted |
| Network exposure | `docker ps` ports; calls from the api container to `ai` and `qdrant` | only 8080 and 5000 on loopback; the AI service's `/docs` is 404. (Base-file Qdrant and Mongo have no key or auth: documented as dev only) |
| Cookie flags | login `Set-Cookie` | `HttpOnly; SameSite=Strict; Path=/api/v1/auth`. `Secure` is absent only because the dev stack sets `NODE_ENV=development`; the prod overlay sets production and the code ties `secure` to it |
| Frontend | grep for `dangerouslySetInnerHTML`, `innerHTML`, `eval`, token storage | none; access token in memory; `localStorage` only for theme and sidebar |
| Image pins and users | read the three Dockerfiles; `id` in the api container | digests everywhere, uid 1000, 10001 and 101 |

## 7. Commands run and exit codes

| Command | Exit | Output |
|---|---|---|
| `git log --oneline -1`, `git status --short` | 0 | section 1 |
| `docker compose -f docker-compose.yml up -d --build` | 0 | [compose-up.txt](round-4/compose-up.txt); six services healthy |
| `npm run lint` (root) | 0 | [gate-lint.txt](round-4/gate-lint.txt) |
| `npm run typecheck` | 0 | [gate-typecheck.txt](round-4/gate-typecheck.txt) |
| `npm run format:check` | 0 | [gate-format-check.txt](round-4/gate-format-check.txt) |
| `npm run docs:check` | 0 | [gate-docs-check.txt](round-4/gate-docs-check.txt) |
| `npm run size:check` | 0 | "No file in backend/src or AI/app is over 300 lines." |
| `npm test` in `backend/` | 0 | 109 files, **1834 passed, 2 skipped** (1836); CI saw 1835 and 1 skipped; [test-backend.txt](round-4/test-backend.txt) |
| `npm test` in `frontend/` | 0 | 80 files, **1091 passed** |
| `pytest -q` in `AI/` | 0 | **321 passed, 1 skipped** |
| `npm run e2e` in `frontend/` | 0 | **52 passed** (2.8 min) |
| `node scripts/reconcile-stage-totals.js` in the api container | 0 | counters match |
| live probes (`repro/t*.mjs`) | n/a | outputs in `round-4/*.txt` and quoted above |
| `docker compose -f docker-compose.yml down -v`, then `docker ps -a` | 0 | no container, no `crm` volume left |

The two skipped backend tests are `ai-jobs.test.js` and `backup.test.js`.

## 8. What I could not verify, and why

- **A real model** (Groq or Ollama): no key, by rule. Provider behaviour, injection against a real model and the fallback were read, not run.
- **CI, Security, Pages and the weekly mutation runs:** I did not log in to GitHub; I used the saved CI coverage file and the run ids the docs quote. Pinned actions and `permissions:` were not re-checked beyond the docs.
- **Production overlay, Caddy, backups and the restore drill:** read only; not started (the rules say the base file only).
- **Email with a real SMTP provider, and email verification races:** the stack runs with `EMAIL_ENABLED=false`; the mail overlay was not run.
- **Visual regression, Ladle, the demo build, DEMO_MODE guards:** Linux-only or not enabled locally.
- **`docker scan` / Trivy image contents:** no scanner run; I listed image files by hand.
- **A 50-iteration run of every race the brief names:** done for delete versus create, convert versus delete, invite accept (alone and versus revoke), idempotency and move versus delete. Not done: reset token versus refresh, invite accept versus member removal (an invited person has no user to remove until accepted, so the order is moot), `webhook` delivery lease races.
- **The `/api` rate limit** (100 a minute per user) halved some loops; those are reported as 429s in the counts, never counted as passes.

## 9. Would I put my name on this repository's claims?

Mostly, and I would say so in writing: the numbers hold (1834 + 1091 + 321 + 52 tests green in my own run, gates clean, permission table identical in both copies, 31 SSRF attempts and 72 cross-tenant calls refused), the tenancy and idempotency work is the best part, and the known-issues file is honest. I would not sign two sentences: "a removed member is refused at once", because what they created (a webhook, a pending invite) keeps working and one still delivers events to them, and "deleting a record also deletes its notes and activities", because a note created during the delete survived 50 of 50 times. Both were named in round 3 and are untouched at the commit I audited. The three things I would fix first: (1) on removal or demotion, delete or disable what the person created in the same transaction (store `createdBy` on invites and webhooks), and revoke the token on a role change too (N4-01, R3-01); (2) make the delete cascade race-proof: delete the parent first and have a note or activity create re-check its parent inside its own transaction after taking a write on it, or sweep orphans (R3-02); (3) add `socketTimeoutMS` and `maxTimeMS` and a timeout on the revocation reload, then raise the coverage margin above zero and correct `ci.md`, `after.md` and the "not a CI gate" lines (N4-02, R3-05, R3-07, R3-09, R3-13).

## Counts

- **New in round 4:** S0 0, S1 0, S2 1 (N4-01), S3 2 (N4-02, N4-03), S4 2 (N4-04, N4-05).
- **Open at the audited commit, all rounds:** S0 0, S1 0, **S2 3** (R3-01, R3-02, N4-01), S3 8 (R3-03, R3-04, R3-05, R3-06, R3-07, R3-08, N4-02, N4-03), S4 8 (R3-09 to R3-14, N4-04, N4-05).
- Rounds 1 and 2: nothing open beyond the items carried above, except R1-10 (chat "AI down" is a 200 plus an `error` frame), which round 2 accepted as by design and which I did not count.

**NOT CLEAN** (three S2 open).
