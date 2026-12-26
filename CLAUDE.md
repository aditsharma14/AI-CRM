# CLAUDE.md

Project memory for **Nimbus CRM**: a multi-tenant sales CRM with an AI assistant layer.
Read this before changing anything. Overview: [readme.md](readme.md). History: [WORKLOG.md](WORKLOG.md) (recent sessions; older ones in [docs/history.md](docs/history.md)). Design and decisions: [docs/DESIGN.md](docs/DESIGN.md), [docs/adr/](docs/adr/README.md) (one ADR per decision, each citing code and the test that proves it). Detail: [docs/conventions.md](docs/conventions.md), [docs/frontend.md](docs/frontend.md) (design system), [docs/known-issues.md](docs/known-issues.md), [docs/security.md](docs/security.md) (STRIDE model).

## 1. Architecture

```
                 same-origin /api/v1
 browser ───────────────────────────▶ Express API (backend/, :5000) ──read/write, queue AI jobs──▶ MongoDB
 (frontend/, Vite :5173 / nginx :8080)                                                   claim, lease │
                                     FastAPI AI service (AI/, :8000) ◀──X-Internal-Token── worker(s) (backend/src/worker.js)
                                       ▲  │  └──▶ provider: fake | Groq (free tier) → Ollama     jobs: briefs, search-index updates
                    chat: SSE, same token  │  └──▶ Qdrant (:6333, no host port): vectors, every search filtered by org
                   (Express → AI, ADR 0018)└── POST /api/v1/ai/chat streams the answer to the browser
```

- **The browser only calls same-origin `/api/v1`.** [client.js](frontend/src/api/client.js) hardcodes
  `baseURL: '/api/v1'`. [vite.config.js](frontend/vite.config.js) proxies it in dev and
  [nginx.conf](frontend/nginx.conf) proxies it in Docker. Never put an API host in the client.
- **For jobs the worker is the only caller of the AI service; the one exception is the chat, which Express streams ([ADR 0018](docs/adr/0018-chat-streams-from-express-to-the-ai-service.md)), including the agent's planning steps ([ADR 0025](docs/adr/0025-agent-plans-in-ai-executes-in-express-and-writes-need-a-confirm.md): the AI service plans, Express runs the tools as the user, writes wait for a confirm). Lead scores are worker jobs too ([leadScoreService.js](backend/src/services/leadScoreService.js)). The frontend never talks to FastAPI.** The lead brief is a job ([docs/ai.md](docs/ai.md#the-job-queue)):
  the API queues it and answers 202 ([aiBriefService.js](backend/src/services/aiBriefService.js)), a worker process runs it ([aiJobService.js](backend/src/services/aiJobService.js)
  → [aiProxyService.js](backend/src/services/aiProxyService.js)). Queue, single-flight, AI limits and cache are in Mongo; the `/api` limiter is shared too: counted in process and flushed to Mongo in batches, so approximate ([ADR 0028](docs/adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)).
- **The AI service never touches MongoDB.** Its only store is Qdrant, whose every search carries the org filter ([ADR 0016](docs/adr/0016-qdrant-search-index-with-mandatory-org-filter.md)). Express loads the data (org-scoped), sends a minimal bundle (no emails,
  phones, users or ids beyond history ids), re-validates the answer and saves what it keeps. Everything is free: no paid API.
- [docker-compose.yml](docker-compose.yml): `client`, `api`, `worker` (`--scale worker=N`), `mongo` (Mongo 7), `ai` (fake provider; no host port), `qdrant` (no host port).
- **There is no hosted backend.** The full stack runs in docker compose. The public demo ([pages.yml](.github/workflows/pages.yml))
  is a `VITE_DEMO=true` build on GitHub Pages that answers the API in the browser; its shapes are pinned by [contracts/](contracts/).

## 2. Folder map

