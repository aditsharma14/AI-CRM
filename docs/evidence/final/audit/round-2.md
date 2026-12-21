# Audit round 2 (N = 2)

Fresh-eyes adversarial audit, 2026-12-21, of `main` at `0c4974b` (working tree clean apart from the owner's untracked
`hiring-evaluation.md`, which was not opened). Read-only on the repository: the only file written is this one. Every
reproduction is a throwaway script in a scratchpad outside the repository (described under each finding so it can be
rebuilt) run against the base compose stack (`docker compose -f docker-compose.yml -p auditr2 up -d --build`, fake AI
provider, no real key). As the prompt requires, my own pass came first; `round-1.md` and `round-1-fixes.md` were read
afterwards, then every round-1 finding was re-checked.

## Verdict

- **SDE-1 / SDE-2: yes.** Tenancy, ownership, the SSRF guard, the agent's confirm path and the auth flows held against every attempt. 16 of 21 round-1 findings are fixed and 5 partly (only R1-07 is still at S2), with no regressions. The new S2s are lifecycle gaps (what a delete, a removal and an admin action leave behind), not broken scoping.
- **SDE-3 / Senior: not yet, but close.** The core is hardened. The edges a senior reviewer probes after the happy path are not: a deleted lead's notes stay and the chat still cites them, a removed member keeps write and export access for up to 15 minutes and then shows up in the audit trail as `null`, and no admin action (webhooks, roles, removals, pipeline) is audited, so an admin can stream every CRM event out and delete the trail.
- **AI roles: yes, with R2-01 fixed.** The org filter, the re-validation and the confirm card (R1-01, now built from the stored arguments) hold, and the eval numbers match the saved results. R2-01 means "delete" does not remove a record's notes from retrieval, so deleted data still reaches the model (and Groq, when it is the provider).

No S0 or S1 found. **Three new S2s (R2-01 to R2-03) and one round-1 S2 still partly open (R1-07, the `known-issues.md` half), so round 2 is not clean.**

## Findings

| Id | Sev | Area | Title |
|---|---|---|---|
| R2-01 | S2 | Data / AI | Deleting a lead (or deal, contact, company) leaves its notes and activities: they are still listed and the chat still retrieves and cites them |
| R2-02 | S2 | Auth | A removed member keeps read, write and export access for up to 15 minutes, and everything they did is then attributed to `null` in the audit trail |
| R2-03 | S2 | Repudiation | No admin action is audited (webhook create, update, delete and rotate; invite; role change; removal; pipeline; org profile), and deleting a webhook deletes its delivery history |
| R1-07 (still open) | S2 | Honesty | `known-issues.md` still lists as open "the chat has no UI or demo handler" and the `new: true` warning, both named in round 1, plus a chat-quality entry that the saved HF eval contradicts |
| R2-04 | S3 | Data integrity | Moving the "won" flag to another stage leaves the old stage's deals `won` in a stage that no longer closes; reports still count them |
| R2-05 | S3 | Limits | R1-12 was fixed for the login throttle only: the `/api` limiter and the mail limits still count an IPv6 visitor per exact address |
| R2-06 | S3 | Tests / honesty | `membership.js` is at 89.74% mutation with no per-file floor, against the R1-16 rule; the floors have never run in CI; `testing.md` calls mutation both "never a CI gate" and a weekly gate |
| R2-07 | S3 | Supply chain | R1-13 pinned Dockerfiles and compose only: workflows still run images by tag (`node:24-alpine` on the production VM with `--network host`, gitleaks with the repo mounted), and the weekly job pipes an unverified tarball into `tar` |
| R2-08 | S4 | Ops | The api/worker image ships `.stryker-tmp/`, `reports/` (4.9 MB mutation report) and `tests/`; R1-20 fixed only the AI image and only that image is checked |
| R2-09 | S4 | Docs | `CLAUDE.md` §7 rule 5 says the dev-only token logs are removed "once email exists"; email exists (ADR 0035) and the logs remain |

## Details (S2 and S3)

### R2-01 (S2): a deleted record's notes and activities survive, and the chat still cites them

