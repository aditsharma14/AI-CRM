# Security model

Threats to Nimbus CRM by STRIDE category, the mitigation in the code, and the test or CI job that proves it. A row
without a test or job says so under [Gaps](#gaps); nothing here is claimed on trust. Architecture:
[CLAUDE.md](../CLAUDE.md#1-architecture). Authorization rules: [§4 tenancy](../CLAUDE.md#4-tenancy) and [§5 permissions](../CLAUDE.md#5-permissions).

## Trust boundaries

| Boundary | Crossing | Control |
|---|---|---|
| Internet → nginx (`client`, uid 101, :8080) | Browser requests | Same-origin only; nginx proxies `/api` and nothing else |
| nginx → API (`api`, uid 1000, :5000) | `/api/v1/*` | JWT, permission, validation, org scope ([auth.js](../backend/src/middleware/auth.js), [guards.js](../backend/src/middleware/guards.js)) |
| API / worker → AI service (`ai`, uid 10001, no host port) | `X-Internal-Token` | Shared token, minimal bundle, answer re-validated by Express; the API streams the chat ([ADR 0018](adr/0018-chat-streams-from-express-to-the-ai-service.md)) |
| AI service → Qdrant (no host port) | Vector store client | Every search and delete built with the org filter in one module ([ADR 0016](adr/0016-qdrant-search-index-with-mandatory-org-filter.md)); in production also an API key on every call, and Qdrant runs unprivileged ([ADR 0031](adr/0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md)) |
| API / worker → MongoDB (no host port in the base compose file) | Driver | Every query scoped by `orgId` |
| Dev host → MongoDB | `docker-compose.override.yml`, 127.0.0.1 only | Dev only: a deployment uses the production overlay, not the base file |
| Network → the dev stack's client and api | The base `docker-compose.yml` publishes `:8080` and `:5000` on 127.0.0.1 only | Proven by [config-secrets.test.js](../backend/tests/config-secrets.test.js) ("publish the client and the api on the loopback interface only") |

## STRIDE

| | Threat | Mitigation | Proof |
|---|---|---|---|
| **S**poofing | Guessing or stuffing passwords | Three-counter login throttle in MongoDB (5 per account+IP, 20 per account, 50 per IP, 15 min), keyed by `LOGIN_THROTTLE_KEY` | [login-throttle.test.js](../backend/tests/login-throttle.test.js), [config-secrets.test.js](../backend/tests/config-secrets.test.js) (production refuses a missing, short, placeholder or JWT-equal key) |
| | Finding which emails exist | Same 401 for unknown and wrong; one dummy bcrypt compare for unknown emails | [login-timing.test.js](../backend/tests/login-timing.test.js), [login-hashing.test.js](../backend/tests/login-hashing.test.js) |
| | Forged or weak access tokens | Verified JWT. Outside tests the api refuses a short (under 32 characters) or published `JWT_ACCESS_SECRET` ([jwtSecret.js](../backend/src/config/jwtSecret.js)); development with none set generates a random one per start, and the base compose file publishes no secret | [config-secrets.test.js](../backend/tests/config-secrets.test.js), [auth.test.js](../backend/tests/auth.test.js) |
| | Stolen refresh token replayed | Hashed, rotated, family revoked on reuse past a 10 s grace; httpOnly, Secure, SameSite=strict, path-scoped cookie | [refresh-reuse.test.js](../backend/tests/refresh-reuse.test.js), [production-settings.test.js](../backend/tests/production-settings.test.js) |
| | A caller posing as the API to the AI service | `X-Internal-Token`, 401 without it; the service refuses to start without a real token | `test_lead_brief.py`, `test_app.py` in [AI/tests/](../AI/tests/) |
| | Test control port (plants tokens) reachable in production | `e2e-server.js` refuses to start in production | [e2e-server-guard.test.js](../backend/tests/e2e-server-guard.test.js) |
| **T**ampering | Writing another tenant's or user's records; mass assignment (`orgId`, owner fields) | `orgId` from the token only; ownership and membership policies; body `orgId` stripped | [ownership.matrix.test.js](../backend/tests/ownership.matrix.test.js), [mass-assignment.test.js](../backend/tests/mass-assignment.test.js), [membership.unit.test.js](../backend/tests/membership.unit.test.js), [cross-org.test.js](../backend/tests/cross-org.test.js) |
| | References pointing into another org | `assertReferencesInOrg`, `scopedPopulate` | [cross-org-refs.test.js](../backend/tests/cross-org-refs.test.js), [cross-org-populate.test.js](../backend/tests/cross-org-populate.test.js), [references.unit.test.js](../backend/tests/references.unit.test.js) |
| | Lost updates, double submits | Atomic single-document writes; `Idempotency-Key` | [deal-move-race.test.js](../backend/tests/deal-move-race.test.js), [idempotency.test.js](../backend/tests/idempotency.test.js) |
| | Poisoned prompt data | AI input is data, output re-validated; injection defences | `test_lead_brief.py`, [ai-brief.test.js](../backend/tests/ai-brief.test.js) |
| | Instructions hidden in a CRM record steer the chat (prompt injection) | Records go in delimiters with a per-request random tag and neutralised angle brackets, the prompt marks them as data, links absent from the sources are dropped as the answer streams, a citation counts only if it was retrieved ([ADR 0017](adr/0017-hybrid-retrieval-with-rerank-and-a-pinned-threshold.md)) | [test_rag.py](../AI/tests/test_rag.py): delimiters, forged delimiter, an obedient model |
| | A stale index overwrites a newer record | Versioned upserts under a lock per record; jobs carry no text | [rag-index.test.js](../backend/tests/rag-index.test.js) |
| | Vulnerable or tampered dependencies and images | Weekly and per-push audits, image scans, CodeQL | CI job `Security` ([security.yml](../.github/workflows/security.yml)): `audit`, `trivy`, `codeql` |
| **R**epudiation | A write with no record of who did it | Every CRM mutation, and every admin action (webhook create, update, rotate, redeliver, purge and delete; invite; role change; member removal; team, pipeline, org profile and email-template changes), is logged in the same transaction as its write, with the actor; a webhook is named by its host only, never its secret, and deleting one records how many deliveries went with it; a removed member's entries keep their name ([ADR 0036](adr/0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md)) | [audit-atomic.test.js](../backend/tests/audit-atomic.test.js), [activity-log.unit.test.js](../backend/tests/activity-log.unit.test.js), [admin-audit.test.js](../backend/tests/admin-audit.test.js) |
| | A webhook URL points the server at an internal address (SSRF, DNS rebinding, redirects) | The guard runs at save and again when the connection is made, parses addresses with `node:net`, follows no redirect and caps the answer ([ADR 0023](adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md)) | [ssrf.test.js](../backend/tests/ssrf.test.js), [webhook-relay.test.js](../backend/tests/webhook-relay.test.js) |
| | A forged or replayed webhook delivery | HMAC-SHA256 over timestamp and body, 300 s replay window, one signature per live secret during rotation | [webhook-crypto.test.js](../backend/tests/webhook-crypto.test.js), [webhook-relay.test.js](../backend/tests/webhook-relay.test.js) |
| | A stored signing secret leaks with the database | AES-256-GCM under `WEBHOOK_SECRET_KEY` (required in production) with the key id as authenticated data; shown once | [webhook-crypto.test.js](../backend/tests/webhook-crypto.test.js), [webhooks-api.test.js](../backend/tests/webhooks-api.test.js), [config-secrets.test.js](../backend/tests/config-secrets.test.js) |
| | CSV injection: an exported cell runs as a formula; an imported file sets the owner or org | Cells starting `= + - @` tab or CR are prefixed; owner and org are not mappable, every record is the importer's ([ADR 0024](adr/0024-csv-import-as-a-batched-job-and-a-streamed-export.md)) | [csv.test.js](../backend/tests/csv.test.js), [csv-import-export.test.js](../backend/tests/csv-import-export.test.js) |
| **I**nformation disclosure | Cross-tenant reads; a 403 that reveals another org's record | Scoped queries; 404 for another org, 403 only inside the org | [cross-org.test.js](../backend/tests/cross-org.test.js), [ownership.matrix.test.js](../backend/tests/ownership.matrix.test.js) |
| | Secrets in the repo or history | gitleaks over the full history, redacted output | CI job `Security`: `gitleaks` ([.gitleaks.toml](../.gitleaks.toml) lists the reviewed false positives) |
| | Secrets in logs | pino redaction of credentials | [logger.js](../backend/src/config/logger.js) (no dedicated test: see Gaps) |
| | PII sent to the AI service | Minimal bundle: no emails, phones or users; index text has none either | [ai-brief.test.js](../backend/tests/ai-brief.test.js), [rag-index.test.js](../backend/tests/rag-index.test.js) |
| | Cross-tenant retrieval: the chat shows another org's record | `Store.search` cannot be called without an org id and filters both legs; hits are re-checked; Express keeps only citations that exist in the caller's org | [test_rag.py](../AI/tests/test_rag.py) (search, no-org, only-search-queries), [ai-chat.test.js](../backend/tests/ai-chat.test.js) |
| | Reading another user's chat | Threads found by `{ _id, orgId, userId }`; a stranger gets 404 | [ai-chat.test.js](../backend/tests/ai-chat.test.js) (role x owner matrix) |
| | Rating, or reading the rating of, another user's answer | Feedback is found by `{ messageId, orgId, userId, role: assistant }`; a user message, a colleague's answer, another org's and an unknown id are all 404 | [chat-feedback.test.js](../backend/tests/chat-feedback.test.js) |
| | <a id="telemetry-leaks"></a>Telemetry leaks: an email, phone, token, cookie, prompt, answer or record text in a span or a metric label (auto-instrumentation records URLs with their query, MongoDB filters, headers, exception messages) | An allowlist enforced by a wrapping exporter in Node and Python (an ended span cannot be edited), repeated by the collector; URLs without query or token-looking segments; org only as a hash; metric labels are route templates and fixed words ([ADR 0021](adr/0021-telemetry-is-opt-in-allowlisted-and-internal.md)) | [telemetry-process.test.js](../backend/tests/telemetry-process.test.js) (real server, `--import`, every auto-instrumentation on, a fake collector: fails if a span or a label carries any), [test_telemetry.py](../AI/tests/test_telemetry.py), [telemetry-sanitize.test.js](../backend/tests/telemetry-sanitize.test.js) |
| | Metrics or traces reachable from outside | `/metrics` on ports of their own that compose publishes nowhere; nginx answers `/metrics` with 404; Grafana only on loopback with a mandatory 12+ character password and no anonymous access | [telemetry-metrics.test.js](../backend/tests/telemetry-metrics.test.js), [observability-config.test.js](../backend/tests/observability-config.test.js), CI job `docker`: [docker-smoke.sh](../scripts/ci/docker-smoke.sh) |
| | Database reachable from outside the compose network | No Mongo host port in the base file; the CI `docker` job runs that file and fails if one is published | CI job `docker`: [docker-smoke.sh](../scripts/ci/docker-smoke.sh) |
| | Cached API responses | `Cache-Control: no-store` on every API response | [production-settings.test.js](../backend/tests/production-settings.test.js) |
| **D**enial of service | Request floods | Per-visitor `/api` limiter on the trusted-proxy address (an IPv6 visitor is counted by its /64, as are the mail limits and the login throttle); forged `X-Forwarded-For` gets no new bucket | [rate-limit.test.js](../backend/tests/rate-limit.test.js), [trust-proxy.test.js](../backend/tests/trust-proxy.test.js), [ipv6-limits.test.js](../backend/tests/ipv6-limits.test.js) |
| | Oversized bodies | 100 kB JSON limit, 413 in the envelope | [error-contract.test.js](../backend/tests/error-contract.test.js) |
| | AI cost and queue abuse | Per-org hourly AI limits and single-flight in MongoDB, shared by replicas; chat: 30 messages per user and 100 per org per hour, counted per message | [shared-state.test.js](../backend/tests/shared-state.test.js), [ai-jobs.test.js](../backend/tests/ai-jobs.test.js) |
| | A hung worker unnoticed | Worker heartbeat file; the container is unhealthy when it stops beating | [ai-jobs.test.js](../backend/tests/ai-jobs.test.js) (heartbeat), CI job `docker` (every service healthy) |
| **E**levation of privilege | A member acting as admin; admins granting admin; self-promotion | `requirePermission`, membership policy (owner-managed admins, nobody acts on themselves) | [org-admin.test.js](../backend/tests/org-admin.test.js), [membership.unit.test.js](../backend/tests/membership.unit.test.js) |
| | A process escaping its container as root | Every image runs a non-root user; npm and pip removed from runtime images; api, worker, client and ai also run with `cap_drop: [ALL]`, `no-new-privileges` and a read-only root with a tmpfs `/tmp` (set in the base file, inherited by the production overlay; audit N4-03); the api and AI images hold only runtime files (R3-12) | CI job `docker`: the smoke test checks the real uid of PID 1 in each container, the stack boots with the hardening, and the image check lists dev files |

### Agent

The chat's tools and confirm cards ([ADR 0025](adr/0025-agent-plans-in-ai-executes-in-express-and-writes-need-a-confirm.md)).

| Threat | Mitigation | Proof |
|---|---|---|
| Instructions in a record or a tool result make the model write | A write is only ever a stored proposal; nothing runs until the user confirms; results are delimited data with a random per-request tag | [agent.test.js](../backend/tests/agent.test.js) ("prompt injection in a record cannot write…"), [test_agent.py](../AI/tests/test_agent.py), [test_agent_eval.py](../AI/tests/test_agent_eval.py) (the gate bites) |
| A tool reads or names another org's record | Refs are per request and built from the user's own results; every tool query is scoped by `orgId` and the ownership policy; an unknown ref is "not found" | [agent.test.js](../backend/tests/agent.test.js) ("a ref the user never got is \"not found\"…", "an action that points into another org is a 404 on confirm…") |
| A member moves a colleague's deal through the agent | Refused at proposal (the model reads the refusal) and again at confirm by the normal service | [agent.test.js](../backend/tests/agent.test.js) ("a member cannot even propose…", "the owner changed since the proposal…", "the role changed since the proposal…") |
| A proposal confirmed by someone else, twice, or late | One atomic claim scoped to org and proposer: stranger 404, second 409 `ACTION_NOT_PENDING`, expired 410 `ACTION_EXPIRED`; Idempotency-Key replays | [agent.test.js](../backend/tests/agent.test.js) ("the proposer only…", "a second confirm is a 409…", "an expired proposal is a 410…", "an Idempotency-Key replays…") |
| A runaway loop or cost abuse | Step cap, token budget and turn timeout end in a plain answer; every step counts against hourly limits | [agent.test.js](../backend/tests/agent.test.js) ("the step cap ends…", "every step counts against the hourly step limit…") |
| Personal data in what the model sees | Tool results are titles, statuses, values and refs: no emails, phones, user names or ids | [agent.test.js](../backend/tests/agent.test.js) ("a tool result goes to the AI service as the minimal bundle…") |
| A tampered or leaking lead-score model | JSON with a sha256, refused on mismatch; features are counts and ages, an outcome column is refused by the request model and the loader | [test_scoring.py](../AI/tests/test_scoring.py), [lead-score.test.js](../backend/tests/lead-score.test.js) |

## Hosted model: data flow and the DPDP Act

With `AI_PROVIDER=groq` ([ADR 0033](adr/0033-real-ai-groq-with-an-ollama-fallback-and-local-hugging-face-models.md)) a
lead brief or a chat question goes to Groq over HTTPS. This is the only place tenant data leaves the deployment.

| What | Detail | Proof |
|---|---|---|
| What is sent | The minimal bundle only: the lead's name, company, website, status, score, source, dates; up to 20 history items (id, kind, type, title, text, date, status); the chat question and the retrieved titles and text. No email, phone, user name, organisation id or other id | [test_groq_privacy.py](../AI/tests/test_groq_privacy.py) (an extra field is a 422 and nothing is sent), [ai.md](ai.md#what-leaves-the-api) |
| The key | `GROQ_API_KEY`, environment only; in the `Authorization` header and nowhere else (no log line, error message, response or trace) | [test_groq.py](../AI/tests/test_groq.py) ("test_no_error_message_ever_contains_the_key_or_the_request"), [gitleaks in security.yml](../.github/workflows/security.yml) |
| Search | Embedding and reranking run inside the AI container (local ONNX models baked into the image, `HF_HUB_OFFLINE=1`): record text is never sent anywhere for search | [image-offline-embed.txt](evidence/ai/image-offline-embed.txt) |
| Fallback | When Groq is rate limited, slow or down, the same bundle goes to Ollama on the same VM instead; nothing else changes | [test_fallback.py](../AI/tests/test_fallback.py) |
| Choosing not to send | `AI_PROVIDER=ollama` keeps everything on the machine | [ai.md](ai.md#providers-and-the-model) |

**DPDP Act 2023 (India), what this means for an operator.** Sending a lead's name, company and notes to Groq is
disclosure of personal data to a processor outside India, so the operator (the data fiduciary) should: tell users in the
privacy notice that AI features are processed by a hosted model provider; check Groq's current data-processing terms and
retention for the account in use (not verified from Groq's pages for this document, which only checked its API limits and
model list); keep real customer data out of a demo (the demo's data is synthetic: [ADR 0032](adr/0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md));
and switch AI off (`AI_ENABLED=false`) or use Ollama only where the notice cannot be given. This is an engineering
note, not legal advice.

## Supply chain and CI scans

The decisions behind this section: [ADR 0010](adr/0010-hardening-and-security-scans.md); all ADRs: [index](adr/README.md).

[security.yml](../.github/workflows/security.yml) runs on every push to `main`, on pull requests (Dependabot's
included) and weekly. Details and the suppression rules: [docs/ci.md](ci.md#security-scans).

- **Content-Security-Policy (R1-17):** the client's nginx ([nginx.conf](../frontend/nginx.conf)) and Caddy ([Caddyfile](../deploy/Caddyfile)) send `default-src 'self'; script-src 'self'; …; object-src 'none'; frame-ancestors 'none'`: no inline script, no eval, no other origin. The page's theme bootstrap is a file ([theme-init.js](../frontend/public/theme-init.js)) for that reason. Styles still allow inline (React and the drag-and-drop board set style attributes). The GitHub Pages demo cannot send headers and has no policy. Proven by [supply-chain.test.mjs](../scripts/ci/supply-chain.test.mjs) and, on the running stack, by [docker-smoke.sh](../scripts/ci/docker-smoke.sh) (the CI `docker` job).
- **Audit round 1 additions (R1-13, R1-14):** every base image in the Dockerfiles and compose files is pinned by digest with its tag kept beside it, and Dependabot's `docker` and `docker-compose` ecosystems bump both; `ci.yml` gives the token `contents: read` at the top level and no job asks for more; the optional SSH deploy runs only for a CI run of a push to this repository's `main` (a fork's pull request from a branch named `main` is refused by the event and head-repository checks). Proven by [supply-chain.test.mjs](../scripts/ci/supply-chain.test.mjs) (`npm run supply:test`, in the `repo` job).
- **Audit round 2 additions (R2-07, R2-08):** every image a workflow runs (`docker run` and `container:` in `deploy-ssh.yml`, `security.yml`, `ci.yml`, `visual-baselines.yml`) is pinned by digest with its tag kept beside it, the MongoDB tools archive in `weekly.yml` (version 100.20.1) is checked before it is unpacked against the SHA-256 the vendor publishes in its release feed ([evidence](evidence/final/fixes/mongo-tools-sha256.txt)), and [supply-chain.test.mjs](../scripts/ci/supply-chain.test.mjs) fails on an unpinned workflow image or an unverified download; Dependabot does not read images in workflow files, so these are bumped by hand. The api and worker image leaves out `.stryker-tmp`, `reports`, `tests` and the tool configs (`backend/.dockerignore`), and the CI `docker` job checks the built image for them.
- **Phase 10 additions:** licences are checked (`npm run licenses`: GPL, AGPL and SSPL are denied) and an SBOM is produced per run; every workflow action is pinned to a commit SHA (`npm run actions:pinned`); the SSRF guard has a 90.61% mutation score ([phase5-scores.txt](evidence/mutation/phase5-scores.txt), [testing.md](testing.md#mutation-testing)); backups take their URI from the environment only and redact it from every message ([backup.md](backup.md)); a malformed Content-Type is a 415, not a 500; axe finds no violation on any main page ([testing.md](testing.md#accessibility)).

## Gaps

Open, deliberately not hidden (also in [known-issues](known-issues.md)):

1. **No email provider is connected** ([CLAUDE.md §9](../CLAUDE.md#9-known-gaps)). Verification, reset and invite mail are built and proven against Mailpit ([ADR 0035](adr/0035-email-through-a-port-with-verification-reset-and-invite-links.md)); with `EMAIL_ENABLED=false`, the default, anyone can register an org with any address.
2. **No per-IP limit on registration** beyond the `/api` limiter (the mail limits cover verify and resend only).
3. **Log redaction has no dedicated test.** The redact paths are in code only.
4. **A removed or re-roled member is refused at once on the replica that made the change and within 5 seconds on another** ([ADR 0036](adr/0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md), [ADR 0037](adr/0037-removing-or-demoting-a-member-takes-back-what-they-planted.md), [member-removal.test.js](../backend/tests/member-removal.test.js), [member-power.test.js](../backend/tests/member-power.test.js)): a demotion revokes tokens of the old role and what the lost power planted (invites, webhooks) is taken back in the same transaction. A password reset still waits for the access token to expire. If the revocation set cannot be read within a second the request goes on with the last set (fail open: [revocation-reload.test.js](../backend/tests/revocation-reload.test.js)).
5. **The security jobs are not required checks yet**, like `visual`: they become required after a run of clean weeks.

Closed since the first version of this list: a token without a valid `orgId`, `sub` and role is a 401 (2026-12-20, "feat(ops): 503 when MongoDB is down, token claims guard, notification retry, fallback metric, alerts, four Docker drills"; [access-token-claims.test.js](../backend/tests/access-token-claims.test.js)); email verification and sending exist, behind `EMAIL_ENABLED` (2026-12-20, "feat(auth): email through a port (console, SMTP), verification, reset and invite mail, Mailpit smoke in CI; ADR 0035; audit prompt and after.md stubs").

## Audit rounds 3 and 4 additions

- **What a removed or demoted member planted (R3-01, N4-01):** invites record `invitedBy` and webhooks `createdBy`; removal and demotion take back what the lost power created, in the same transaction, and say how many in the audit entry; accepting an invite re-checks the issuer ([ADR 0037](adr/0037-removing-or-demoting-a-member-takes-back-what-they-planted.md)). Joining is audited (R3-10).
- **Admin audit entries are visible only with `members:manage` (R3-06):** [activity-log-visibility.test.js](../backend/tests/activity-log-visibility.test.js).
- **A hung database (N4-02, R3-05):** `socketTimeoutMS` 5000, `connectTimeoutMS` 3000 and `maxTimeMS` 4000 on the client; a read that gets no answer fails in 11.3 s measured, including the driver's one retry (it waited 45.7 s before; [evidence](evidence/final/fixes/mongo-hang-green.txt)); the revocation reload times out after 1 s and keeps the last set.
- **Delete versus create (R3-02, N4-04):** a note or activity create writes to its parent in its own transaction, so a concurrent delete conflicts instead of leaving an orphan; a convert that lost to a delete is a 404 ([dependents-race.test.js](../backend/tests/dependents-race.test.js), 50 runs each).
- **Oversized request lines and headers (N4-05):** Node's refusal and nginx's (414 and 400) answer in the error envelope.
- **The MongoDB tools hash** is the vendor feed's, not trust-on-first-use (R3-08).