| Path | Role |
|---|---|
| [backend/src/config/](backend/src/config/) | Env loading, fail-fast check of required vars, `connectDB()`, the pino `logger` |
| [backend/src/middleware/](backend/src/middleware/) | `auth` (JWT → `req.user`), `guards` (`requirePermission`, `validate`), `errorHandler`, `observability`, `idempotency` (Idempotency-Key, [conventions](docs/conventions.md#idempotency)) |
| [backend/src/routes/](backend/src/routes/) | HTTP wiring: permission → validation → service → `apiResponse` |
| [backend/src/services/](backend/src/services/) | Business logic. `crudService` factory, `activityLogService` (sole writer of audit log + notifications, `logAdmin` for admin actions, and, through `outboxService`, of the outbox events: [ADR 0022](docs/adr/0022-transactional-outbox-and-the-webhook-relay.md)), `webhookService` / `webhookRelayService` (endpoints; fan-out, leases, backoff), `importService` (CSV import job, streamed export) |
| [backend/src/policies/](backend/src/policies/) | `ownership.js` (which records) and `membership.js` (which members), §5. Pure rules + a 403/404 helper each |
| [docs/adr/](docs/adr/README.md) | One ADR per architecture decision (context, decision, alternatives rejected, consequences, proof). A new decision gets the next number in its commit; [DESIGN.md](docs/DESIGN.md) is the overview. Cite code as `` `path::symbol` `` and tests as `` `path::"title"` `` so the docs check keeps them true |
| [backend/tests/](backend/tests/) | Vitest + supertest + in-memory Mongo. `helpers.js` seeds orgs/records; `factories.js` (typed) does auth fixtures |
| [backend/src/models/](backend/src/models/) | Mongoose schemas. `Organization` is the tenant root; `CRM.js` = Lead/Contact/Company; `Logs.js` = audit + notification; `DealStageTotal.js` = per-stage deal counters |
| [backend/src/schemas/](backend/src/schemas/) | Every Zod request schema plus its `z.infer` typedef. Routes import them; services use the types |
| [backend/src/types/](backend/src/types/) | Shared JSDoc typedefs (`AuthUser`, `ApiResponse<T>`, …) and the `Express.Request` augmentation |
| [backend/src/telemetry/](backend/src/telemetry/) | Tracing and metrics: `sdk.js` + `register.js` (started with `node --import`, before Express), `sanitize.js` (the allowlist on the exporter), `tracing.js` (span helpers, `traceparent`), `metrics.js` + `metricsServer.js` (Prometheus on an internal port). [ADR 0021](docs/adr/0021-telemetry-is-opt-in-allowlisted-and-internal.md) |
| [docker-compose.prod.yml](docker-compose.prod.yml), [deploy/](deploy/) | The production overlay (secrets required, one loopback port, Mongo auth + keyfile, Qdrant key, TRUST_PROXY=2) and what runs on the VM: `Caddyfile`, `mongo-init.js`, `backup.sh`, `restore-drill.sh`, the systemd timer. [docs/deploy.md](docs/deploy.md), [ADR 0031](docs/adr/0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md) |
| [observability/](observability/) | The compose profile `observability`: collector, Prometheus (`rules.yml`: SLO burn-rate alerts, tested by `rules_test.yml`), Grafana provisioning and 3 dashboards. SLOs: [docs/slo.md](docs/slo.md) |
| [backend/src/demo/](backend/src/demo/) | The demo's data: seeded PRNG, invented names, the two org specs, the document builder; used by `demoSeedService` and `scripts/seed-demo.js` ([ADR 0032](docs/adr/0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md)) |
| [backend/src/utils/](backend/src/utils/) | `http.js` envelope + errors, `validators.js` Zod fragments, `queryBuilder.js`, `permissions.js` |
| [frontend/src/api/](frontend/src/api/) | Axios instance, in-memory access token, refresh-on-401 |
| [frontend/src/context/](frontend/src/context/) | `SessionContext`: bootstrap, login/logout, `can()` |
| [frontend/src/features/](frontend/src/features/) | One folder per page/domain (leads, deals, settings, …). The pipeline board (dnd-kit, lazy chunk) is in `deals/` |
| [frontend/src/components/](frontend/src/components/) | Shared UI: `DataTable` (cards below md), `Modal`, `FormField`, `GlobalSearch` (also Ctrl+K palette) |
| [frontend/src/components/ui/](frontend/src/components/ui/) | The kit on Radix (Button, Dialog, Drawer, Menu, Tabs, Combobox, Toast, PageHeader, …), each with a test. Entry-reachable code imports a specific file, never the `ui.jsx` barrel ([docs/frontend.md](docs/frontend.md#two-chunks-one-rule)) |
| [frontend/src/styles/](frontend/src/styles/) | `tokens.css`: every color, size, layer and duration as a CSS variable; no `dark:` classes anywhere ([docs/frontend.md](docs/frontend.md#tokens)) |
| [frontend/src/schemas/](frontend/src/schemas/) | Every frontend form schema (Zod, shared by pages) and `parity.test.js`, which runs them against the backend's. Fragments in `fragments.js` |
| [frontend/.ladle/](frontend/.ladle/) | Ladle component workshop: config, provider (light/dark, 360/768/1280). Stories sit beside each `components/ui/` file; `npm run ladle` ([docs/frontend.md](docs/frontend.md#component-workshop-ladle)) |
| [frontend/e2e-visual/](frontend/e2e-visual/) | Visual regression on the demo build: the spec and the Linux baselines in `__screenshots__/` ([docs/ci.md](docs/ci.md#visual-regression)) |
| [frontend/e2e-support/](frontend/e2e-support/) | Shared Playwright helpers: the Windows `taskkill` guard, the port-freeing teardown, the 360 px touch-target check ([docs/frontend.md](docs/frontend.md#touch-targets)) |
| [frontend/src/lib/](frontend/src/lib/) | `constants.js` (enums + permission mirror), `queryClient.js`, `utils.js` |
| [frontend/src/layouts/](frontend/src/layouts/) | `AppLayout` (shell, nav, guest banner), `AuthLayout` |
| [frontend/src/demo/](frontend/src/demo/) | Pages demo only (MSW handlers + seed); never in a normal build ([check-no-demo.mjs](frontend/scripts/check-no-demo.mjs)) |
| [AI/app/](AI/app/) | FastAPI service: `lead_brief/` (models, prompt, validation, retry), `agent/` (planning step, strict tool arguments, fake policy), `scoring/` (JSON model loader, features), `providers/` (fake, groq, ollama, the fallback wrapper and the free-tier token bucket), `rag/` (local Hugging Face embedder and reranker through fastembed); evals in [AI/evals/](AI/evals/); training and notebooks in [AI/scoring/](AI/scoring/) and [AI/notebooks/](AI/notebooks/) |

## 3. API contract

Every response uses one envelope, built only by `apiResponse()` and the `AppError` helpers in
[http.js](backend/src/utils/http.js). [errorHandler.js](backend/src/middleware/errorHandler.js) is the only code that writes an error.

Success: `GET /api/v1/leads?limit=20`, a cursor list (`cursorPaginate()` in [queryBuilder.js](backend/src/utils/queryBuilder.js); page-numbered lists like `/contacts` return `{ page, limit, total, hasMore }`):
```json
{ "success": true,
  "data": [{ "_id": "…", "orgId": "…", "name": "Acme lead", "status": "new", "score": 0,
             "companyId": { "_id": "…", "name": "Acme" }, "ownerId": "…", "createdAt": "…" }],
  "error": null,
  "meta": { "limit": 20, "hasMore": true, "nextCursor": "WyJ…" } }
```

Error: `GET /api/v1/leads/<unknown id>` → 404 (thrown by `getById` in [crudService.js](backend/src/services/crudService.js)):
```json
{ "success": false, "data": null, "error": { "code": "NOT_FOUND", "message": "Lead not found." }, "meta": null }
```

| Status | Codes | Source |
|---|---|---|
| 400 | `VALIDATION_ERROR` (`field: message`, joined by `; `; also a malformed `idempotency-key`), `BAD_REQUEST`, domain codes like `ALREADY_CONVERTED`, `INVALID_CURSOR`, `INVALID_VERIFICATION_TOKEN` | `validate()` in [guards.js](backend/src/middleware/guards.js), services, bad JSON, Mongoose validation/cast errors |
| 401 | `UNAUTHORIZED`, `INVALID_CREDENTIALS` (unknown address, wrong password, or an address nobody confirmed: one answer, [ADR 0044](docs/adr/0044-a-link-alone-does-not-confirm-an-address-and-every-sign-in-refusal-looks-the-same.md)) | [auth.js](backend/src/middleware/auth.js), `authService` |
| 403 | `FORBIDDEN` | `requirePermission()` |
| 404 | `NOT_FOUND` | services; unknown routes (but an unknown path under a resource, e.g. `/leads/x/y`, is 401 for a guest: that router authenticates first) |
| 409 | `DUPLICATE_KEY`, `IDEMPOTENCY_IN_PROGRESS`, `CONFLICT` (a lost race: the record changed since it was read; an Idempotency-Key stores and replays it), `STALE_SAVE` (a PATCH carried `ifUpdatedAt` for a record saved since: [ADR 0038](docs/adr/0038-a-save-carries-the-updatedat-it-was-based-on-and-a-stale-one-is-refused.md)) | Mongo error 11000, [idempotency.js](backend/src/middleware/idempotency.js), `moveStage` in [dealsService.js](backend/src/services/dealsService.js) |
| 422 | `IDEMPOTENCY_KEY_REUSED` | an Idempotency-Key sent with another body or path |
| 409, 410 | `ACTION_NOT_PENDING` (an agent proposal already confirmed, rejected or being run: 409), `ACTION_EXPIRED` (past its 15 minutes: 410) | `confirm` / `reject` in [agentService.js](backend/src/services/agentService.js) |
| 415 | `UNSUPPORTED_MEDIA_TYPE` (a malformed `Content-Type` header, a charset or `Content-Encoding` the parser can't decode; found by Schemathesis and the round 1 audit, they were 500s; an invalid gzip body is a 400 `BAD_REQUEST`) | content-type middleware in [app.js](backend/src/app.js) |
| 413, 429 | `PAYLOAD_TOO_LARGE` (body over 100 kB), `RATE_LIMITED` (also verify-email and resend-verification: 5 a window per address, 20 per IP, 30 token tries per IP), `LOGIN_RATE_LIMITED` (with `Retry-After`), `AI_RATE_LIMITED` | `express.json()`, the `/api` rate limiter, the login throttle, the AI limits |
| 502, 503 | `AI_BAD_OUTPUT`, `AI_UNAVAILABLE` (AI off, down or too slow) | [aiProxyService.js](backend/src/services/aiProxyService.js) |
| 503 | `SERVICE_UNAVAILABLE` (MongoDB unreachable, with `Retry-After: 5`; also `GET /ready` when MongoDB does not answer) | `errorHandler` in [errorHandler.js](backend/src/middleware/errorHandler.js) |
| 500 | `INTERNAL_ERROR` | anything else, logged with the request id |

The client reads `response.data.data`. `useList` in [hooks.js](frontend/src/hooks.js) returns the whole body (`{ data, meta }`).

## 4. Tenancy

**Every query on tenant data is scoped by `orgId`.**

- **Source of truth:** [auth.js](backend/src/middleware/auth.js) sets `req.user.orgId` from the verified JWT.
  Never take `orgId` from body, query or params.
- **Enforcement:** services take `actor` (= `req.user`, `{ id, orgId, role }`). [crudService.js](backend/src/services/crudService.js)
  adds `actor.orgId` to every list/get/update/delete and sets it last on create, so the body can't override it. The ownership
  policy also strips `orgId` from every write body. Other services query `{ _id: id, orgId, ...scopeFor(...) }`.
  Aggregations in [insightsService.js](backend/src/services/insightsService.js) `$match` it first.
- **Intentional global lookups:** only in [authService.js](backend/src/services/authService.js) (login by email, refresh/reset/invite
  by token hash). Email is globally unique ([User.js](backend/src/models/User.js)).
- **References stay in the org:** every stored reference is checked with `assertReferencesInOrg` and every populate goes
  through `scopedPopulate` ([references.js](backend/src/policies/references.js)). A token without a valid `orgId`, `sub` and role is a 401 ([access-token-claims.test.js](backend/tests/access-token-claims.test.js)).

## 5. Permissions

The role → resource → action table lives in [permissions.js](backend/src/utils/permissions.js) and is mirrored
in [constants.js](frontend/src/lib/constants.js). The two copies are identical as of 2026-10-29.

| Role | org | members | pipeline | crm | reports | ai | integrations |
|---|---|---|---|---|---|---|---|
| owner | manage | manage | configure | read, write, delete | view | use | manage |
| admin | — | manage | configure | read, write, delete | view | use | manage |
| manager | — | — | — | read, write, delete | view | use | — |
| member | — | — | — | read, write | view | use | — |

- **Any change updates both files in the same commit.**
- The backend is the authority (`requirePermission(resource, action)` on routes). The frontend copy only hides UI through
  `useSession().can()` (Settings tabs; CRM Delete buttons).

### Ownership policy ("own records only")

`requirePermission` decides *whether* a role may write CRM data at all. [ownership.js](backend/src/policies/ownership.js)
decides *which records*. It is enforced in services, never routes, and mirrored for UI only by `canModifyRecord` in
[constants.js](frontend/src/lib/constants.js).

| Action | member | manager / admin / owner |
|---|---|---|
| list, get | whole org | whole org |
| update, convert, move-stage, toggle | own records only | whole org |
| delete | 403 (no `crm:delete`) | whole org |
| create | owner field forced to self | may set owner (same-org user, else 400 `INVALID_OWNER`) |
| change owner field | silently stripped | allowed (same-org user only) |
| `orgId` in body | always stripped | always stripped |

- **Owner field:** `ownerId` for lead, deal, contact and company; `assigneeId` for activity; `authorId` for note.
  A note's author is never reassignable, by anyone.
- **Status codes:** another org's id or an unknown id gives **404**. Same org but not yours gives **403** `FORBIDDEN`.
  `missOrForbidden()` picks between them *after* the scoped query misses, so a 404 never reveals that another tenant's record exists.
- **How to apply it:** use the crud factory with a `resource` option. Any other write must query
  `{ _id, orgId: actor.orgId, ...scopeFor(actor, resource, 'write') }` and throw `await missOrForbidden(...)` on a miss
  (see `convertToDeal`, `moveStage`, `toggleStatus`). A new owned resource needs an entry in `OWNER_FIELD`; `ownerField()`
  throws for unknown resources on purpose.
- **Proof:** [backend/tests/](backend/tests/) holds a 64-case role × action × ownership matrix for leads and deals, the custom
  actions, cross-org 404s on every `:id` route, and mass assignment.

### Member management (who may re-role or remove whom)
[membership.js](backend/src/policies/membership.js), enforced in [orgAdminService.js](backend/src/services/orgAdminService.js):
- **Admins are owner-managed:** only the owner grants, revokes or removes admin. Admins manage managers and members.
- **Nobody acts on themselves:** changing your own role or removing yourself → 403.
- **The owner is never a target:** 404. `owner` can't be assigned (400).
- **Pending invites** (`GET /org/invites`, `DELETE /org/invites/:id`, [inviteAdminService.js](backend/src/services/inviteAdminService.js)): needs `members:manage`; the list never holds a token or hash and drops expired invites; a revoke is one role-scoped write with its audit entry (`invite_revoked`), the owner for every role, an admin only for manager and member (an admin invite gives 403, another org's or an unknown id 404). UI: Settings → Members & Teams.
- **Same pattern as ownership:** one role-scoped atomic write; on a miss, `memberMissOrForbidden` picks 404 or 403.
  Invites follow `assertCanAssign` too. UI mirror: `manageableRoles` / `canManageMember` in [constants.js](frontend/src/lib/constants.js).

### Auth
15m access JWT (`sub`, `orgId`, `role`) kept in memory only. 7d refresh token in an httpOnly `SameSite=strict` cookie
  scoped to `/api/v1/auth`, stored hashed with its own `expiresAt` (the server judges by it, not by the cookie; entries
  from before it existed fall back to `createdAt` + TTL), rotated on every use with atomic updates (keep them atomic; see
  `authService.js`). Every write (login, register, invite, refresh) prunes expired entries first. A password reset clears
  every token. **Families:** a login starts one; a refresh marks its token rotated and adds the next to the family.
  A rotated token presented within 10 s (`REFRESH_REUSE_GRACE_MS`, two tabs at once) gets a sibling; later, it revokes the
  family and logs a `refresh_token_reuse` warning. Logout revokes the family. **Cap:** at most 10 families per user
  (`MAX_REFRESH_FAMILIES`); a login that would start an 11th revokes the oldest by family start. A refresh is never
  capped. Trade-offs in [known-issues](docs/known-issues.md).
  **Login throttle** ([loginThrottleService.js](backend/src/services/loginThrottleService.js), counters in MongoDB so every
  replica shares them): each login counts one attempt on three counters before bcrypt runs, in a fixed 15-minute window:
  5 per (account, IP), 20 per account across all IPs, 50 per IP across all accounts (an IPv6 visitor is one IP per /64, [ipKey.js](backend/src/utils/ipKey.js)). Over any of them it is a 429
  `LOGIN_RATE_LIMITED` with `Retry-After` (the longest wait). A success clears only the (account, IP) counter and gives
  its attempt back on the other two. Unknown emails are counted and answered like known ones (same 401 message), and cost
  one bcrypt compare against a fixed dummy hash. Passwords are hashed with the native `bcrypt` package (cost 10), not
  `bcryptjs`: [bench/login-hashers.md](bench/login-hashers.md).
  **A password change or reset ends every older session at once**: `User.tokenVersion` is raised in one transaction with a revocation row (`minVersion`), the token carries `tv`, and an older one is refused; a new sign-in in the same second works; two changes at once give one 200 and one 409 ([ADR 0041](docs/adr/0041-a-password-change-or-reset-ends-every-older-session-and-link.md)). A reset request answers a known and an unknown address in the same time. **A removed member is refused at once**: removal writes a `RevokedUser` row (TTL = the access-token TTL) in its transaction and `auth` checks a set cached in process (reloaded every 5 s, so at most 5 s on another replica; [ADR 0036](docs/adr/0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md)); their audit entries keep their name (`userName`, shown with `removed: true`). Passwords:
  one rule, `password` in [validators.js](backend/src/utils/validators.js) (8+ characters, not only whitespace, ≤ 72 UTF-8 bytes), mirrored by [password.js](frontend/src/lib/password.js).

## 6. Running locally

Copy `backend/.env.example` → `backend/.env` and `AI/.env.example` → `AI/.env`. The frontend needs no env.

```bash
# MongoDB must be a replica set (lead convert uses a transaction): a 1-node local set on :27017 (see
# "Replica set" below), `docker compose up mongo` (already one)
cd backend  && npm install && npm run dev     # :5000, GET /health; `npm run worker` (2nd shell) runs AI brief jobs
cd frontend && npm install && npm run dev     # :5173, proxies /api → :5000
cd frontend && npm run build                  # production bundle → frontend/dist
cd AI && python -m venv .venv && .venv/Scripts/activate && pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000     # fake provider; AI_PROVIDER=ollama or groq for a real model (docs/ai.md)
docker compose up --build                     # client, api, worker, ai, mongo; :8080. See Docker below.
```

| Var | Service | Required at boot | Actually read? |
|---|---|---|---|
| `MONGO_URI` | backend | yes | yes |
| `JWT_ACCESS_SECRET` | backend | outside tests: 32+ characters and never a published placeholder; development with none set generates a random one per start ([jwtSecret.js](backend/src/config/jwtSecret.js)) | yes |
| `LOGIN_THROTTLE_KEY` | backend | production: yes (32+ characters, not a placeholder, not the JWT secret); else a dev default | yes (keys the login throttle's account hash) |
| `CLIENT_ORIGIN` | backend | yes | yes (CORS) |
| `AI_ENABLED`, `AI_SERVICE_URL`, `AI_INTERNAL_TOKEN`, `AI_TIMEOUT_MS`, `AI_JOB_LEASE_MS`, `AI_WORKER_POLL_MS` | backend | token: when AI is on | yes (kill switch, default off; compose on; the worker's lease and poll: [docs/ai.md](docs/ai.md#configuration)) |
| `WEBHOOK_SECRET_KEY`, `WEBHOOK_SECRET_KEY_ID`, `WEBHOOK_SECRET_KEY_PREVIOUS` (+ `_ID`) | backend, worker | `WEBHOOK_SECRET_KEY`: production yes (64 hex characters); else a dev default | yes (seals webhook secrets, [ADR 0023](docs/adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md); a malformed key is refused everywhere) |
| `WEBHOOK_ALLOW_PRIVATE`, `WEBHOOK_MAX_ATTEMPTS`, `WEBHOOK_DISABLE_AFTER`, `WEBHOOK_TIMEOUT_MS`, `WEBHOOK_BACKOFF_BASE_MS` | backend, worker | no (`false`, 6, 10, 10000, 30000) | yes (`WEBHOOK_ALLOW_PRIVATE` is refused in production; the worker also runs the relay and import loops) |
| `OTEL_ENABLED`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_TRACES_SAMPLER_ARG` | backend, worker, AI | no (`false`, `http://localhost:4318`, `0.1`: [bench/tracing.md](bench/tracing.md)) | yes (tracing is off unless `OTEL_ENABLED=true`; the backend's `register.js` reads them before config loads; [DESIGN](docs/DESIGN.md#observability)) |
| `METRICS_HOST`, `METRICS_PORT`, `WORKER_METRICS_PORT`; AI: `AI_METRICS_HOST`, `AI_METRICS_PORT` | backend, worker, AI | no (`127.0.0.1`, `9464`, `9465`; `9466`; `0` = off) | yes (the internal `/metrics` listeners; compose binds `0.0.0.0` and publishes none) |
| `GRAFANA_ADMIN_PASSWORD` | compose profile `observability` | profile only: yes (12+ characters, never `admin`) | yes (Grafana refuses to start without it) |
| `DEMO_MODE`, `DEMO_SEED_ALLOWED`, `DEMO_PASSWORD_OWNER` / `_ADMIN` / `_MANAGER` / `_MEMBER`, `DEMO_PASSWORD_NORTHWIND_OWNER` / `_MANAGER` / `_MEMBER`, `DEMO_RATE_LIMIT_MAX`, `DEMO_NIGHTLY_RESET` | backend, worker | no (`false`; seed needs the passwords, 8+ characters; production also `DEMO_SEED_ALLOWED=true`) | yes (the demo guards, limits, reset and `GET /auth/demo`: [ADR 0032](docs/adr/0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md)) |
| `ACCESS_TOKEN_TTL` | backend | no (`15m`) | yes |
| `REFRESH_TOKEN_TTL` | backend | no (`7d`; `30s`/`15m`/`2h`/`7d` form, checked at boot) | yes (refresh cookie lifetime) |
| `NODE_ENV`, `PORT`, `LOG_LEVEL` | backend | no (`LOG_LEVEL`: `info`; `silent` under test) | yes |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `RATE_LIMIT_MAX_TRACKED` | backend | no (60000, 100, 10000) | yes (the shared `/api` limiter; the last caps the visitors a process counts in memory: [ADR 0028](docs/adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)) |
| `TRUST_PROXY`, `EMAIL_ENABLED` | backend | no (`0`, `false`; checked at boot) | yes (proxy hops: compose sets `1`, the prod overlay `2` for Caddy → nginx → api; email on: verification, reset and invite by mail) |
| `EMAIL_TRANSPORT`, `EMAIL_REQUIRE_VERIFICATION`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`, `APP_URL` | backend | no (`console`, `true`, 587; `smtp` needs the host; production with `EMAIL_ENABLED=true` needs `smtp`) | yes ([email.js](backend/src/config/email.js), [ADR 0035](docs/adr/0035-email-through-a-port-with-verification-reset-and-invite-links.md); `docker-compose.mail.yml` adds Mailpit on :8025) |
| `GIT_COMMIT` | backend | no (`dev`) | yes (`/api/v1/health`; CI sets it to the commit under test) |
| `AGENT_ENABLED`, `AGENT_MAX_STEPS`, `AGENT_TOKEN_BUDGET`, `AGENT_TURN_TIMEOUT_MS`, `AGENT_ACTION_TTL_MS` | backend | no (`false`, 5, 12000, 60000, 900000; compose turns `AGENT_ENABLED` on) | yes (the chat's tools; off = the retrieval chat only: [ADR 0025](docs/adr/0025-agent-plans-in-ai-executes-in-express-and-writes-need-a-confirm.md)) |
| `SCORE_DEBOUNCE_MS`, `SCORE_BATCH_INTERVAL_MS` | backend, worker | no (30000, 86400000; 0 turns the batch off) | yes (lead score jobs: [ADR 0027](docs/adr/0027-lead-scoring-a-json-model-a-derived-field-and-no-per-org-serving-yet.md)) |
| `QDRANT_API_KEY`, `APP_ENV` | AI | `APP_ENV=production`: a Qdrant URL and key are required; else no | yes (the `api-key` header on every Qdrant call; [ADR 0031](docs/adr/0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md)) |
| `PUBLIC_ORIGIN`, `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `MONGO_BACKUP_PASSWORD`, `MONGO_KEYFILE`, `OCI_BACKUP_BUCKET` | compose prod overlay, `deploy/` | all but the bucket (compose refuses without them) | yes (names in [deploy/.env.production.example](deploy/.env.production.example)) |
| `AI_INTERNAL_TOKEN`, `AI_PROVIDER`, `OLLAMA_URL`, `OLLAMA_MODEL`, `AI_TIMEOUT_MS`, `AI_PRICE_*` | AI | token: yes | yes ([docs/ai.md](docs/ai.md)) |
| `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_AGENT_MODEL`, `GROQ_RPM`, `GROQ_TPM`, `AI_FALLBACK_PROVIDER` (`none` or `ollama`, never `fake`), `AI_EMBEDDER` (`hf`), `RAG_RERANKER` (`hf-cross-encoder`), `HF_EMBED_MODEL`, `HF_RERANK_MODEL`, `RAG_MIN_SCORE` | AI | `AI_PROVIDER=groq`: the key (a free one; read from the environment only, never logged); the prod overlay requires it | yes (Groq with an Ollama fallback and local Hugging Face models: [ADR 0033](docs/adr/0033-real-ai-groq-with-an-ollama-fallback-and-local-hugging-face-models.md); `RAG_MIN_SCORE` defaults to the value measured for the chosen reranker) |

Read in [backend/src/config/index.js](backend/src/config/index.js) (`GIT_COMMIT`: [app.js](backend/src/app.js)); listed in [backend/.env.example](backend/.env.example) and [AI/.env.example](AI/.env.example). The frontend reads none.

- **Seed data:** none by default: register an org at `/register`, and you become its owner. A demo server sets `DEMO_MODE=true` and the `DEMO_PASSWORD_*` variables, then runs `node scripts/seed-demo.js` in `backend/` (`--reset` rebuilds only the `isDemo` organisations; the worker does it at 03:00 IST); demo accounts are guarded (403 `DEMO_READ_ONLY`), and the login page offers "Try as" buttons ([ADR 0032](docs/adr/0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md)).
- **Invite and reset links** are printed to the backend console (no email provider).
- **Tests:** `npm test` in `backend/` (Vitest + supertest + mongodb-memory-server; first run downloads a ~70 MB mongod) and in
  `frontend/` (Vitest + Testing Library + MSW). No `.env` needed. **e2e:** `npm run e2e` in `frontend/` (Playwright; starts its
  own API on in-memory Mongo, the AI service + Vite on :5055/:5057/:5175; first time: `npx playwright install chromium`). AI: `pytest` in `AI/`. Also in `frontend/`: `npm run e2e:visual` (Linux only; compares 62 screenshots), `npm run ladle` (the component workshop) and `npm run ladle:build`.
- **Phase 10 tools:** `npm run openapi` in `backend/` regenerates [docs/openapi.json](docs/openapi.json) from the Zod schemas (a test fails if it is stale); `npm run mutation` (Stryker, sandboxed copy in `.stryker-tmp/`; not a per-push gate, but the weekly `mutation` job fails below a total of 90 or under a per-file floor: [docs/testing.md](docs/testing.md)); `npm run licenses` and `npm run actions:pinned` at the root; chaos tests in `backend/tests/chaos/` run with `npm test`; `node scripts/chaos/drill.mjs <worker-down|ai-down|webhook-hang>` is the local game-day harness (drills: [docs/runbooks/drills/](docs/runbooks/drills/README.md)); `node backend/scripts/backup.js dump|restore` ([docs/backup.md](docs/backup.md): URI only from `BACKUP_MONGO_URI` / `RESTORE_MONGO_URI`, `MONGO_TOOLS_DIR` for the tools; restore refuses a non-empty database without `--force`). Runbooks for every alert are in [docs/runbooks/](docs/runbooks/README.md). The e2e server runs with `AGENT_ENABLED=true`.
- **Coverage and budgets:** `npm run test:coverage` in both (backend `src/services`, aiProxyService included: the README's
  coverage badges are the one source, taken from the CI run named in [docs/ci.md](docs/ci.md#coverage); don't repeat the numbers here;
  the frontend run covers all of `src` except `src/demo`, gated at 90% lines and 85% branches; the backend also gates `src/middleware` and `src/routes` at 95% lines; AI 95%). Budgets ([bench/](bench/)): lead
  list p95 under 200 ms at 100k leads on the bench machine (28 ms); first-load JS under [bundle-budget.json](frontend/bundle-budget.json) (CI).
- **Checks (repo root):** `npm run lint` (ESLint, zero warnings, plus ruff), `npm run typecheck`, `npm run format:check`, and `npm run docs:check` (every link, anchor, `file::symbol` and `test-file::"title"` citation in the Markdown files must resolve; ADRs must be complete; [docs/adr/](docs/adr/README.md)). The husky
  pre-commit hook runs them on staged files and blocks the commit; see [CONTRIBUTING.md](CONTRIBUTING.md). Logs are pino JSON.
- **CI** ([docs/ci.md](docs/ci.md)): `repo`, `ai`, `backend` (fails below 98.65% `src/services` line coverage), `frontend`, `e2e`,
  `docker` (compose stack, PRIMARY replica set, [smoke.mjs](scripts/smoke.mjs) through nginx). They run on every push to `main` (never cancelled there). A seventh job, `visual`, is not required yet ([docs/ci.md](docs/ci.md#visual-regression)), nor is the separate `Security` workflow ([docs/ci.md](docs/ci.md#security-scans)). The ruleset requires the 6 checks on PRs; the repository admin bypasses it for direct pushes, so the local checks come first and a red `main` is fixed forward immediately ([CONTRIBUTING.md](CONTRIBUTING.md)).
- **Docker:** every image of ours runs as a non-root user (the CI `docker` job checks the real uid of PID 1 in `client`, `api`, `worker`, `ai` and `mongo`; the upstream Qdrant image runs as root in the base file and as uid 10002 only in the production overlay, which `scripts/ci/prod-overlay-proof.sh` checks: [known-issues](docs/known-issues.md)) and has a HEALTHCHECK (the worker's is a heartbeat file, [worker-health.js](backend/scripts/worker-health.js)). The base compose file publishes no Mongo port; [docker-compose.override.yml](docker-compose.override.yml) (dev, loaded automatically) publishes it on 127.0.0.1. Threats and proofs: [docs/security.md](docs/security.md). Compose sets the api's own env (replica-set `MONGO_URI`, `CLIENT_ORIGIN`, a dev-only JWT secret); `backend/.env` is optional;
  `.dockerignore` keeps `.env` and `node_modules` out. An existing DB after an index change: `node scripts/sync-indexes.js --apply` (backend/).
  An existing DB whose deals predate the required `currency` (per-currency totals): in `backend/`, `node scripts/backfill-deal-currency.js` (a dry run) then `--apply` (idempotent, sets the org's currency on deals without one), **then** `node scripts/sync-indexes.js --apply` (builds the two new dashboard indexes and drops the two old ones). Backfill first: until every deal has a currency a currency-less deal is grouped under `null`.
  An existing DB with deals sitting in a stage the pipeline no longer has (stage removal now refuses with 409 `STAGE_IN_USE`, and so does a change of what a stage closes while it holds deals ([pipeline-closes.test.js](backend/tests/pipeline-closes.test.js)); the board shows only configured stages): in `backend/`, `node scripts/backfill-orphan-deals.js` (a dry run) then `--apply`. The board adds two Deal indexes (`GET /deals/board`: per-stage totals and top-20 cards): `node scripts/sync-indexes.js --apply`.
  **Per-stage deal counters** (`DealStageTotal`, read by the board and the dashboard): on an existing DB run the backfills above, then `node scripts/sync-indexes.js --apply` (builds the counters' unique index), **then last** `node scripts/reconcile-stage-totals.js` (a dry run) and `--apply` (builds or repairs every org's rows from its deals; idempotent; also the drift guard, run it again any time). An org is read from its deals until its `stageTotalsReady` flag is true (register sets it, `reconcile --apply` sets it in the transaction that rebuilds the rows), so run it right after deploying. Every deal write path must keep them in its transaction ([conventions](docs/conventions.md#derived-counters-dealstagetotal)).
  **Deal money is whole minor units** (`Deal.valueMinor`, 12.34 is 1234; the API keeps the decimal `value`; [ADR 0039](docs/adr/0039-deal-amounts-are-stored-and-summed-as-whole-minor-units.md)). An existing DB: in `backend/`, `node scripts/migrate-deal-money.js` (a dry run that lists every deal above 10 billion or with more than 2 decimals; writes nothing), `--apply` (also repairs a deal the previous code edited, and sets `Organization.dealMoneyReady`: until then the board and dashboard add the decimals), `--check`, and `--rollback` for the way back (safe to repeat); then `node scripts/sync-indexes.js --apply`, then reconcile as above.
  **Removing a member moves what they own** to the member the admin chooses (`DELETE /org/members/:id?reassignTo=`, default the remover), in the removal's transaction; **deleting a company, contact, deal or lead clears the references that pointed at it** ([ADR 0040](docs/adr/0040-a-removed-members-records-move-and-a-deleted-records-links-are-cleared.md)). An existing DB with records left owned by a removed user or pointing at a deleted company, contact, deal or lead: in `backend/`, `node scripts/backfill-dangling-references.js` (a dry run) then `--apply` (idempotent; orphaned owners go to the org's owner).
  **Deleting a lead, deal, contact or company also deletes its notes and linked activities** (`backend/src/services/dependentsService.js::removeDependents`, in the delete's transaction, with a search-index delete per note). An existing DB with notes or activities left behind by earlier deletes: in `backend/`, `node scripts/backfill-orphan-dependents.js` (a dry run) then `--apply` (idempotent; never touches a record that exists).
  An existing DB whose orgs predate `closes` on pipeline stages: `node scripts/backfill-closing-stages.js` (a dry run) then `--apply` (backend/; idempotent, flags only unflagged won/lost stages; until it runs, closing falls back to the keys `won`/`lost` and logs a warning once per org).
- **Replica set:** a standalone mongod makes lead convert fail ("Transaction numbers are only allowed on a replica set").
  To convert a local service: add `replication:` / `  replSetName: rs0` to `mongod.cfg`, restart the service, then run
  `mongosh --eval "rs.initiate()"` once. Tests and e2e start their own in-memory replica sets.

## 7. Coding rules

1. **Zod at every boundary.** Every route validates `body`/`query`/`params` with `validate({...})` using schemas from
   [backend/src/schemas/](backend/src/schemas/) (never defined inline in routes) built from fragments in
   [validators.js](backend/src/utils/validators.js). Forms use React Hook Form + `zodResolver` with the shared schemas in
   [frontend/src/schemas/](frontend/src/schemas/), no exceptions (a form schema is never defined inline in a page); the backend's rules
   win where they differ, and [parity.test.js](frontend/src/schemas/parity.test.js) fails on any unlisted difference. AI I/O uses Pydantic in `AI/app/lead_brief/models.py`, and Express re-validates AI responses.
   **List queries are strict:** build them with `listQuery(spec)` from one per-resource spec (e.g. `leadList` in
   [schemas/leads.js](backend/src/schemas/leads.js)) that the service also uses. Unknown or invalid params are 400, never
   ignored. Optional text fields treat `''` as omitted in a **create** (use the `optional*` helpers) and as **clear** in an **update** (`clearable(...)` in the update schema, [ADR 0043](docs/adr/0043-a-blank-clears-in-an-update-is-not-given-in-a-create-and-every-daily-field-has-a-control.md)); a required field or an owner refuses a blank.
2. **routes → services → models.** Routes do permission → validation → one service call → `apiResponse`. Queries,
   side effects, audit logs and notifications live in `services/`, which take plain values and never `req`/`res`.
3. **Tests with every change.** New or changed behaviour ships with tests in the same change. Write the failing test first.
   Backend tests go through `app` with supertest (see [helpers.js](backend/tests/helpers.js)); AI tests, when they come, use pytest.
4. **Never bypass `orgId` or the ownership policy** (§4, §5). New tenant models get a required, indexed `orgId`; new
   owned resources get an `OWNER_FIELD` entry and matrix tests.
5. **Never log secrets or tokens** (raw tokens, passwords, JWTs, API keys, cookies).
   *Two dev-only prints remain, on purpose:* with `EMAIL_ENABLED=false` (the default) and `NODE_ENV` not `production`,
   `forgotPassword` in [authRecoveryService.js](backend/src/services/authRecoveryService.js) prints the reset link and
   `inviteMember` in [orgAdminService.js](backend/src/services/orgAdminService.js) prints the invite link, each holding a
   live token, because a developer has no other way to follow the link while no mail provider is connected. Production
   never prints them, and with `EMAIL_ENABLED=true` the link goes by mail ([ADR 0035](docs/adr/0035-email-through-a-port-with-verification-reset-and-invite-links.md)).
   Tested: [auth-recovery-details.test.js](backend/tests/auth-recovery-details.test.js) and
   [dev-token-logs.test.js](backend/tests/dev-token-logs.test.js). Do not add more. Cite code by file and
   function name, never by line number: line numbers go stale.
6. **Every CRM mutation is logged** through `activityLogService.logActivity` (the CRUD factory does this when given
   `activityLabel`), **in the same transaction as its write**: a failed log write rolls the write back
   ([conventions](docs/conventions.md#write-and-audit-entry-in-one-transaction)). Callbacks must be safe to rerun. **So is every admin action** (webhooks, invites, roles, removals, teams, pipeline, org profile, email templates), through `logAdmin`: never a secret or token in the message.
7. Keep the envelope: throw `AppError` helpers; never hand-build error JSON or call `res.json` in routes. Log with `req.log`.
8. Style: Prettier and sorted imports (both enforced), ESM, a one-line purpose comment per file, comments that explain *why*.
9. **Types are JSDoc checked by `tsc` under `strict`.** No build step, and no new `any`: the 32 left in JSDoc types (generic Mongoose models, the OpenAPI walker, a few dynamic tool arguments) are a ratchet, `npm run any:check` against [any-baseline.json](scripts/ci/any-baseline.json), which may fall and never rise. Every file in `backend/src` must start with `// @ts-check`
   (`CHECKED_FOLDERS` is `['src']`, enforced by `scripts/check-ts-optin.js`).
   Request types come from Zod via `z.infer`. Patterns, escape hatches and the migration steps are in
   [docs/conventions.md](docs/conventions.md). The frontend opts in per file (test helpers, `constants.js`); same rules.
10. **No source file in `backend/src`, `AI/app` or `frontend/src` is over 300 lines** (tests and stories aside; three demo files are on a ratchet, and a frontend function is at most 250 lines: [conventions](docs/conventions.md#file-size); `npm run size:check`, [ADR 0034](docs/adr/0034-every-source-file-is-type-checked-and-under-300-lines.md)); split by job, re-export from the old module.

## 8. Workflow rules for Claude

1. **Plan first.** For anything beyond a trivial fix, explore, then present a plan and wait for approval.
2. **Run tests and lint before saying done**, and show the output. If no tests exist for the area, say so explicitly.
3. **Update [WORKLOG.md](WORKLOG.md) at the end of every session:** goal, what changed, how it was verified, next steps.
4. **Work happens on `main`: commit and push directly** (PRs were required from #29 until this change). Before every
   push run `npm run lint`, `npm run typecheck`, `npm run format:check` and every affected test suite locally
   (`backend/`, `frontend/`, `npm run e2e`, `pytest` in `AI/`); all must pass. CI runs on every push to `main`; a red
   `main` is fixed forward immediately, before any other work. Force pushes stay blocked and history stays linear
   (rebase, never merge commits). Commit and push only when asked. **One exception:** Dependabot PRs, the only PRs
   left, skip the local checks (CI is theirs); the owner merges them with Rebase and merge once all 6 jobs are green
   ([CONTRIBUTING.md](CONTRIBUTING.md#dependabot)); Claude never merges.
5. When editing this file, re-run the path check so every referenced path exists.
6. **Docs cite PR numbers (#35) for changes that had a PR, and a short commit subject for newer ones** (for example
   "native bcrypt login"). Never cite a commit id ([conventions](docs/conventions.md#citing-changes)).

## 9. Known gaps

Open gaps only. Smaller findings, open questions and everything resolved (with dates and commits) are in
[docs/known-issues.md](docs/known-issues.md). There are no open `// suspect:` tests.

1. **Email is built, but no real provider is connected.** With `EMAIL_ENABLED=true` registration needs a confirmed address, and reset and invite links go by mail ([ADR 0035](docs/adr/0035-email-through-a-port-with-verification-reset-and-invite-links.md)); it is proven against Mailpit ([smoke-mail.mjs](scripts/smoke-mail.mjs)). The default stays `EMAIL_ENABLED=false` (no verification, no reset offered, the inviting admin copies the invite link) until the owner connects an SMTP provider ([OWNER-TASKS](docs/OWNER-TASKS.md)).
2. **Registration hides a known address only while verification is on.** With `EMAIL_ENABLED=true` it answers a known address exactly as a new one (202, and the owner of the address is mailed), and a link alone does not confirm an address: it also takes the password the sign-up was made with, so a stranger cannot activate a password on someone else's address ([ADR 0044](docs/adr/0044-a-link-alone-does-not-confirm-an-address-and-every-sign-in-refusal-looks-the-same.md)); before switching email on, run `node scripts/backfill-email-verified.js` (a dry run, then `--apply`) in `backend/` so accounts from before email existed are not locked out. With email off there is no channel to tell them, so it still answers `EMAIL_TAKEN` ([known issues](docs/known-issues.md)).
3. **AI features:** the lead brief, the chat (page `/chat`; with `AGENT_ENABLED` it can use tools, and every write is a confirm card), and the lead win-probability score. The score closes the old "rescore" gap, with limits: the model is trained on a synthetic generator, not real outcomes, and per-org history is evaluated in a notebook only, not served ([ADR 0027](docs/adr/0027-lead-scoring-a-json-model-a-derived-field-and-no-per-org-serving-yet.md)). The agent eval gate on the fake provider proves plumbing, not model quality ([ADR 0026](docs/adr/0026-evals-and-a-ci-gate-that-proves-plumbing-not-quality.md)).
4. **The project was audited five times; there is no round 6.** The last round (independent) found 12 issues, fixed or recorded in [round-5-fixes.md](docs/evidence/final/audit/round-5-fixes.md); its fixes were checked by their own tests and CI, not by a new audit. Still unproven: real users, real model quality, a production deploy and behaviour on several replicas ([after.md](docs/quality/after.md#what-is-still-not-proven)).