- **Wrong:** `backend/src/services/leadsService.js::remove` deletes the lead, its AI briefs, its index entry and its jobs, but not the notes (`Note.entityId`) or activities (`Activity.linkedTo.entityId`) attached to it. `backend/src/services/crudService.js::createCrudService` `remove` (deals, contacts, companies) has no cascade either. The notes keep their own search-index entries (`notesService.js::crud`, `indexAs: 'note'`), so retrieval still finds them. Nothing in `docs/` says a delete leaves these behind.
- **Reproduce** (`probe3.mjs`): register an org, `POST /leads {name:"Zanzibar Holdings <tag>"}`, then `POST /notes {entityType:"lead", entityId, body:"Zanzibar private pricing note <tag>"}`, then `POST /activities {type:"task", linkedTo:{entityType:"lead", entityId}}`. Wait 4 s for the worker, `DELETE /leads/:id` (200), wait 4 s again. Observed:
  ```
  GET deleted lead 404
  notes still attached to the deleted lead: 200 1 [ 'Zanzibar private pricing note mxwt4us0' ]
  activities still linked to the deleted lead: 200 1
  chat 200 citations frame: data: {"citations":[{"n":1,"recordType":"note","recordId":"6b28b2a0…","title":"Note: Zanzibar private pricing note mxwt4us0"}]}
  ```
- **Impact:** a user who deletes a lead (an erasure request, a wrong import, a customer who left) believes its data is gone. The notes stay readable by everyone in the org, the chat keeps answering from them, and with `AI_PROVIDER=groq` they keep leaving the deployment. That contradicts the DPDP guidance in `docs/security.md` ("Hosted model: data flow"). There are also orphan rows that no UI reaches except by id.
- **Smallest fix:** in each record's `remove` transaction, delete (or tombstone) the notes and activities that point at it and queue an index delete for each. One test per resource type: after the delete, `GET /notes?entityId=` and `GET /activities?entityId=` are empty and the chat does not cite the note.

### R2-02 (S2): member removal takes up to 15 minutes, and the removed member's audit entries lose their author

- **Wrong:** `backend/src/services/orgAdminService.js::removeMember` hard-deletes the user. `backend/src/middleware/auth.js::auth` is stateless by design ("No DB lookup"), so the removed member's access token keeps working until it expires (15 minutes) with their old role. After that, `notificationsService.js::activityLog` populates `userId` with `scopedPopulate` against a user that no longer exists, so every entry they ever made shows `userId: null`. The docs name this window only for role changes (`CLAUDE.md` §5 "Auth", `security.md` Gaps 4) and password resets (`known-issues.md`), not for removal.
- **Reproduce** (`probe6.mjs`, and `probe1.mjs` part 2): the owner creates 3 leads with emails, invites a member, the member accepts (the access token is kept), then the owner calls `DELETE /org/members/:id`. Observed:
  ```
  remove member: 200
  members after removal: Owner
  removed member GET /exports/leads: 200 rows: 3 has emails: true
  audit trail top entry: {"action":"export","message":"Exported 3 leads to CSV","user":null}
  removed member POST /leads 201 {… "ownerId":"6b28b2216d3e19a55f66e868" …}     (probe1: a write after removal, owned by a user who no longer exists)
  ```
- **Impact:** removing a departing salesperson is the moment their access matters most. For up to 15 minutes they can export every lead and contact with emails and phones (`/exports`), write records, or use the chat. The audit trail then cannot say who did it, and the records they create belong to an owner id that resolves to nobody.
- **Smallest fix:** make removal effective immediately for the expensive paths, without a lookup per request. For example, a short-lived revocation entry for the removed user id (TTL = access-token TTL), checked by `auth` or at least by writes, exports and the chat. Keep removed users as deactivated rows (or store the actor's name on the log entry) so attribution survives. Document the window that remains. Test: after `DELETE /org/members/:id`, the member's token gets 401 on `/exports/leads` and `POST /leads`, and the activity log still names them.

### R2-03 (S2): admin actions leave no audit entry, and a webhook's deletion erases its deliveries

- **Wrong:** none of these write to the activity log: `webhookService.js` create, update, delete and rotate; `orgAdminService.js::inviteMember`, `updateMemberRole` and `removeMember`; teams; `orgSettingsService.js::updatePipelineStages`; `updateOrgProfile`. Only `inviteAdminService.js` (revoke) does, so revoking an invite is audited and creating one is not. `models/Logs.js` already has `'webhook'` in its `entityType` enum. `webhookService.js::remove` also runs `WebhookDelivery.deleteMany` for the endpoint. `notificationsService.js::activityLog` is documented as "the org's audit trail".
- **Reproduce** (`probe1.mjs` part 1): as a new org's owner, `POST /integrations/webhooks {url:"https://example.com/nimbus-audit", events:["*"]}` (201), `POST /org/members/invite` (201), accept it, `PATCH /org/members/:id/role {role:"manager"}` (200), `DELETE /integrations/webhooks/:id` (200). Observed: `activity-log entries before 0 after 0`, `entries: []`.
- **Impact:** an owner or admin (or anyone holding their stolen token for 15 minutes) can add a `*` webhook to an external URL, receive every lead, deal and contact event with full payloads, and delete the endpoint. That removes the delivery log too, and leaves no trace in the product. Role grants and removals are equally invisible, so "who made X an admin?" has no answer. STRIDE "Repudiation" in `security.md` covers CRM mutations only and does not list this as a gap.
- **Smallest fix:** log every admin mutation through `activityLogService` in the same write (entity `webhook`, `member`, `pipeline`, `org`), with the URL host for webhooks and the old and new role for members. Keep delivery history (or at least a tombstone) after an endpoint is deleted. Test: each admin route adds exactly one entry with the actor.

### R1-07, still open (S2): stale "open" entries in `known-issues.md`

- **Wrong:** the "Open findings" section of `docs/known-issues.md` still says:
  - "The chat has no UI or demo handler yet (phase 5), and its route is not in `contracts/`". But `frontend/src/features/chat/ChatPage.jsx`, `frontend/src/demo/chat.js` and `contracts/chat-stream.json` all exist, and `CLAUDE.md` §9 names the `/chat` page.
  - "Mongoose warns that `new: true` is deprecated". The same file's Resolved table (2026-12-13) says it was fixed, and `backend/tests/static-rules.test.js` forbids it.
  - "Chat quality is measured only on the fake provider … The Ollama embedder and the cross-encoder were not run on the golden set here". But `docs/ai.md` and `AI/evals/results/2026-12-19-rag-hf-bge-small-minilm.json` report the cross-encoder run (MRR 1.0; 3 of 4 near-miss questions refused at 0.72).

  Round 1 named the first two. The R1-07 fix (`round-1-fixes.md`, "closed gaps moved to Resolved") brought `security.md` up to date but missed these.
- **Reproduce:** `grep -n "has no UI\|new: true\|Chat quality is measured only" docs/known-issues.md` shows lines 77, 127 to 129 and 165 (`new: true` appears both as open and as resolved).
- **Impact:** the file a reviewer reads to judge candour lists fixed work as broken next to the same item marked fixed. That is the kind of claim the evidence contradicts (S2 by this audit's scale).
- **Smallest fix:** move the three entries to Resolved with their dates, and give `docs:check` a rule that an item cannot be both open and resolved.

### R2-04 (S3): moving the won flag leaves deals "won" in an open stage

- **Wrong:** `orgSettingsService.js::updatePipelineStages` refuses to remove a stage that holds deals (409 `STAGE_IN_USE`), but lets a stage that holds deals stop closing. The deals keep `status: 'won'` and `closedAt` in a stage whose `closes` is now null. `insightsService.js::dashboardReports` counts by `status`.
- **Reproduce** (`probe1.mjs` part 3): `POST /deals {stageKey:"won", value:1000}` (status `won`), then `PATCH /org/pipeline-stages` with `closes:"won"` moved from `won` to `new` (200). Observed: `deal after swap: stage won status won closedAt 2026-12-21T04:59:13Z`, `reports: {… "winRate":1,"won":1,"lost":0}`, board column `won:1`.
- **Impact:** won and lost totals and the win rate disagree with the pipeline the admin configured, until each deal is moved by hand. It is limited to admins and has a workaround.
- **Smallest fix:** treat a change of `closes` on a non-empty stage like a removal (409 with the counts), or reopen and close its deals in the same transaction. Test both directions.

### R2-05 (S3): the R1-12 fix stopped at the login throttle

- **Wrong:** `utils/ipKey.js::throttleIpKey` (the /64 key) is used only by `loginThrottleService.js`. `middleware/rateLimit.js::visitor` keys a guest as `` `ip:${req.ip}` ``, and `mailThrottleService.js::reserveResend` and `reserveVerify` key `mail-resend-ip:${ip}` and `mail-verify-ip:${ip}` by the exact address.
- **Reproduce** (code and input, as the prompt allows): one IPv6 host that rotates through its /64 (`2001:db8::1`, `2001:db8::2`, …) gets a new `/api` bucket (100 a minute), a new resend bucket (20) and a new verify bucket (30) per address. The quoted lines above are the whole key. Registration has no other per-IP limit (`security.md` Gaps 2), so it is unbounded from one /64. Not run against the stack: compose's nginx sets the forwarded address from the TCP peer, so a /64 cannot be simulated locally.
- **Impact:** the unauthenticated limits that the docs present as the DoS and abuse control (`security.md` "Request floods") do not hold for IPv6 clients. The login throttle does.
- **Smallest fix:** use `throttleIpKey(req.ip)` for the guest key in `rateLimit.js` and for the mail limits; extend `ip-key` and `rate-limit` tests with two addresses in one /64.

### R2-06 (S3): the mutation floors do not cover all sub-90 files and have not run yet

- **Wrong:** `docs/testing.md` says a target that cannot reach 90 "has a floor at its measured score" in `scripts/ci/mutation-floors.json`. `policies/membership.js`, the member-management policy, is at 89.74% (`docs/evidence/mutation/round1-r16-scores.txt`) and has no floor. Its 4 survivors can rise without any check. The floors check (`npm run mutation:floors`) was added in `0c4974b`, and the only weekly run (`50628307133`, at `49a3161`) predates it, so it has never run in CI. `docs/testing.md` also contradicts itself: the tools table says mutation is "never a CI gate", and the section below says the weekly job "fails below a total score of 90" (the `backend/stryker.config.mjs` header also says "never a CI gate").
- **Reproduce:** `cat scripts/ci/mutation-floors.json` lists only `agentProposalView`, `authRecoveryService` and `leadsService`; `round1-r16-scores.txt` part 2 shows `membership.js | 89.74`. `gh run list` shows no weekly run after `0c4974b`.
- **Impact:** the gate that R1-16 relies on leaves out one of the two policy files that decide who may change whom.
- **Smallest fix:** add `src/policies/membership.js: 89.7` to the floors (or kill its survivors), run the weekly workflow once by hand and save the result, and make the two `testing.md` statements agree.

### R2-07 (S3): unpinned images and an unverified download in the workflows

- **Wrong:** R1-13 (`supply-chain.test.mjs`) checks Dockerfiles and compose files only. Still by tag: `.github/workflows/deploy-ssh.yml` runs `docker run --rm --network host -v "$PWD/scripts:/s:ro" node:24-alpine …` **on the production VM**; `security.yml` runs `ghcr.io/gitleaks/gitleaks:v8.30.1` with the repository mounted; `ci.yml` uses `prom/prometheus:v3.1.0` and `container: mcr.microsoft.com/playwright:v1.65.1-noble` (also `visual-baselines.yml`). `weekly.yml` `backup-roundtrip` runs `curl -fsSL https://fastdl.mongodb.org/…tgz | tar xz` with no checksum.
- **Reproduce:** `grep -rn "docker run\|container:" .github/workflows | grep -v sha256` lists the five lines above; `grep -n curl .github/workflows/weekly.yml` shows the download.
- **Impact:** a re-pushed tag runs on the production host with host networking at every deploy; the gitleaks image sees the whole history. It is low likelihood, but it is the exact gap R1-13 was meant to close, and the docs say every base image is pinned.
- **Smallest fix:** pin these by digest (keep the tag in a comment, as the Dockerfiles do), verify the tools tarball's SHA-256, and extend `supply-chain.test.mjs` to workflow `docker run` and `container:` lines.

## Round 1 re-checked

| Id | Sev (r1) | Status | How it was checked |
|---|---|---|---|
| R1-01 | S1 | **Fixed** | `agentProposalView.js::proposalDetails` builds the card from the stored `args` (full note body, activity title, due date, stage); `agentService.js` emits the `proposal` frame from the stored row; `agent.test.js` and `agent-proposal-view.test.js` pass in the full run |
| R1-02 | S2 | **Fixed** | ports are `127.0.0.1:5000` and `127.0.0.1:8080` (`docker compose ps`); a token signed with the old `dev-only-compose-secret-change-me` → 401, `alg: none` → 401 (`probe4.mjs`) |
| R1-03 | S2 | **Fixed** | `PATCH {status:"converted"}` and `POST` with it → 400; after convert, `PATCH {status:"new"}` → 400 `ALREADY_CONVERTED`, second convert → 400 (`probe4.mjs`) |
| R1-04 | S2 | **Fixed** | `charset=bogus` → 415, `Content-Encoding: xyz` → 415, corrupt `br` and `gzip` bodies → 400, all unauthenticated (`probe4.mjs`) |
| R1-05 | S2 | **Fixed** | `readme.md` now describes direct pushes to `main` with local checks first, as `CLAUDE.md` §8 does |
| R1-06 | S2 | **Fixed** | badges 98.73 / 88.37 match the saved file; CI on `0c4974b` (run `50635918992`) measured `services` 98.74 lines / 88.64 branches, so the badge is current and slightly conservative |
| R1-07 | S2 | **Partly fixed (S2 still open)** | `security.md` is current (Gaps lists only open items with a "closed since" note; the SSRF figure is 90.61). `known-issues.md` still has "the chat has no UI" and `new: true` in its open list (details above) |
| R1-08 | S3 | **Fixed** | `authRecoveryService.js::resetPassword` is one conditional `findOneAndUpdate` that sets the password and unsets the token; `reset-token-race.test.js` passes in the full run |
| R1-09 | S3 | **Fixed** | `telemetry-sanitize.test.js` and `telemetry-process.test.js` pass in the full run (no flake in this run) |
| R1-10 | S3 | **Partly fixed (by design)** | with the AI container stopped, `POST /ai/chat` still answers `200` with `event: thread`, `event: error` `AI_UNAVAILABLE` (`probe7.mjs`). An alert on `chat_answers_total{status="error"}` now exists (`observability/prometheus/rules.yml`), and the route comment is corrected |
| R1-11 | S3 | **Fixed** | `GET /org/invites` lists `id,email,role,expiresAt,createdAt` (no token); `DELETE` → 200; accepting the revoked invite → 400 `INVALID_INVITE` (`probe4.mjs`) |
| R1-12 | S3 | **Partly fixed** | login throttle keys IPv6 by /64 (`ipKey.js::throttleIpKey`); the `/api` limiter and mail limits do not (R2-05) |
| R1-13 | S3 | **Partly fixed** | Dockerfiles and compose pinned by digest, `ci.yml` has `permissions: contents: read`; workflow images and a download are not (R2-07) |
| R1-14 | S3 | **Fixed** | `deploy-ssh.yml` requires `event == 'push'`, `head_branch == 'main'` and `head_repository.full_name == github.repository` |
| R1-15 | S3 | **Fixed** | `npm run any:check`: 32 in 19 files, equal to the baseline; the rule is reworded as a ratchet |
| R1-16 | S3 | **Partly fixed** | the three services are now targets (84.9 / 89.5 / 100) with floors; `membership.js` (89.74) has none and the floors have not run in CI (R2-06) |
| R1-17 | S3 | **Fixed** | `GET /` on :8080 sends `default-src 'self'; script-src 'self'; … object-src 'none'; … frame-ancestors 'none'` |
| R1-18 | S4 | **Fixed** | 90,000-character lead `name` and `orgName` → 400 (`<=200 characters`) |
| R1-19 | S4 | **Fixed** (by test) | `demo-guards.test.js` "the profile: name and avatar …" passes; the compose stack is not in demo mode, so it was not exercised live |
| R1-20 | S4 | **Fixed for the AI image** | `ls -A /app` in the running AI container: no `.coverage`, `.hypothesis`, `notebooks` or `.env*`. The same class remains in the api/worker image (R2-08) |
| R1-21 | S4 | **Fixed** | `resetPassword` returns `emailVerified` and a message saying how to get a new link; `email-verification.test.js` passes |

**Regressions:** none found.

Round 1's "suspected" items I also found: the `64:ff9b:1::/48` and `::ffff:0:0/96` SSRF gap (below; I confirmed the guard accepts both at save time). Round 1's "account pre-hijack with email on" I also noticed in code (`authService.js::registerOrg`, `knownAddress`) but did not run end to end either.

## Suspected, not reproduced

- **SSRF, two rare IPv6 prefixes.** `utils/ssrf.js::classifyV6` has no rule for `64:ff9b:1::/48` (RFC 8215 local-use NAT64) or `::ffff:0:0/96` (SIIT). Reproduced: `POST /integrations/webhooks {url:"http://[64:ff9b:1::a9fe:a9fe]/"}` and `{url:"http://[::ffff:0:7f00:1]/"}` both → 201 (`probe2.mjs`). Not reproduced: reaching an internal address through them, which needs a host with NAT64 or SIIT routing. Same item as round 1's suspected list; still open.
- **An import runs with the role captured at upload.** `importWorkerService.js::runJob` builds the actor from `job.role` and `job.userId`. A member removed or demoted after `apply` still has every remaining batch written as them, with no time bound. Read in code only.
- **Account pre-hijack with email on** (round 1's item): an unverified registration of a victim's address blocks their own registration until they use "forgot password". Not run (the mail overlay was not started).

## Checked and found sound

- **Tenancy:** `crudService.js` list, get, update and remove all carry `orgId`; `scopedPopulate` on every populate; `assertReferencesInOrg` for note `entityId`; `insightsService.js::search` (`$text` and escaped `$regex`, both org-scoped); agent read tools resolve only refs the user's own results produced; `agentActionQueries.js::actionsByIds` and the confirm claim are scoped by `orgId` and `userId`; `aiBriefService` job lookups and the brief cache are keyed by org; notifications by `{orgId, userId}`; idempotency records by `{orgId, userId, key}`; webhook fan-out (`webhookRelayService.js`) loads endpoints by the event's `orgId`, and delivery reloads the endpoint with it; Qdrant `AI/app/rag/store.py::_org_filter` plus the post-filter.
- **Permissions:** the backend and frontend `hasPermission` agree on all 80 role × resource × action combinations (script over both modules); member delete → no `crm:delete`; integrations routes are behind `integrations:manage` at `router.use`.
- **Auth:** `alg: none` and wrong-secret tokens → 401; claims guard in `auth`; refresh rotation atomic with family revoke; reset and verify single-use and atomic; invite accept is a conditional `$pull` in a transaction; login keys and emails are lowercased by the shared `email` fragment, so case variants do not split throttle counters.
- **SSRF at save time** (`probe2.mjs`, all 400 `UNSAFE_URL`): `127.1`, `0x7f000001`, `2130706433`, `[::ffff:127.0.0.1]`, `[::ffff:7f00:1]`, `[::ffff:a9fe:a9fe]`, `169.254.169.254.nip.io`, `localtest.me`, `api:5000`, `mongo:27017`, userinfo `@127.0.0.1`, `[fd00::1]`, `[64:ff9b::a9fe:a9fe]`, `[2002:7f00:1::]`, `0`, `[::]`, `file:` and `gopher:`.
- **Input:** malformed JSON → 400; a 5,000-deep nested array in an unknown field and a `__proto__`/`constructor` body → 201 with the extras stripped (no pollution, no 500); an operator object as a string field → 400; search `q` of 3,489 characters answers in 19 ms, and nginx refuses 7 KB URLs with 414.
- **Frontend:** no `dangerouslySetInnerHTML` or markdown renderer; chat citations go through router `Link`; the avatar is rendered only as initials (`AppLayout.jsx` passes `decorative`).
- **Containers:** api and worker run as uid 1000, client 101, AI 10001; none has `npm`, `npx` or `pip`; no `.env` (only `.env.example`) in the api image; `/metrics` → 404 through nginx; `/api/*` → `Cache-Control: no-store`, no `X-Powered-By`.
- **CSV:** export prefixes `= + - @` tab and CR cells; import is insert-only, cannot set owner or org, and each batch is one transaction with the lease check inside it (a lost lease rolls the batch back).
- **Honesty:** README badges against CI run `50635918992`; `docs/ai.md` Groq and RAG figures against `AI/evals/results/2026-12-19-*` (recall@5 1.0 and MRR 0.943 for the fake set, 1.0 and 1.0 for the HF set, 19/20 briefs, injection 5/7); the weekly backup round trip really runs 6 tests with the real tools (run `50628307133`).
- **Gates:** the two skips in the backend run are the Windows SIGTERM case (runs on Linux CI) and the backup round trip without local tools (runs weekly).

## Commands and exit codes

| Command | Exit |
|---|---|
| `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run docs:check`, `npm run size:check`, `npm run any:check` (root) | 0, 0, 0, 0, 0, 0 |
| `npx vitest run --reporter=dot` (backend, full) | 0: 102 files, 1775 passed, 2 skipped (674 s) |
| `npx vitest run --reporter=dot` (frontend) | 0: 80 files, 1091 passed |
| `.venv/Scripts/python -m pytest -q -p no:cacheprovider` (AI) | 0: 321 passed, 1 skipped |
| `npm run e2e` (frontend) | 0: 52 passed (3.4 min) |
| `docker compose -f docker-compose.yml -p auditr2 up -d --build` | 0 (six services healthy) |
| `node probe1.mjs` (audit trail, removed member, won flag) | 1 on the first try (my script called `/auth/register`; the route is `/auth/register-org`), then 0 |
| `node probe2.mjs` (headers, envelope, SSRF forms), `node probe3.mjs` (delete leaves notes), `node probe4.mjs` (round-1 re-checks), `node probe5.mjs` (search length), `node probe6.mjs` (removed member export) | 0 each |
| `docker stop auditr2-ai-1; node probe7.mjs; docker start auditr2-ai-1` (R1-10) | 0 |
| `docker exec` listings of `/app` and of `npm`/`pip`/uid in each container | 0 |
| `gh run list`, `gh run view 50635918992 --log`, `gh run view 50628307133 --log` | 0 |
| `node` comparison of backend and frontend `hasPermission` | 0 (80 checks, 0 differences) |
| `docker compose -p auditr2 down -v` | 0 (no `auditr2` container or volume left: `docker ps -a`, `docker volume ls`) |

## Not verified, and why

- **Groq and Ollama behaviour** (prompt injection against a real model, the fallback): no paid or keyed calls by rule, and no local Ollama run; the fake provider proves only plumbing. The saved eval files were checked instead.
- **Demo mode** (R1-19 live): the base stack is not in demo mode; checked through its test.
- **Email flows live** (verification, resend cooldown, pre-hijack): the Mailpit overlay was not started; checked in code and through `email-verification.test.js`.
- **Mutation scores:** not re-run (about 30 minutes); the saved `round1-r16-scores.txt` was read instead.
- **IPv6 /64 rotation (R2-05)** against the stack: nginx forwards the TCP peer's address, so it cannot be simulated locally; reported from code.
- **The production overlay, Caddy and the backup drill on a VM:** no deploy by rule.
