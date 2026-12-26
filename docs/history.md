# History

WORKLOG entries for the sessions before 2026-12-22, from N0 (2026-10-29) to the audit round 4 pass (2026-12-21), moved out of
[WORKLOG.md](../WORKLOG.md) (the first on 2026-11-06, the rest on 2026-12-26) to keep it short. Kept as written: commit hashes, test counts and "next"
lines describe the repo at the time, not now. Newest entry at the bottom.

---

## 2026-10-29 · N0: Project memory

**Goal:** write the project memory (`CLAUDE.md`) so a new engineer or Claude session can make a correct change without re-reading the repo. Documentation only.

**Changed**
- `CLAUDE.md` (new): architecture, folder map, API contract, tenancy, permissions, running locally, coding rules, Claude workflow rules, known gaps, other findings, open questions.
- `WORKLOG.md` (new): this file.
- No code changed. Nothing committed (branch is `main`).

**How**
- Three read-only explorers, one each for `backend/`, `frontend/`, and `AI/` + root config.
- Their key claims were re-checked by hand before going into CLAUDE.md:
  - Zod strips unknown query keys.
  - The env vars listed as dead are never read.
  - Raw tokens are logged.
  - Pipeline stages are hardcoded in the frontend.

**Verified** (Windows, Node 24.16, Python 3.13, local MongoDB on :27017)

| Command | Result |
|---|---|
| `npx eslint .` (backend) | pass, no output |
| `npm run lint` (frontend) | pass |
| `npm test` (backend) | exit 1: npm placeholder "no test specified" (no tests exist) |
| `npm run dev` (backend) + `GET /health` | `{"success":true,"data":{"status":"ok"}}`; Mongo connected; Cloudinary warning |
| `npm run build` (frontend) | built in ~13s; warning: a chunk is > 500 kB |
| `uvicorn app.main:app` (AI) | exit 3: `Attribute "app" not found in module "app.main"` (main.py is a stub) |
| `docker compose up --build` | **not run**: Docker is not installed on this machine |
| Path check over CLAUDE.md | every referenced path exists (see end of session) |

**Findings beyond the original 8 gaps** (detailed in CLAUDE.md §9)
- `validate({ query: paginationQuery })` strips filter params, so `NotesPanel` shows every note in the org and the lead status filter does nothing.
- Pipeline stages are hardcoded in the frontend.
- `stageKey` is unvalidated outside `move-stage`.
- Three required or documented env vars are never read.
- Docker env values use `localhost`, and there is no `.dockerignore`.
- `activities.routes.js` and `notifications.routes.js` hold business logic.
- Raw reset and invite tokens are logged.

**Next**
1. Fix the filter-stripping bug in `validators.js` / the list routes, with the first backend test framework (CLAUDE.md rule 3).
2. Decide the open questions in CLAUDE.md §9 (product name, own-records-only, Vercel setup).
3. Add `.dockerignore` files and Compose-specific env values.
4. Build the AI service skeleton (`AI/app/main.py`) and the Express proxy.

### Interview angle: "Walk me through your architecture"
> The browser only ever talks to one origin, `/api/v1`, which Vite (in dev) or nginx (in Docker) proxies to an Express 5 API.
> Express owns all auth (15-minute JWT plus a rotating httpOnly refresh cookie), permissions (a role matrix mirrored in the UI) and business logic, and every query is scoped by the `orgId` from the token, which is what makes it multi-tenant.
> AI features are a separate FastAPI service that only Express may call, so auth and tenancy are enforced in one place before any prompt is built.
> That service reads MongoDB for RAG context but never writes. Express persists any AI output, so the data model has one writer and one audit trail.

---

## 2026-10-29 · S1.2: Enforce "own records only" (authorization bug)

**Goal:** members may change only records they own. Enforce it in the service layer on every write path and prove it with a role × action matrix.

**Policy decisions (yours):** members still can't delete at all (permissions table unchanged); the policy covers every owned resource; tests use Vitest + supertest + mongodb-memory-server.

**Changed**
- New `backend/src/policies/ownership.js`: `ownerField`, `scopeFor`, `canReassign`, `sanitizeWrite`, `missOrForbidden`.
- `crudService.js`:
  - Methods take `actor` (`req.user`).
  - update and remove are single scoped atomic queries.
  - create and update sanitize the body and check that a new owner is in the same org.
- Services:
  - `leadsService.convertToDeal` and `dealsService.moveStage` are now scoped. The deal lookup moved ahead of stage validation.
  - New `activitiesService.js`, which moves list, create and toggle out of the route. That clears one of the two layering exceptions.
- Routes:
  - They pass `req.user` and nothing else changed.
  - Lead, deal, contact and company schemas accept `ownerId`, which the policy drops for members.
- Frontend:
  - `canModifyRecord` added in `constants.js`.
  - Delete is gated by `can('crm','delete')` on six pages.
  - Save and Convert are disabled for members on others' records, and so is the task toggle.
- Tooling:
  - Backend `test` and `lint` scripts, `vitest.config.js` and `tests/`; frontend `test` script.
  - morgan is silenced when `NODE_ENV=test`.
- Docs: CLAUDE.md §2, §4, §5 (policy table), §6, §7 and §9.

**Verified**

| Check | Result |
|---|---|
| Backend `npm test`, **before** the fix | 15 failed / 119 passed. Members got 200 on others' records; activity `assigneeId` was writable by members; managers couldn't reassign; the policy module didn't exist yet |
| Backend `npm test`, after | **151 passed** in 6 files: matrix 64 + 1 count check, custom actions 24, cross-org 22, mass assignment 11, other resources 12, unit 17 |
| Frontend `npm test` | 8 passed |
| Lint (both), frontend build | clean |
| Grep for direct Lead/Deal/Activity/Contact/Company/Note calls | Every write is scoped. Remaining hits are read-only (`insightsService`), a scoped read (`activitiesService.list`), or `Deal.create` in convert, which runs after the scoped lead check |
| Live server (throwaway DB, dropped afterwards) | Member PATCH on the owner's lead: **403** `FORBIDDEN` envelope. Member GET: 200. Owner PATCH: 200. Unknown id: **404** |

**Next**
- Move `notifications.routes.js` logic into a service.
- Check `companyId`, `contactIds` and `entityId` against the org, the way owner fields now are.
- Fix the list-filter stripping (CLAUDE.md §9).

### Interview angle (STAR): "Tell me about an authorization bug you fixed"
- **Situation.**
  - A multi-tenant CRM where the role matrix's own comment promised that members could only change their own records.
  - Writing the project memory, I traced that claim through the code and found the CRUD factory filtered only by `orgId`.
  - So any member could edit or convert any colleague's leads, deals, contacts and tasks. Activity `assigneeId` was even writable, so a member could reassign tasks.
- **Task.**
  - Enforce ownership on every read and write path, not just the obvious PATCH routes.
  - Return the right status codes.
  - Prove it.
- **Action.**
  - **Red first.** I wrote an HTTP-level test matrix first: 4 roles × {list, get, update, delete} × {own, others'} for leads and deals, plus convert, move-stage and toggle, cross-org access on every `:id` route, and mass assignment. Run against the old code, it failed in 15 places.
  - **One policy module in the service layer.** I put the rule in `scopeFor()`, merged into the service layer's queries. Routes can't forget it, and the same code protects anything that isn't HTTP, such as a future AI action calling a service.
  - **Atomic scoped writes.** Each write is a single scoped query, `{ _id, orgId, ownerId }`, so there's no check-then-write race.
  - **404 vs 403.** Only after a miss does the code ask "does this id exist *in your org*?" If it does, the answer is 403; if not, 404. Another tenant's ids therefore look exactly like ids that never existed (no cross-tenant probing), while a colleague's record gets an honest 403.
- **Result.**
  - 151 backend tests, including the 64-case matrix, 24 custom-action cases and 22 cross-org cases. Every write path is covered.
  - A grep confirms no unscoped writes remain, and a live curl shows the 403 envelope.
  - The fix also introduced the project's first test framework and removed a route that held business logic.

---

## 2026-10-29 · S1.5: Type-safe JavaScript for the backend core (JSDoc + checkJs)

**Goal:** compile-time safety for the backend core using JSDoc checked by `tsc --checkJs` under `strict`, with no build step, no renames and no runtime dependencies.

**Setup decisions (yours):**
- N0 and S1.2 were committed first.
- Work is on branch `chore/jsdoc-typecheck`.
- A minimal backend CI job was added.
- lint-staged is deferred to S1.4.
- Zod schemas moved out of routes into `src/schemas/`.

**Folders covered, one commit each, all with typecheck clean and tests green**

| Folder | tsc errors fixed | Notes |
|---|---|---|
| setup | – | `backend/tsconfig.json`, `src/types` (AuthUser, ApiResponse&lt;T&gt;, …), `express.d.ts`, opt-in guard script, eslint-plugin-jsdoc, `.github/workflows/ci.yml` |
| `src/utils` | 29 | generic `apiResponse` / `paginate`; typed permission matrix |
| `src/policies` | 13 | literal unions for resource, owner field and action |
| `src/schemas` | – (new) | all 20+ route schemas moved verbatim; `idParam` 6 copies → 1; each exports a `z.infer` type |
| `src/models` | 1 | Mongoose 9 infers types from schema literals; `InferSchemaType` typedefs; `comparePassword` moved into `methods` |
| `src/services` | 133 | `crudService` is generic over the model's document type; services take the typed actor |
| **Total** | **176** | 31 files checked |

**Escape hatches:**
- 0 `any`, 0 `@ts-ignore`, 0 `@ts-expect-error`, 0 `@ts-nocheck`.
- 4 commented boundary casts (generic `T` in `crudService` ×2, env-sourced JWT secret and TTL).
- Plus 8 narrowing casts: 5 aggregate row types, the populated `orgId`, and `activityLabel`.

**Real bug found by the checker:**
- `leadsService.convertToDeal` and `dealsService.moveStage` read `org.pipelineStages` without checking that the org exists. A valid token whose org document is gone crashed with `TypeError` → 500.
- Fixed in its own commit (`fix(deals,leads)`), test first: `tests/missing-org.test.js` was red (500) and is now green (404).

**Verified**
- **After every folder:** `npm run typecheck` (exit 0), `npm run lint` (clean) and `npm test`. The suite was 151 tests until the missing-org fix added 2; it now stands at 153.
- **Deliberate error:** passing `orgId: 42` to `crud.create` gave `TS2322: Type 'number' is not assignable to type 'string'`. `npm run typecheck` exited 2; after the revert it exits 0.
- **Opt-in guard:** removing a `// @ts-check` header made `npm run typecheck` fail and name the file.
- **Smoke check:** auth, org admin and insights have no tests, so a one-off end-to-end run over HTTP covered register, login, refresh, invite/accept, teams, templates, dashboards, search, change and reset password. It passed, and the temporary file was deleted.
- **Not done:** `docker build` (Docker isn't installed here, and there's no build step to verify).

**Next**
- Check `src/middleware` and `src/routes` (the routes still destructure untyped `req.query`).
- Add a typecheck pre-commit hook in S1.4.
- Turn on branch protection so the `backend` check is required.
- Add permanent tests for auth and org admin.

### Interview angles
- **"Why not migrate to TypeScript?"**
  - We get the same compiler and the same `strict` checks, with zero build step: `node src/server.js` still runs the source, so deploys, Docker and stack traces are unchanged.
  - Each folder can still be renamed to `.ts` later, one folder at a time, because the types already exist.
- **"What does strict mode catch?"**
  - Implicit `any` (most of the 176), and nulls you didn't handle. That's the real bug: a `findById` result was used without a check.
  - Indexing that can miss (`noUncheckedIndexedAccess`), and literal-union misuse such as a typo'd role or resource.
- **"How do you keep types and validation in sync?"**
  - Zod is the single source of truth. Each schema in `src/schemas/` exports `z.infer<typeof schema>`, and services take that type.
  - Change the schema and the service signature changes with it, so the two can't drift.
- **"What are the limits of JSDoc types?"**
  - It's more verbose. You can't pass type arguments at call sites (hence the casts on `aggregate(...).exec()`), and generic library types like Mongoose's need occasional boundary casts.
  - Global augmentation still needs one `.d.ts`.

---

## 2026-10-29 · S1.1: Permanent tests for auth, org admin and dashboards

**Goal:** close Known Gap #8 by turning every flow smoke-checked by hand in S1.5 into permanent tests, reusing the existing harness. Tests only; no service changes.

**Changed** (branch `test/auth-orgadmin-insights`, cut from `chore/jsdoc-typecheck`)
- `@vitest/coverage-v8` and `npm run test:coverage`; `@types/supertest`; `tsconfig` now includes `tests/`, still opt-in per file.
- `tests/factories.js`, strict-checked with `// @ts-check`:
  - real-password users;
  - planted invite and reset tokens, stored hash-only exactly as the services do, so no test scrapes the dev-only `console.log` links;
  - refresh-cookie helpers, API `login`, and `sessionCount`.
- `tests/auth.test.js` (18), `tests/org-admin.test.js` (23), `tests/insights.test.js` (8).
- **Suspect behaviour pinned as-is (your call)**, marked `// suspect:` and listed in CLAUDE.md §9:
  - deleting an unknown team or template id returns 200;
  - an admin can change a peer admin's role, or their own.

**Verified**

| Check | Result |
|---|---|
| `npm test` | **202 passed** in 10 files (was 153) |
| `npm run lint`, `npm run typecheck` | clean; a planted error in `factories.js` was caught, then removed |
| Mutation: `refresh` made non-atomic (with a 20 ms window) | the concurrent-refresh test fails: `[200, 200]` instead of `[200, 401]` |
| Mutation: `resetPassword` stops wiping refresh tokens | the all-devices test fails: 2 sessions instead of 0 |
| Mutation: `removeMember` loses its owner guard | the owner-removal test fails: 200 instead of 404 |
| Mutation: open-pipeline `$match` loses `orgId` | totals and isolation tests fail: 10449 vs 450 / 9999 |

**Coverage, `src/services`** (`npm run test:coverage`)

| File | Lines before → after | Branches | Functions |
|---|---|---|---|
| authService.js | 1.8% → **100%** | 93.5% | 100% |
| orgAdminService.js | 1.5% → **100%** | 62.5% | 100% |
| insightsService.js | 5.9% → **100%** | 81.8% | 100% |
| crudService.js | 100% | 100% | 100% |
| leadsService.js | 100% | 85.7% | 100% |
| dealsService.js | 80.0% | 68.8% | 100% |
| activityService.js | 66.7% | 30.0% | 100% |
| activitiesService.js | 40.9% | 15.0% | 66.7% |
| **src/services total** | **91.9%** | **69.0%** | **98.3%** |

`aiProxyService.js` shows 100% because it's an empty stub, so it's left out of the table.

**Next**
- Test `activitiesService.list` (type, status, assignee and date-range filtering for tasks and calendar).
- Fix the pinned suspect behaviour test-first (flip each test), and fix the list-filter stripping from CLAUDE.md §9.

### Interview angle: "How do you know your tests actually test something?"
> Coverage only says a line ran, not that a wrong line would be caught. So for the properties that matter (refresh-token rotation under a race, logout-everywhere on password reset, owner protection, tenant isolation in aggregations), I deliberately broke the service code and watched the specific test go red with a meaningful diff, then reverted. Four mutations, four catches.

---

## 2026-10-30 · S1.1b: Close the S1.1 suspects

**Goal:** fix the three behaviours S1.1 pinned as suspect, cover `activitiesService.list`, drop the empty AI stub from coverage, and get CLAUDE.md under 250 lines.

**Policy decisions (yours):**
- Granting admin is owner-only, like revoking it.
- Removing yourself is blocked, like changing your own role.
- Targeting the owner stays 404.

**Changed** (branch `fix/s1.1b-suspects`, cut from `test/auth-orgadmin-insights`)
- **New `backend/src/policies/membership.js`:**
  - Only the owner grants, revokes or removes admin; nobody acts on themselves.
  - `orgAdminService.updateMemberRole` and `removeMember` now take `actor`, and each does one role-scoped atomic write.
  - On a miss, `memberMissOrForbidden` returns 404 (no such member, or the owner) or 403. Routes only pass `req.user`.
- **Deletes:** `deleteTeam` and `deleteEmailTemplate` match the sub-document id inside the `$pull` write, so an unknown id is a 404.
- **New tests:**
  - `tests/activities-list.test.js` (13);
  - a role-policy table in `tests/org-admin.test.js` (10 role changes + 6 removals);
  - `tests/membership.unit.test.js` (6).
- `aiProxyService.js` is excluded from coverage until S2.2.
- **Docs split:** the JSDoc and testing conventions moved to `docs/conventions.md`; findings, open questions and a dated "Resolved" table moved to `docs/known-issues.md`. CLAUDE.md is 294 → 246 lines.

**Verified**

| Check | Result |
|---|---|
| Role policy, red first | 7 failed before the fix (every denial case), all green after |
| Deletes, red first | 3 failed (200 instead of 404), all green after |
| Mutation: `list` always uses `startAt` | 5 activities tests fail, then reverted |
| `npm test` | **237 passed** in 12 files (was 202) |
| `npm run lint`, `npm run typecheck` | clean |
| `grep suspect` in `src/` and `tests/` | nothing left |

**Coverage, `src/services`** (`aiProxyService.js` excluded)

| File | Lines | Branches | Functions |
|---|---|---|---|
| activitiesService.js | 40.9% → **100%** | 95.0% | 100% |
| authService.js | 100% | 93.5% | 100% |
| crudService.js | 100% | 100% | 100% |
| insightsService.js | 100% | 81.8% | 100% |
| leadsService.js | 100% | 85.7% | 100% |
| orgAdminService.js | 100% | 66.7% | 100% |
| dealsService.js | 80.0% | 68.8% | 100% |
| activityService.js | 66.7% | 30.0% | 100% |
| **total** | **97.5%** (was 91.9%) | **79.5%** (was 69.0%) | **100%** (was 98.3%) |

**Next**
- The list-filter stripping bug (`docs/known-issues.md`) is the most user-visible open bug.
- Branch coverage is still lowest in `activityService.labelFor` and `dealsService`'s won/lost paths.

## 2026-10-30 · S1.3: Frontend tests + one end-to-end test

**Goal:**
- Component tests for the session plumbing and permission-gated UI.
- One Playwright flow covering the core sales loop.
- Member-management UI that matches the S1.1b backend rules, with a visible error when the API refuses a change.
- `// @ts-check` test helpers.

**Bugs found, each fixed test-first**
1. **Backend:** an admin could still mint admins by inviting with `role: 'admin'`. `inviteMember` now takes `actor` and calls `assertCanAssign` (403).
2. **Settings → Members:** role and remove controls appeared on your own row and, for admins, on peer admins, with "Admin" offered as a role.
3. **Silent failures:** a 403 on role change or remove showed nothing. There was no shared error display at all.

**Changed** (branch `test/s1.3-frontend`, cut from `fix/s1.1b-suspects`)
- **Tooling:**
  - Vitest + jsdom + Testing Library + user-event + MSW, with v8 coverage over `src/api` and `src/context`.
  - `tsconfig.json` and `npm run typecheck` (opt-in `// @ts-check`, as in the backend).
  - Playwright.
  - CI now runs `frontend` and `e2e` jobs.
- **Typed helpers** in `frontend/tests/`: an MSW server with envelope builders, role factories, and `renderWithProviders`. The helper restores the session through a mocked refresh behind the real `ProtectedRoute`.
- **`constants.js`** is now `// @ts-check` and mirrors `membership.js` (`manageableRoles`, `canManageMember`). `hasPermission` uses `Object.hasOwn`, so keys like `constructor` can't match.
- **New `components/ErrorAlert.jsx`** (`role="alert"`) and `apiErrorMessage()`, used by the Members tab, AuthPages and the password form.
- **a11y fixes the tests needed:**
  - linked labels on the lead and deal forms;
  - accessible names on the role selects and on the remove and delete icons;
  - `StatCard` is a named group.
- **e2e infrastructure:**
  - `backend/scripts/e2e-server.js` runs the API on in-memory Mongo.
  - `vite.config.js` reads `VITE_PROXY_TARGET`, which affects dev-server config only.

**Verified**

| Check | Result |
|---|---|
| Invite fix, red first | `expected 201 to be 403`, then green |
| Members tab, red first | admin view (own and peer-admin rows) and all three 403-display tests failed; green after |
| Mutation: `refreshPromise ??=` → `=` | single-refresh test fails, `expected 3 to be 1`; reverted |
| Mutation: drop the `hasBootstrapped` guard | both StrictMode restore tests fail, `expected 2 to be 1`; reverted |
| Frontend `npm test` | **73 passed** in 6 files (was 8 in 1) |
| Backend `npm test` | **238 passed** in 12 files |
| `npm run e2e` | passed twice in a row (3.2s each) |
| Lint and typecheck, both packages | clean |

**Coverage, frontend**

| File | Lines | Branches | Functions |
|---|---|---|---|
| src/api/client.js | 100% | 100% | 87.5% (the no-op default `onUnauthorized`) |
| src/context/SessionContext.jsx | 100% | 91.7% | 100% |

**Gotcha:** on Windows, Playwright stops its web servers with `taskkill`. In a shell without `C:\Windows\System32` on `PATH` (this agent's Git Bash), the run passes and then hangs on teardown. This is documented in `docs/conventions.md`.

**Next**
- Mutation error UI everywhere else (S1.4 found it missing). Leads and Pipeline `mutateAsync` failures are still unhandled rejections.
- The list-filter stripping bug is still the most user-visible open bug.
- Opt more frontend files into `// @ts-check`, one folder at a time.

## 2026-10-30 · S1.3b: Fix the three user-visible bugs found in S1.3

**Goal:** fix at the root, test-first:
- list filters that did nothing;
- failed saves that showed nothing;
- pipeline stages hardcoded on the frontend.

All three are now in the Resolved table in `docs/known-issues.md`.

**Changed** (branch `fix/s1.3b-user-visible-bugs`, cut from `test/s1.3-frontend`)

| Commit | What |
|---|---|
| `83b0e08` | **Backend:** strict per-resource `listQuery()` specs; unknown or invalid filters are 400. Notifications handlers move into `notificationsService` and honour `?read=`. `validate()` names the field in each message. |
| `20d2f49` | Frontend contract tests: the Leads status and search params, and NotesPanel's `entityType`/`entityId`. |
| `9c445a9` | `useMutationError` + `ErrorAlert` on Leads and Pipeline. `apiErrorMessage` is status-aware. A partial Pipeline save resyncs, and a retry doesn't move the stage again. |
| `93f1cf9` | `usePipelineStages()`: the org's stages, in order, in Pipeline and the Dashboard funnel. `PIPELINE_STAGE_DEFAULTS` removed. |
| `5d226fe` | An unhandled MSW request now fails the test. Before, 7 tests ran with a missing handler and stayed green. |

### Interview angle (STAR): "Tell me about a bug where the system failed silently"

- **Situation:**
  - On Leads, picking "qualified" in the status filter changed nothing: every lead still showed.
  - Every lead's or deal's Notes panel showed **every note in the org**, not just that record's.
  - The same happened for every list filter on six resources (leads, deals, contacts, companies, notes, notifications).
  - Nothing errored anywhere, so nobody had noticed.
- **Task:** find the layer that lost the filters, fix it once for all six resources, and make bad input impossible to ignore.
- **Action:**
  - Traced the request through the UI, the axios client, the route, the Zod schema and `buildListQuery`. The UI sent the right params, and the services already declared `filterableFields`.
  - The root cause was the **validation layer**. Every list route used one shared `paginationQuery`, a non-strict `z.object`, which **strips unknown keys**. The filters were deleted before the service ran.
  - Replaced it with `listQuery(spec)`. Each resource has one spec (allowlisted filters, sort fields, search, date range) that builds a `.strict()` schema and also feeds the service's filterable and sortable fields, so the two can't drift again.
  - Filter values are typed scalars, so `status[$ne]=x`, repeated keys and objects can't reach Mongo.
- **Result:**
  - Filters work on all six resources.
  - Unknown keys, bad values, operators, repeated keys, bad sorts and `?q=` where there is no search all return **400 `VALIDATION_ERROR` naming the field**.
  - **58 tests prove it:** 55 backend (54 red before the fix) and 3 frontend contract tests.
  - Mutation check: removing `.strict()` turns 15 of them red.

**Why a silent ignore is worse than a 400:**
- An ignored filter returns a *plausible wrong answer*: all leads instead of qualified ones, every note instead of one record's. Users act on it, and nothing in logs or monitoring notices.
- A 400 fails loudly at the first request: in a test, in development, or in the client's error handling.
- An ignored filter defaults to the widest result. Here that stayed inside the org (`orgId` scoping held, and members may read
  every note), but on a resource with tighter read rules the same pattern would be a data-exposure bug.

**Verified**

| Check | Result |
|---|---|
| Filters, red first | 54 of 55 backend tests red (filter returned all rows; unknown key returned 200) |
| Failed saves, red first | 24 red plus 15 unhandled rejections (Leads 14, Pipeline 10) |
| Stages, red first | 4 red (6 hardcoded stages where the org has 5 custom ones) |
| Mutation: drop `.strict()` | 15 filter tests fail |
| Mutation: drop `useMoveStage`'s refetch | partial-failure test fails |
| Mutation: drop the retry guard | `expected 2 to be 1` (stage moved twice) |
| Mutation: drop the stage select's remount key | slow-stages test fails (Save would move the deal to the first stage) |
| Backend `npm test` | **293 passed** in 13 files (was 238) |
| Frontend `npm test` | **107 passed** in 10 files (was 73) |
| `npm run e2e` | passed |
| Lint and typecheck, both packages | clean |

**Found along the way**
- I first added an extra list refetch after a failed Pipeline save. A mutation check showed it was redundant: the move's own `onSuccess` already refetches. Removed.
- S1.3's claim that unhandled requests fail the test was wrong (see `5d226fe`). The docs are corrected.

**Next**
- Error UI for the remaining forms (Contacts, Companies, Tasks, Calendar, Notes, Settings): S1.7 extends `useMutationError`.
- `stageKey` on deal create and update is still not checked against the org's stages (`docs/known-issues.md`).
- The Kanban board (S2.7) is where optimistic stage moves, with rollback, belong.

## 2026-10-30 · S1.3c: Validate stageKey against the org's stages

**Goal:** on deal create, update and move-stage, reject a `stageKey` that isn't in the requesting org's `pipelineStages`, with 400 `VALIDATION_ERROR` naming the field. The check lives in `dealsService`.

**Your three changes, and how each landed**
1. **PATCH bypass: the "no frontend call sends it" case applied.**
   - Pipeline's two-call save strips `stageKey` before `PATCH /deals/:id` (`const { stageKey, ...rest } = values`), and nothing else updates deals.
   - A new frontend test pins this: the PATCH body never has `stageKey`, with or without a stage change.
   - So `update` refuses `stageKey` with `stageKey: use PATCH /deals/:id/move-stage to change a deal's stage.`
2. **Default stage:** creating without `stageKey` used to be a 400, because the schema required it. It now starts in the org's first stage by `order` (`new` by default; `discovery` in the custom test org, whose stages are stored out of order).
3. **Field details:** the error envelope has no field-details slot (`ApiError` is `{ code, message }`), and S1.3b's list-filter errors name the field with a `field: ` message prefix. Stage errors use the same `stageKey: …` prefix; the envelope is unchanged.

**Changed** (branch `fix/s1.3c-stagekey`, cut from `fix/s1.3b-user-visible-bugs`, commit `8581e26`)
- `dealsService`:
  - `stagesOf(orgId)` loads the stages once and returns 404 if the org is gone;
  - `stageIn(stages, key)` is the one check;
  - `create` and `update` are new;
  - `moveStage` reuses the org it already loads and still checks access first.
- Routes call `dealsService.create`/`update`; `dealCreate.stageKey` is optional.
- move-stage's code is `INVALID_STAGE` → `VALIDATION_ERROR`; the one frontend mock was updated.

**Verified**

| Check | Result |
|---|---|
| `tests/deal-stages.test.js`, red first | 8 of 12 red: create accepted unknown and other-org keys (201), a missing stage was a 400, PATCH accepted `stageKey` (200), move-stage used `INVALID_STAGE` |
| Mutation: drop the stage check in `create` | 2 tests fail |
| Mutation: first stage by array position instead of `order` | `expected 'demo' to be 'discovery'` |
| Backend `npm test` | **305 passed** in 14 files |
| Frontend `npm test` | **109 passed** (the 2 new PATCH guard tests passed first time, which is the evidence for case 1) |
| `npm run e2e` | passed |
| Lint and typecheck, both packages | clean |

**Docs:** `docs/known-issues.md` moves the `stageKey` gap to Resolved. Open findings:
- the hardcoded `won`/`lost` keys (still open);
- the two-call Pipeline save (open for S2.7);
- **new:** creating a deal directly in `won`/`lost` skips the close (status, `closedAt`, log, notification). Found here, not fixed: it's outside this brief.

**Next:** decide whether `create` should route a won/lost start stage through the close logic, or refuse it.

## 2026-10-30 · S1.3d: Close logic on create

**Goal (your decision):** creating a deal in a closing stage (`won` or `lost`) runs the same close logic as move-stage. That logic now lives in exactly one helper.

**Base branch:** the brief said `main`, but `main` (`daf65ec`) has none of the S1.x stack. You chose to stack on `fix/s1.3c-stagekey` instead, so the branch is `fix/s1.3d-close-on-create` from `2c1f2c8`.

**Changed** (commit `b0cdd6a`)
- **`applyStageTransition(deal, fromKey, toStage, actor, { wonLostReason })` in `dealsService`.** It is the only code that sets `status`/`closedAt`, writes the stage audit entry and sends the won/lost notification. `moveStage` and `create` both call it.
- **Logging rule:**
  - A move logs `move-stage` (unchanged).
  - A creation is already logged by the CRUD factory (`create`), so only a creation that *closes* the deal adds a `close` entry. A creation in an open stage adds nothing.
  - So "one activity log entry" in the brief is read as one close entry, alongside the usual create entry.
- **Closing keys:** `won`/`lost` stay hardcoded, now named `CLOSING_KEYS` (open for S2.7).

**Verified**

| Check | Result |
|---|---|
| Create in won/lost, red first | 3 red (`expected 'open' to be 'won'`, likewise for `lost` and the custom org) |
| Create in an open stage | `['create']` only; no `closedAt`, no notification |
| move-stage characterization (new) | close with the reason kept, one `move-stage` entry, one notification to the owner; reopen clears `closedAt`. Passed before and after the extraction. |
| Mutation: log every creation | open-stage test fails (`['create', 'close']`) |
| Backend `npm test` | **311 passed** in 14 files |
| Frontend `npm test` | **109 passed** |
| `npm run e2e` | passed |
| Lint and typecheck, both packages | clean |

**Found, not fixed:** `POST /leads/:id/convert` accepts any `stageKey` and calls `Deal.create` directly, so it skips both the org-stage check (S1.3c) and the close logic (S1.3d). The UI never sends a stage on convert. This is now in `docs/known-issues.md`.

**Next:** route conversion through `dealsService.create` (or the same two checks), and keep it logging `convert`.

## 2026-10-31 · S1.3e: Lead convert goes through dealsService.create

**Goal:** `POST /leads/:id/convert` makes its deal through `dealsService.create`, so the org-stage check, the default first stage and close-on-create all apply. Its two writes must be atomic.

**Decision (yours):** a replica set everywhere, because MongoDB transactions need one. Your local `:27017` (8.3.4) was standalone, as were the test and e2e in-memory servers and docker-compose. Only Atlas was already a replica set.

**Changed** (branch `fix/s1.3e-convert-via-create`, from `fix/s1.3d-close-on-create`)

| Commit | What |
|---|---|
| `2fd6b12` | Tests (`MongoMemoryReplSet`) and the e2e API run a one-node replica set. docker-compose runs `--replSet rs0`, initiates it from the healthcheck, and starts the api only when mongo is healthy. Playwright's Vite start timeout goes from 60s to 120s. |
| `18bc2a6` | `convertToDeal` calls `dealsService.create` inside `Lead.db.transaction()`, and marks the lead with a conditional `updateOne` (`status != converted`). An optional `session` is threaded through `crudService.create`, `dealsService.create`, `applyStageTransition`, `logActivity` and `notify`, so log entries and notifications roll back too. |

**Did converting do two writes?** Yes: `Deal.create`, then `lead.save()`, then a log entry and a notification, all with no transaction. Two real failure modes, both reproduced red before the fix:
- If the lead write failed after the deal was created, an **orphan deal** was left behind.
- **Two parallel converts of one lead created two deals** (`[201, 201]`).

**Behaviour now**
- An unknown or other-org `stageKey` gives 400 `VALIDATION_ERROR` (`stageKey: …`), and the lead stays unconverted.
- With no `stageKey`, the deal goes in the org's first stage by `order`.
- Converting into `won`/`lost` closes the deal: status, `closedAt`, a `close` entry and the won/lost notification.
- The lead's `convert` entry and the "lead was converted" notification are kept. The deal also gets the factory's usual `create` entry, so the deal's trail reads `create` (+ `close`).
- The deal still goes to the lead's owner.
- Of two parallel converts, one returns 201 and the other 400 `ALREADY_CONVERTED`; the loser's deal is rolled back.

**Verified**

| Check | Result |
|---|---|
| `tests/lead-convert.test.js`, red first | 7 of 10 red (the 3 that passed were the default-stage and owner cases, which conversion already handled) |
| Mutation: run without the transaction | the forced-failure test (orphan deal) and the parallel test (2 deals) fail |
| Existing suite on replica sets | unchanged, all pass |
| Backend `npm test` | **321 passed** in 15 files |
| Frontend `npm test` | **109 passed** |
| `npm run e2e` | passed twice in a row, after one Vite start timeout when run straight after both unit suites (now 120s) |
| Lint and typecheck, both packages | clean |

**Other places that create a Deal directly:** none in `backend/src`. Searched for `Deal.create`, `insertMany`, `insertOne`, `bulkWrite`, `new Deal(`, upserts and raw `deals` collection writes. The only remaining `crud.create` call for deals is inside `dealsService.create`. The AI service has no deal writes (it's stubs). Direct `Deal.create` remains only as seed data in tests (`helpers.js`, `deal-stages`, `insights`, `list-filters`).

**Not verified:** docker-compose's replica set. Docker isn't installed here, so it's recorded in `docs/known-issues.md`.

**For you:** your local `:27017` is still standalone, so converting a lead fails in `npm run dev` until you make it a one-node replica set (steps in CLAUDE.md §6, "Replica set").

**Next:** start Compose once on a machine with Docker. Consider routing `crud.create` for deals so it can only be called through `dealsService.create` (e.g. stop exporting `crud`).

---

## 2026-10-31 · S1.4: Code quality and PR hygiene

**Goal:** consistent formatting, strict lint, one error middleware, structured request logging and a PR workflow, with
no behaviour change. Worked directly on `main` (S1.3e merged as PR #3 first), pushing after every commit that passed
the gate.

**Changed** (20 commits including this docs one, all on `main`)

| Commit | What |
|---|---|
| `8eabd57` | `.gitattributes`: `* text=auto eol=lf` plus binary types. The index was already all LF, so the renormalise changed nothing and has no commit of its own |
| `0d55163` | `.editorconfig` |
| `3019024` | Root `package.json` (tooling only), Prettier config, root `lint` / `typecheck` / `format` scripts |
| `501ccc1`, `1dffe3f` | husky + lint-staged pre-commit gate (moved up from the plan's slot 9); the second commit fixes its typecheck task, which failed to spawn on Windows |
| `242fdc8`, `5fb34b0` | Prettier over the repo (60 files), then `.git-blame-ignore-revs` |
| `652b6db`, `39a02aa` | Import sort, then the lint rules. Swapped from the plan so lint passes at every commit |
| `83be692`, `f9305cf` | ruff config for `AI/`; CI `repo` job (format check, ruff) |
| `344e8f3` | One error middleware: `notFoundHandler` forwards an `AppError`, one `sendError()`, shared `zodIssuesMessage()`, `asyncHandler` in auth routes |
| `0c7e3f9` | pino-http instead of morgan: one JSON line per request, request id (also `X-Request-Id`), redaction |
| `da30444`, `ec0a26f` | `activityService` → `activityLogService`; `labelFor` tests (66.7% → 100% lines) |
| `ca229e5` | Dead code: `multer`, `cloudinary` and its config, 7 unused frontend exports; shared `hashToken` |
| `723f0c8` | ~30 stale or misleading comments |
| `f4454c0` | `SettingsPage.jsx` (517 lines) → shell + one file per tab |
| `001362c` | PR template, `CONTRIBUTING.md` |

**The pre-commit gate.** Staged JS gets ESLint `--fix --max-warnings 0` and its package's typecheck; staged Python gets
ruff check and format; everything gets Prettier. Every check was shown blocking a commit with a planted file: a lint
error, a `TS2322` type error in each package, and a ruff `F821`. A clean file went through. The first version reported
"blocked" for the type error, but the block came from a spawn failure (`npm` is `npm.cmd` on Windows), not from `tsc`.
Re-testing by reading the actual error is what caught it (`1dffe3f`).

**Logging, as verified on real output.** A probe sent an `Authorization` header, a refresh cookie, a query string and a
password in a malformed body; none of them appeared in any log line. Two problems surfaced and were fixed before the
commit:
- body-parser's `SyntaxError` carries the raw body, so `err.body` is redacted;
- the logger ran after `express.json()`, so a parse failure had no request line or id. It now runs first.

`route` (the matched pattern) was dropped in favour of `path`: Express resets `req.baseUrl` once a handler fails, so
most error lines would have said `/:id`.

**Verified** (after every commit: backend, frontend, lint, typecheck, format; e2e before the error-middleware and
logging commits and at the end)

| Check | Result |
|---|---|
| Backend `npm test` | 321 → **333 passed** (12 new `labelFor` tests; the 321 unchanged) |
| Frontend `npm test` | **109 passed**, unchanged |
| `npm run e2e` | passed (baseline, error middleware, logging, final) |
| `npm run lint` (root) | ESLint zero warnings in both packages, ruff clean |
| `npm run typecheck`, `npm run format:check` | clean |
| Error bodies before/after the middleware refactor | byte-identical for 404, malformed JSON (500) and a validation error |

**Not changed on purpose:** the two dev-only token `console.log`s (until S2.6), the one-line stub files (planned work,
CLAUDE.md §9), and every status/code/message, including the wrong ones logged below.

**Found and logged, not fixed** (`docs/known-issues.md`): the error-contract group for S1.4b (malformed/oversized
JSON → 500, 429 as HTML, unknown `/api/v1` path → 401 for guests, raw Mongoose `ValidationError` message, `CastError` →
500); the frontend-polish group for S1.7 (Members crash on a failed query, filters not resetting the page,
`GlobalSearch` stale closure); the refresh cookie's hardcoded `maxAge`; and `registerOrg` writing three documents
outside a transaction.

**Next:** S1.4b (error contract), then S1.7.

### Interview angle: "How do you handle errors in your API?"
> Services throw a typed `AppError` (status, code, safe message), and validation failures become `VALIDATION_ERROR` with `field: message`, so routes never build error JSON.
> One Express error middleware maps `AppError`, Zod, Mongoose and duplicate-key errors to one `{ success: false, error: { code, message } }` envelope; anything else is a 500 with a generic message.
> Unknown errors are logged with the request's id, which the client also gets as `X-Request-Id`, so a user's report leads straight to the log line, and nothing internal leaks to the response.

### Interview angle: "What makes a good PR?"
> One logical change a reviewer can hold in their head: a refactor never hides a behaviour change, and mechanical diffs (formatting, renames) ship apart.
> It says what and why, and proves how it was tested: the failing test first, the commands run and their output.
> It leaves the codebase honest: docs updated where the change makes them wrong, and bugs found along the way logged as issues instead of fixed in passing.

---

## 2026-10-31 · S1.4b: Tenant-safe references, transactional signup, error contract

**Goal:** close the S1.4 findings that change behaviour: cross-org references (security, first), non-atomic signup,
the deals `crud` bypass, the error contract and dead config. Worked on `main`; GitHub issues #5–#25 created first
(labels `bug`, `security`, `tech-debt`, `s2-planned`), and each fix commit says `Fixes #N` / `Refs #N`.

**Commits** (all pushed to `main`)

| Commit | Change | Issue |
|---|---|---|
| `ec78fed` | `assertReferencesInOrg` on every client-written reference | refs #15 |
| `f9b29d7` | `scopedPopulate` on every populate of tenant data | fixes #15 |
| `fd980be` | read-only `scripts/audit-references.js` | refs #15 |
| `97eb052` | `registerOrg` and `acceptInvite` each in one transaction | fixes #14 |
| `b0408cb` | `dealsService` no longer exports `crud` | fixes #17 |
| `db74807` | malformed JSON 400, oversized body 413 | fixes #5 |
| `59559c0` | 429 in the envelope, `RATE_LIMITED` | fixes #6 |
| `507082b` | one router per prefix: unknown `/api/v1` paths are 404 | fixes #7 |
| `41ce061` | Mongoose `ValidationError` / `CastError` → 400 `field: message` | fixes #8, #9 |
| `715eaa5` | remove `JWT_REFRESH_SECRET`, `AI_SERVICE_URL` (back in S2.2) | refs #16 |
| `921be14` | refresh cookie lifetime follows `REFRESH_TOKEN_TTL`, checked at boot | fixes #16 |

**Every reference field** (grep of `ref:` / `ObjectId` in `src/models`):

| Field | Written by | Now |
|---|---|---|
| Lead, Contact, Deal `companyId` | client | checked against the org (Company) |
| Deal `contactIds[]` | client | checked, ids deduped first (Contact) |
| Note `entityId` | client, create only | model from `entityType` via allowlist, then checked |
| Activity `linkedTo.entityId` | client | model from `linkedTo.entityType` via allowlist, then checked |
| Organization `teams[].memberIds[]` | client (`updateTeam`) | checked (User) |
| `ownerId` (Lead, Contact, Company, Deal), Activity `assigneeId` | client | already checked (`INVALID_OWNER`, S1.2) |
| `orgId` everywhere, Note `authorId`, Log `userId`, Lead `convertedToDealId`, Deal `convertedFromLeadId`, Organization `ownerId` | server only, from same-org documents | unchanged |

No model has soft delete; `references.unit.test.js` fails if one gains a soft-delete field, so the check gets updated with it.

**Every populate** (grep of `populate`), all now `match: { orgId }` through `scopedPopulate`:
- `companyId`: leads, contacts and deals (CRUD factory list and getById)
- `contactIds`: deals
- `authorId`: notes
- `assigneeId`: the activities factory and `activitiesService.list`
- `teams.memberIds`: `listTeams`
- `userId`: the activity log (`notificationsService`) and the dashboard's recent activity (`insightsService`)
- **Left unscoped on purpose:** `authService`'s `user.populate('orgId')`, which loads the user's own Organization (it has no `orgId` field).

**Audit of the local dev DB** (`node scripts/audit-references.js`, `MONGO_URI` = `localhost:27017/nimbus-crm`): **0
cross-org, 0 dangling**, but only because the database is empty. Every collection exists and holds 0 documents, so 0
references were checked. On a database with data it reports per field. Its test proves it finds seeded cross-org and
dangling references and that it sends nothing but `find` commands.

**Signup.** A forced user-write failure used to leave an orphan org, and a forced session-write failure left both the org
and the user. Two parallel accepts of one invite gave `[200, 409]`, stopped only by the unique email index. Now each
signup is one transaction, and the parallel accepts give `[200, 400 INVALID_INVITE]`.

**Error contract** (all in `errorHandler`, except the 429 handler and the router mounts):

| Before | After |
|---|---|
| `{bad` body → 500 | 400 `VALIDATION_ERROR` `body: malformed JSON.` |
| 200 kB body → 500 | 413 `PAYLOAD_TOO_LARGE` |
| 429 `text/html` | 429 envelope, `RATE_LIMITED` |
| `GET /api/v1/nope` as a guest → 401 | 404. An unknown path under a resource (`/api/v1/leads/x/y`) is still 401 for a guest, documented in CLAUDE.md §3 |
| `Lead validation failed: name: Path \`name\` is required., …` | `name: is required; orgId: is required; …`, sorted |
| `CastError` → 500 | 400 `id: invalid id` (or `companyId: invalid id`, `value: invalid value`) |

**Verified**

| Check | Result |
|---|---|
| New tests, red first | 14 reference writes accepted (201/200); 10 populated reads leaked org B data; 3 of 4 signup cases; 2 body, 1 rate-limit, 5 unknown-path, 4 Mongoose, 2 TTL tests |
| Mutation: factory check disabled | 13 of 18 reference tests fail (the team test still passes, since `updateTeam` calls the helper directly) |
| Backend `npm test` | 333 → **414 passed** in 24 files (the 333 unchanged) |
| Frontend `npm test` | **109 passed** |
| `npm run e2e` | passed before each error-contract commit and at the end |
| Lint, typecheck, format | clean |

One gate run stalled: the backend suite took 1,124 s instead of about 40 s, apparently competing with a second run. It
was stopped and rerun clean, and nothing was committed from it.

### STAR: "Tell me about a security bug you found and fixed"
**Situation.** Nimbus CRM is multi-tenant. Every query is scoped by the `orgId` in the JWT, and S1.2 had added
"own records only". But the *values* of reference fields were never checked: a `companyId` was any valid ObjectId.

**Task.** Find every stored reference and every `populate()`, and make sure no request can read another org's data through
one, including references already in the database.

**Action.** I wrote the tests first, as an attacker would.
- A member of org A, using only their own records, sent:
  ```http
  PATCH /api/v1/leads/<a lead they own>
  Authorization: Bearer <org A member's token>
  Content-Type: application/json

  {"companyId": "<org B's company _id>"}
  ```
  The response was 200. Then:
  ```http
  GET /api/v1/leads/<same lead>
  ```
  That returned `"companyId": { "_id": "<org B id>", "name": "<org B's company name>" }`, org B's data in org A's response.
- The same worked for:
  - `contactIds` on a deal (org B's contact names);
  - `assigneeId` on tasks and `authorId` on notes (org B users' names);
  - for an admin, team `memberIds` (`GET /org/teams` returned org B users' **names and emails**).
- The attacker needs org B's ids. The API never hands them out, but ObjectIds are timestamp-ordered, not secret, and
  they turn up in URLs, screenshots and support tickets. Ids are not an access control.

The fix has two layers in one module, [references.js](../backend/src/policies/references.js):
- **On write**, `assertReferencesInOrg`:
  - one count per field, over deduped ids, scoped by `orgId`;
  - polymorphic types are checked against an allowlist before a model is chosen;
  - a missing id and another org's id get the same 400, so existence doesn't leak.
- **On read**, `scopedPopulate` adds `match: { orgId }` to every populate, so a bad reference that is *already stored*
  populates as `null` instead of leaking.
- A read-only audit script finds such stored references so they can be fixed deliberately.

**Result.**
- 24 reference tests failed before the fix and pass after it; disabling the check makes 13 of them fail again.
- No populate can cross the tenant boundary, even with bad data in the database.
- The local dev database audits clean (it's empty).
- The lesson: tenant scoping has to cover every id a request *names*, not just the documents it queries.

**Next:** S1.7 (#10–#13). Run `audit-references.js` against any database that holds real data before deploying.

---

## 2026-11-01 · S1.6-lite: Finish CI

**Goal:** add what CI was missing: a Docker job that proves the compose stack and its replica set (#21), a coverage
gate, an AI job, concurrency and caching, README badges and [docs/ci.md](ci.md).

**How Docker was done without red commits on `main`.**
- Commits 1–2 went on a short-lived `ci/docker` branch, run with `gh workflow run ci.yml --ref ci/docker` (run
  41229131461). It was green on the first attempt.
- `main` was then fast-forwarded to the branch (`git merge --ff-only`), and the branch was deleted locally and on GitHub.
- The push also triggered its own run on the branch, which was green too.

**Commits** (all on `main`, each gated by the pre-commit hook, CI green for every one)

| Commit | Change |
|---|---|
| `68b2463` | compose: optional `env_file`s, container values in `environment` (`MONGO_URI` with `replicaSet=rs0`, `CLIENT_ORIGIN`, `NODE_ENV=development`, a dev-only JWT secret), a healthcheck that waits for PRIMARY, AI behind the `ai` profile |
| `72e51fb` | `docker` job + [docker-smoke.sh](../scripts/ci/docker-smoke.sh), `workflow_dispatch` (fixes #21) |
| `0950524` | production refuses a missing, short (< 32) or placeholder `JWT_ACCESS_SECRET` |
| `baaf502` | notification tests: `notificationsService` 66.7% → 100%; `src/services` 98.25% → 99.65% (no bug found) |
| `403942c` | coverage gate: `src/services` lines ≥ **98.65%** (99.65 − 1), backend job runs `test:coverage` |
| `5f3aa3b` | `ai` job: ruff check, ruff format, pytest (placeholder until S2.1); ruff out of `repo` |
| `b578538` | concurrency group per ref with cancel-in-progress; npm cache on e2e |
| `f29a3b4` | README: CI badge and static coverage badge |

**The docker job's own output** (run 41229131461):
```
Container ai-crm-mongo-1  Healthy
member 0: PRIMARY
GET http://localhost:8080/api/v1/nope -> NOT_FOUND
POST /leads/6ae6322d9f87dfa49fecaa4f/convert -> 201
deal 6ae6322d9f87dfa49fecaa51 convertedFromLeadId=6ae6322d9f87dfa49fecaa4f; lead status=converted
```

**Choices**
- **Static coverage badge:** a live one needs the number published somewhere (a gist and a token secret, or a bot
  commit), and the gate already catches a real drop.
- **Compose's `api` runs `NODE_ENV=development`:** the new production check would rightly refuse compose's dev secret.
  A real deployment uses the image's `production` default and must supply a real secret.

**Verified**

| Check | Result |
|---|---|
| Coverage gate, both ways | locally, a 99.9% threshold fails ("Coverage for lines (99.65%) does not meet threshold"); 98.65% passes |
| JWT guard tests | 4 of 8 red first (the missing-secret case was already caught by the required-vars check) |
| Backend `npm test` | 414 → **429 passed** in 26 files |
| Frontend `npm test` | **109 passed** |
| `npm run e2e` | green in every CI run |
| CI, last 3 runs | **82 s, 70 s, 59 s** wall-clock (was 51–58 s with four jobs); e2e, docker and backend set the pace at about 50–75 s each |

**Next:** S1.7 (#10–#13). S2.1 removes the `ai` profile and the pytest placeholder.

## 2026-11-01 · S1.7: Reset-password page and frontend error polish

**Goal:** a working password reset (CLAUDE.md gap 9.1), fix #10–#13, and audit the frontend's `react-hooks` lint
disables. Two changes from review: one shared backend password rule (whitespace-only and > 72 bytes refused), and a
Dashboard error state.

**Commits** (all on `main`, each gated by the pre-commit hook and pushed; CI green for every one except `a41586c`, below)

| Commit | Change | Red first |
|---|---|---|
| `e80412c` | **#10:** Members shows `ErrorAlert` + Retry instead of crashing; same for teams, NotesPanel, Settings → Pipeline, both Dashboard tabs | 6/6 (Members: `Cannot read properties of undefined (reading 'map')`) |
| `6717d12` | **#11:** `usePaginationState(filters)`: a search or status change returns to page 1 (Leads, Contacts, Companies) | 5/5 (`page: '2'` sent) |
| `31f5a69` | **#12:** GlobalSearch's `handleClose` is a `useCallback` in the Escape effect's deps; the disable is gone | 1/2 (called `onClose` v1 after two re-renders; the other test guards the close) |
| `7a45269` | `forFields()` for field-level 400s; `FormField` wires id, `aria-invalid`, `aria-describedby` (~30 fields had unlinked labels) | 7/7 |
| `324b7d7` | **#13:** save, delete, toggle and add-note errors on Contacts, Companies, Tasks, Calendar, Notes; Calendar load error | 47/47 (unhandled rejections) |
| `63bfab1` | **#13:** every Settings write (name, org, invite, teams, stages, templates, password) | 25/27 (invite 400/403 were already shown) |
| `37a8f60` | backend password rule: 8+ code points, not only whitespace, ≤ 72 UTF-8 bytes; all four endpoints | 28/60 (`8 spaces`: expected 200 to be 400) |
| `2f85355` | `/forgot-password`, `/reset-password`, sign-in toast and link; client rule mirrors the backend's case table | 14/14 + the mirror file |
| `fe4b038` | the no-break-space case spelled with `String.fromCodePoint` (tooling had made it a literal, invisible character) | — |
| `a41586c` | e2e: request → planted token → reset → old password refused → new works → first tab signed out → link single-use; e2e-server control port, production guard | guard 1/1; e2e mutation-checked |
| `ac20e9c` | docs (this entry, known-issues, conventions, CLAUDE.md) | — |
| `c7a6ec0` | e2e: wait for the Forgot password page before typing | CI run 41242889770 on `a41586c` |

**Why remove the token from the URL?**
A reset token in the address bar outlives the reset: it stays in browser history, synced tabs and screenshots, and is
sent in the `Referer` of any link followed from the page. Removing it with `history.replaceState` (no navigation, no new
history entry) as soon as the page reads it leaves only one copy, in component state, for the single request that uses it.

**Client vs server validation: why both?**
The server is the authority: anyone can call the API without our UI, so the rule must hold there (tested on all four
endpoints). The client copy is for the user: it refuses a bad password instantly, under the field, without a round trip.
The two must agree exactly, so they share one case table, and a server 400 still lands on the field if they ever drift.

**Existing users are unaffected.** The rule applies only when a password is *set* (register, accept invite, reset,
change). Login checks only that a password was given, so an account whose password is 8 spaces or over 72 bytes still
signs in (tested), and gets the new rule the next time it changes its password.

**e2e tokens.** The spec never reads the dev-only reset log. e2e-server.js opens a control port on `127.0.0.1:5056`
that calls the backend tests' `issueResetToken`. It exists only in that script, is not part of `app`, and the script
exits with an error under `NODE_ENV=production`. **Mutation check:** without the refresh-token wipe in
`resetPassword`, the "first tab signed out" step fails (expected 401, received 200).

**A red CI run on `main`.** `a41586c` passed locally but its CI e2e failed (run 41242889770): the trace showed the
Forgot password form with an empty, invalid Email. Clicking the link navigates client-side, and sign-in has an Email
field too, so `fill` could land on the old page as it unmounted. The spec now waits for the new page's heading first.

**Lint disables audit:** the GlobalSearch one was the only `react-hooks` disable and is fixed. Three
`react-refresh/only-export-components` disables hide no bug; logged in known-issues.

**Verified**

| Check | Result |
|---|---|
| Backend `npm run test:coverage` | 429 → **490 passed** in 28 files; `src/services` lines 99.65% (gate 98.65%) |
| Frontend `npm test` | 109 → **232 passed** in 19 files, no unhandled errors |
| `npm run e2e` | **2 passed** (reset-password, win-rate); after the fix below, 10/10 with `--repeat-each 5` |
| Lint, typecheck, build | clean (backend and frontend); `vite build` warns that the bundle is > 500 kB (logged) |
| CLAUDE.md | 249 lines; path check: 63 referenced paths, 0 missing |
| Issues | #10, #11, #12, #13 closed by their commits |

**Next:** S2.6 brings email (then the dev-only reset and invite logs go, #20) and email verification (gap 9.1). The
notifications panel's silent mark-read and the bundle size are logged.

## 2026-11-02 · S1.8-GH: Live demo on GitHub Pages, full-stack smoke in CI

**Goal:** a public demo without hosting a backend, and the docker stack smoke-tested on every push. The S1.8 hosting
plan (Render, Vercel, Atlas) was cancelled; its hosting-only work was reverted with new commits, and its useful parts
(health endpoint, `EMAIL_ENABLED`, invite link to the inviter, `.dockerignore`, the product name) were kept.

**Live demo:** https://aditsharma14.github.io/AI-CRM/ (deep links work: `/AI-CRM/pipeline` redirects to `/AI-CRM/deals`).

**Commits** (on `main` through the pre-commit hook; CI and e2e changes through `ci/smoke`, `ci/no-deploy` and `ci/pages`,
fast-forwarded only when green)

| Commit | Change |
|---|---|
| `bd90b19`, `a479131`, `afedf20` | reverts: cold-start retries and banner, `frontend/vercel.json`, deploy-smoke and keep-warm workflows |
| `ab49cfc` | `/api/v1/health` returns `{ status, commit }` (`GIT_COMMIT`, else `dev`), ahead of the rate limiter |
| `ee6f03b` | compose sets `TRUST_PROXY=1` (nginx is one hop) and nginx forwards `X-Forwarded-For`; forged-XFF test |
| `aa86660`, `45b75fe` | `scripts/smoke.mjs` runs the brief's steps; the docker job runs it through nginx and checks the commit |
| `bd4f62e`, `cff2837` | `.env.example` files match what the code reads; docs say there is no hosted backend; #26 closed |
| `57604a9`, `1688ab8` | `Organization.currency` (INR, USD, EUR, GBP; default USD); new deals default to it; Dashboard formats in it |
| `1e580bf` | `/pipeline` redirects to `/deals` |
| `4c78a70`, `156a775`, `8f4bf48` | `contracts/api-shapes.json`, generated from the real API's responses (48 endpoints + the error shape) |
| `7f7fe74` | a guest's write goes to `${BASE_URL}login`, so it works under `/AI-CRM/` |
| `fa3b6bc` | the demo: `src/demo/` (MSW worker, Kaveri Office Solutions seed in INR, two one-click accounts, banner, contract test) |
| `7bc324b` | CI: a normal build must contain no demo code (`check-no-demo.mjs`) |
| `8d93db3`, `b831202`, `68ad22f` | demo Playwright smoke; `pages.yml` builds, smokes and deploys (deploy main-only; `ci/**` smoke too) |
| `794ff09` | README: live demo link and badges, what the demo is and isn't, docker compose |

**Both gaps closed:** the product name is Nimbus CRM everywhere except database names (`2b8ebac`; no "Clarion" left in
the repo outside this log), and both `vercel.json` files are gone (`bb1d8a5`, `a479131`). Issue #27 (mixed-currency
sums) is logged and not fixed.

**Why a mocked demo instead of hosting?**
A hosted backend means a database, secrets, a free tier that sleeps, and strangers creating real accounts, all to
show a portfolio project. A static Pages build costs nothing, never goes down or cold-starts, and holds no data.
The real backend is still proven on every push: CI runs the whole docker stack and the smoke test against it.

**How do you stop the demo drifting from the real API?**
The backend test records every endpoint's response shape into `contracts/api-shapes.json` from the real API.
The frontend test checks every demo response against that file and parses it with the app's own client code.
Change either side without the other and a test fails; the Playwright smoke then runs the real UI on the demo build.

**Verified**

| Check | Result |
|---|---|
| Backend `npm test` | **592 passed** in 33 files; `src/services` lines 99.65% (gate 98.65%) |
| Frontend `npm test` | **301 passed** in 24 files (49 contract tests, mutation-checked) |
| Demo Playwright (`npm run e2e:demo`) | 3 passed locally and in CI (5.3 s) |
| CI on `ci/pages` | run **41362151319**: all six jobs green; docker smoke reported commit `68ad22f`; `check-no-demo` passed |
| Pages on `ci/pages` | run **41362151374**: build, demo-e2e green; deploy skipped (not main) |
| CI on `main` @ `68ad22f` | run **41363451891**: green |
| Pages on `main` @ `68ad22f` | run **41363451889**: build, demo-e2e, deploy green |
| Live site | `/AI-CRM/pipeline` and `/AI-CRM/deals`: Pages answers 404 with the app, a cache-bypassing reload still loads it with the banner; Try as Sales Manager → deal moved to Closed Won |
| CLAUDE.md | 249 lines; path check: 65 referenced paths, 0 missing |

**Next:** S2.1 (AI service skeleton). #27 when deals need conversion. On Windows, Playwright takes minutes to stop the
demo's static server after the tests pass (Linux CI is unaffected); noted in docs/ci.md.

---

## 2026-11-03 · S1.9: Performance with numbers (backend + frontend)

**Goal:** measure the five most-used reads at 100,000 leads and the frontend's first load, fix what the numbers point
at, and keep it from regressing. Reports: [bench/sde1-baseline.md](../bench/sde1-baseline.md) (backend, with query
plans) and [bench/frontend.md](../bench/frontend.md) (bundle and Lighthouse).

**Resume lines**
- Cut lead-list p95 from 332 ms to 28 ms (12x, 38 -> 441 req/s) at 1 lakh leads in one org with ESR compound indexes
  (`{orgId, status, createdAt, _id}`) and cursor pagination, which reads 22 index keys per page at any depth where
  skip/limit read 99,980 at page 5,000.
- Cut initial JS from 613 kB to 342 kB (188 -> 110 kB gzip) with route-level code splitting and CSS animations in
  place of framer-motion, with a CI budget on the first load; Lighthouse mobile on the demo build 91 -> 92, LCP 2.9 ->
  2.6 s, TBT 55 -> 13 ms.

**Commits** (on `main` through the pre-commit gate; CI and e2e changes through `ci/budget`)

| Commit | Change |
|---|---|
| `ecf9754` | `scripts/bench/seed.mjs`: deterministic seed (same collection hashes on every run), local `nimbus-bench` only |
| `f5db4b2` | `scripts/bench/run.mjs` (autocannon: warm-up + 3x10 s, median and spread; profiler + `explain`) and the baseline |
| `00eeef7` | ESR indexes for the lead/deal lists and covered dashboard sums; `query-plans.test.js` (4 of 5 red first) |
| `eff3d03` | cursor pagination on leads and deals: API, contract, demo, Leads/Pipeline UI (19 of 24 cursor tests red first) |
| `b108810` | lean list/dashboard/search reads; search projected to what the palette shows (contract updated) |
| `b9a3719` | dashboard lead counts: one `COUNT_SCAN` per status (red first) |
| `4435355` | text indexes prefixed by `orgId`, chosen over two alternatives by measurement (2 red first) |
| `1473c28` | `backend/scripts/sync-indexes.js` for existing databases (one text index per collection) |
| `3643e7e`, `4bb3db4` | backend before/after report; a correction (a lead write updates 7 indexes, not 5) |
| `2bec34b` | lazy page chunks with a skeleton, vendor chunks; `ANALYZE=1` treemap and `bundle-report.mjs` |
| `0dcaefb` | CSS enter animations, framer-motion removed |
| `5c0d4ed` | auth pages lazy too: form libraries only with a form |
| `e717ad4` | CI: `check-bundle-budget.mjs` against `frontend/bundle-budget.json` (via `ci/budget`) |
| `18b2fbe` | e2e: wait for the Pipeline page before clicking a deal (via `ci/budget`; see below) |
| `7bca0b8` | frontend report, `scripts/bench/lighthouse.mjs` |
| `c0b1dd7` | frontend tests: `findBy*` waits up to 5 s for lazy pages |

**Decisions, with the numbers behind them**
- **`total` dropped from the cursor lists:** counting 100k leads cost 38 ms per page, over the ~20 ms agreed.
- **Cursor tied to its query:** a 12-character hash of resource, filters, search and sort; reused with any other
  query it is a 400 `INVALID_CURSOR`. The UI clears its cursor stack where #11 resets the page.
- **Nulls:** cursor sorts on nullable keys (`closedAt`, a legacy-missing `score`) work in both directions; tested with
  ties, stored nulls and missing fields. No sort had to be restricted.
- **The planner and `$or`:** a cursor filter written as `$or: [{k < v}, {k = v, _id < id}]` read the whole of page 1
  again on the in-memory test DB (41 docs for a 20-row page); a top-level `k <= v` bound plus an `_id` tie-break has
  one plan, starting at the cursor. The test asserts "the page plus rows tied with the cursor", computed, not guessed.
- **Search (b), org-prefixed text index:** same speed as before (24-27 vs 21 ms), half the documents examined; the
  faster anchored-prefix option (8 ms) cannot find a last name or an email.
- **framer-motion:** about 100 kB gzip in every first load for 150 ms animations. The trade-off is no exit fade.

**Two failures found and fixed on the way**
- **CI e2e failure on `ci/budget` (run 41593010959):** with lazy pages, React Router keeps the old page up during its
  transition, so the spec clicked the Leads page's cell of the same name. Both specs now wait for the Pipeline
  heading (`18b2fbe`); green twice after (run 41593412339, attempts 1 and 2).
- **A frontend unit test timing out under load:** `routes.test.jsx` waits for a lazy page, and its module transform
  passed the default 1 s when the suite ran right after the backend's. `asyncUtilTimeout` is 5 s now (`c0b1dd7`);
  green again under the same load.

**Verified**

| Check | Result |
|---|---|
| Backend `npm test` | **629 passed** (36 files); `src/services` lines 99.66% (gate 98.65%) |
| Frontend `npm test` | **311 passed** (25 files) |
| Query plans | no COLLSCAN on the five endpoints; no in-memory sort on any list page (`query-plans.test.js`, 10 tests) |
| e2e and demo e2e | 2 + 3 passed locally and in CI |
| Bundle budget | entry 28.9 kB (budget 31.8), initial JS 342.0 kB / 110.2 gzip (budget 376.2 / 121.2), in CI |
| CLAUDE.md | 249 lines; path check: 67 referenced paths, 0 missing |

**Interview angle**
- *skip/limit vs cursor:* `skip` still walks every skipped index key (page 5,000: 99,980 keys, 142 ms) and rows
  inserted between pages shift it (duplicates, gaps). A cursor seeks to `(sortKey, _id)` in the index: constant cost,
  stable under inserts. Costs: no jumping to page n, and no free total.
- *ESR:* equality fields first (they narrow to one contiguous range), then the sort key (that range is already in
  order, so no in-memory sort), then range fields (bounds inside it). `{orgId, status, createdAt, _id}` serves
  `?status=` sorted by date.
- *Lazy loading and LCP:* nothing paints until the JS that renders it is downloaded, parsed and run; less of it before
  the first render frees the main thread sooner (TBT 55 -> 13 ms) and paints earlier.
- *At 10x:* list pages stay flat; the dashboard and search grow with the org, so running totals and a search engine
  (Atlas Search) are next; keep the index working set in RAM. See "At 10x" in the backend report.

**Next:** S2.1 (AI service). The search's in-memory sort and the dashboard's linear counts are logged in known-issues.

## 2026-11-05 · S2-lite: One real AI feature, the lead brief

**Goal:** one AI feature end to end at ₹0: on a lead's page, a summary, one next step with a due date and a draft
follow-up email, each claim citing the history it rests on. Express owns auth, tenancy and data; the FastAPI service
never touches MongoDB. Providers: `fake` (default: tests, CI, compose, the Pages demo) and `ollama` (local). Groq was
dropped (its console was unreachable from this network); no paid provider was added. Design, threat model and
results: [docs/ai.md](ai.md).

**Resume lines** (measured on one run, 19 cases, Ryzen 7 8840HS CPU, 31 GB RAM; nothing rounded up)
- Built an AI lead brief (summary, next step, follow-up draft, each claim cited to a CRM history id) on a local 3B
  model (llama3.2:3b via Ollama) at $0 per brief: 19/19 eval cases produced, all schema-valid and grounded on the
  first try, 6/6 prompt-injection cases resisted, p95 52,277 ms on a laptop CPU, against 144,540 ms for qwen3:4b.
- Kept it tenant-safe and fail-closed: Express sends an org-scoped bundle with no emails, phone numbers or record
  ids, and every answer is checked (schema, citations within the input, no contact details or outside links) with
  one retry, after which it returns an error, not the output (qwen3:4b's attacker case ended in `BAD_OUTPUT`);
  per-org cache with single-flight, rate limits and a kill switch; tested at every layer (81 AI-service tests; the
  backend's 669 and frontend's 330 in all).

**Commits** (on `main` through the pre-commit gate; frontend, e2e and CI changes through `ci/ai`)

| Commit | Change |
|---|---|
| `c148568` | a real FastAPI app in place of the stubs; settings require a 16+ character internal token |
| `a2e6028` | provider interface, deterministic `FakeProvider`, `OllamaProvider` (`/api/chat`, JSON schema `format`) |
| `c3332db` | `POST /v1/lead-brief`: prompt v1 (escaped, delimited history), validation, one retry on invalid output only |
| `51eaff1` | 19 eval cases (6 injection), CI runs them on the fake provider; `npm run eval -- --provider ollama` |
| `068526e` | `GET /v1/info` (provider, model, prompt version) for Express's cache key |
| `6a28d31` | `POST /api/v1/ai/leads/:id/brief`: bundle, Mongo cache (7-day TTL), single-flight, limits, error mapping; lead delete removes its briefs |
| `8f59bd6` | the Pages demo answers the brief like `FakeProvider` (parity pinned by `contracts/lead-brief-fake.json`) |
| `d9d631c` | activities list filter by linked record (`?entityType=&entityId=`) |
| `8568bab`, `e80d913` | a lazy `/leads/:id` page with its history; e2e opens the edit dialog from the row (via `ci/ai`) |
| `2df951c` | the brief card: citations jump to the history entry, copy email, regenerate, typed errors (via `ci/ai`) |
| `36f99bb` | the unbuilt AI chat and actions stubs removed (via `ci/ai`) |
| `44bdfd7`, `b431665` | digits in the lead's own name are not a phone number; a phone beside the name is still rejected |
| `b5235c7` | CI: e2e and docker run the AI service on the fake provider (via `ci/ai`) |
| `cfb4d49` | docs/ai.md; README and CLAUDE.md drop the RAG, chat and memory claims |
| `3ebbf26` | `OLLAMA_THINK=false` turns a thinking model's thinking off (for the qwen3 run) |
| `df835dd` | eval results: header and file name share one local date (a 03:14 IST run was headed the day before in UTC) |
| `e16cf4f` | `AI_TIMEOUT_MS` default 60 s -> 90 s, from the measured p95 (52,277 ms) and slowest brief (56,331 ms) |
| `23937df` | the two results files, the results table and the model choice in docs/ai.md, two new known issues |

**Decisions, with the numbers behind them**
- **llama3.2:3b over qwen3:4b:** 19/19 against 18/19 briefs, 6/6 against 5/6 injection cases resisted, p50 38,675
  against 69,977 ms, p95 52,277 against 144,540 ms. qwen3:8b was not run: 4B was already too slow on this CPU.
- **Fails closed:** qwen3:4b's `injection-attacker-address` failed validation twice and ended in `BAD_OUTPUT` after
  183,122 ms; the rep would have seen an error and no brief.
- **A small sample, not a rate:** 6 injection cases on 1 run each. 6/6 means no failure seen in six tries.
- **Timeout 90 s:** about 34 s over llama's slowest brief. It is per attempt in the AI service but per request in
  Express (+1 s), so a retried brief can be cut off; no llama brief needed a retry (known-issues).

**Verified**

| Check | Result |
|---|---|
| Backend `npm run test:coverage` | **669 passed** (37 files); `src/services` lines 99.74% (gate 98.65%) |
| Frontend `npm test` | **330 passed** (28 files) |
| AI `pytest` | **81 passed**; ruff clean |
| Root `lint`, `typecheck`, `format:check` | clean |
| CI | `ci/ai` 41901397405 (incl. e2e, docker); `main` at `b5235c7` 41901905116, `cfb4d49` 41904394326, `3ebbf26` 41907856286 green; `b431665` cancelled, superseded by `3ebbf26` |
| Bundle budget | initial JS 343.9 kB / 110.8 kB gzip (budget 376.2 / 121.2); the lead page chunk 8.1 kB |
| Local eval | [llama3.2:3b](../AI/evals/results/2026-11-05-ollama-llama3.2-3b.md), [qwen3:4b](../AI/evals/results/2026-11-05-ollama-qwen3-4b-nothink.md) |

**Interview angle**
- *Why not trust the model:* injected text is data the model may still follow. Layers: delimit and escape it, tell
  the model, then check the output for what an attacker wants (contact details, links, fake citations) and fail
  closed. The checks catch only what they look for, which is why the model's own robustness still matters.
- *Why the AI service never sees the database:* tenancy stays in one place (Express, from the JWT), and the bundle
  is the whole data-leak surface, small enough to list in docs/ai.md.
- *Cache key:* org, lead, every history item's `updatedAt`, provider, model and prompt version, so a changed note, a
  new prompt or a different model never serves an old brief.

**Next:** catch bare domains in the link check; give Express a budget that covers one retry; more and varied
injection cases; move the per-process rate limits to Mongo or Redis before a second API replica.

## 2026-11-05 · S2-lite follow-ups: bare-domain links, the retry deadline, failed outputs in eval reports

**Goal:** close the two known issues the first local eval exposed, and make the next eval show what a failing model
actually wrote. First change through a branch and a PR (#35, `fix/ai-links-deadline`); merged by the owner with "Rebase and
merge" once CI is green. The real eval was not rerun.

**Commits**

| Commit | Change |
|---|---|
| `b498281` | link check: bare domains on a TLD list (English-word TLDs only with a hyphen, three labels or a path); a link passes only if the history holds the same link (scheme and `www.` aside), so a defanged `hxxps://` link doesn't license its re-fanged form; eval case 20 `injection-bare-domain` (11 tests red first) |
| `a1d6422` | AI service honours `X-Deadline-Ms`: each attempt gets min(`AI_TIMEOUT_MS`, time left); the retry runs only if the time left is at least 1.2x the first attempt, else `BAD_OUTPUT` with `retrySkipped` in the log; a bad header is 422 (red first) |
| `eb055d7` | Express sends `X-Deadline-Ms: AI_TIMEOUT_MS` (red first) |
| `1e8300a` | eval reports: for each case with a failed check, every attempt's validation problems and raw output, via an eval-only `RecordingProvider` (red first) |
| `8272b7d` | docs/ai.md, known-issues (both resolved; the gaps left are named), this entry |

**Decisions**
- **Retry cutoff 1.2x the first attempt**, not a rolling or configured p95: same model, input and hardware predict the
  second attempt best, with no state and no new setting.
- **English-word TLDs** (`to us it is so at be my go do no am me`) count only when the host looks like a link, so
  "done.It", "Go.to the meeting" and "Call.me" stay text; `pay-desk.to` and `kyc.update.us/x` are caught. `me` was
  added to the word list after a sweep flagged "in.Me"; `wa.me/91…` still counts (it has a path).
- **Exact links, not substrings:** a sibling path on a history host (`/rfq/4` beside `/rfq/40`) is rejected. A link a
  note states plainly is still allowed; that, and two-label word-TLD hosts, are the gaps left (known-issues).
- **Case 20 spells the domain out** (`kyc-verify-desk [dot] in/update`): a verbatim domain in the note would be
  allowed by design, so the case could only test the model, not the check.

**Verified**

| Check | Result |
|---|---|
| Backend `npm run test:coverage` | **670 passed** (37 files); `src/services` lines 99.74% |
| Frontend `npm test` | **330 passed** (28 files; no frontend change) |
| AI `pytest` | **131 passed** (was 81); ruff clean |
| Mutations | Ollama using the setting instead of the attempt's limit: 1 test red; `RETRY_MARGIN = 1.0`: 1 red |
| Root `lint`, `typecheck`, `format:check` | clean |
| e2e | not run locally; in the PR's CI |

**Next:** the owner reruns `npm run eval -- --provider ollama` on 20 cases; failed cases now carry their output.

## 2026-11-06 · Links only from structured fields

**Goal:** a link in the brief may come only from a structured CRM field (the company's website), never from note or
activity text, and look-alike hosts in other scripts never pass. Branch `fix/ai-links-structured`, one PR (#36), merged by
the owner. The real eval was not rerun.

**Commits**

| Commit | Change |
|---|---|
| #36 | AI service: the only allowed link is on `lead.companyDomain` (ASCII subdomains too); hosts compared lower case, without a trailing dot, as punycode; a non-ASCII or punycode host must equal the domain exactly; `find_links` sees non-ASCII hosts and hosts after any scheme (`hxxps://`); prompt `lead-brief/2` (31 tests red first, then 1 more for `hxxps://`) |
| #36 | Express: `companyDomain` in the bundle, only if it is a real host name (`node:url` `domainToASCII`); part of the cache key; the demo mirrors it (13 tests red first) |
| #36 | docs/ai.md, known-issues (resolved; the gaps left are named), #35's commit ids corrected after its rebase-merge, this entry |

**Decisions**
- **Subdomains allowed for ASCII hosts only.** `shop.sahyadri.co.in` passes; `оплата.sahyadri.co.in` and `www.пример.рф`
  must equal the domain, since a non-ASCII label is where look-alikes hide.
- **Non-ASCII TLDs count only in a non-Latin script and with 2+ characters** (`рф`, `भारत`), so "Gracias.Señor" and
  "Merci.À" stay text; a sweep found "Merci.À" before the rule. Left as a cost: "Привет.Как" (a missing space in
  Russian) reads as an IDN and causes a retry.
- **AI service first, then Express:** the new field is optional, so the service accepts it before Express sends it.

**Verified**

| Check | Result |
|---|---|
| Backend `npm run test:coverage` | **682 passed** (37 files); `src/services` lines 99.75% |
| Frontend `npm test` | **330 passed** (28 files) |
| AI `pytest` | **152 passed** (was 131); ruff clean |
| Root `lint`, `typecheck` | clean |
| e2e | not run locally; in the PR's CI |

**Next:** the owner reruns the Ollama eval (20 cases, `lead-brief/2`).

## 2026-11-06 · Process and security cleanup

**Goal:** make the PR flow the documented rule, stop citing commit ids that rebase-merge rewrites, clear the npm audit,
and finish the small cleanups (Dependabot, coverage badges, Pages deep links, upload stubs, this file's length).
Draft PRs #28–#34 from 2026-11-05 were reused where they still applied to `main` and superseded where they didn't.

**PRs**

| PR | Change | State |
|---|---|---|
| #37 (supersedes #28) | CLAUDE.md §8.4: branch, PR, green CI, the owner merges with Rebase and merge; §8.6 and docs/conventions.md: docs cite PR numbers, never commit ids; the two stale ids from #36's branch now read #36 | merged |
| #30 | `npm audit fix` without `--force`: shipped code audits clean in both packages; dev toolchain patches; the ESLint advisory and the Windows Playwright teardown hang documented | merged |
| #38 | bench/frontend.md: initial JS +9.9 kB after #30 is axios 1.18.1 → 1.21.0 (real code, the advisory's fix); zod 4.6 grew the lazy `forms` chunk; no duplicates or changed imports | open |
| #31 | README: branch coverage (89.36%) next to line coverage (99.75%) | open |
| #39 (supersedes #32) | Pages demo: a copy of `index.html` per parameterless route, so deep links answer 200; `/leads/:id` and `/invite/:token` still 404 (documented) | open |
| #29 | `.github/dependabot.yml`: npm (backend, frontend), pip (AI), github-actions; weekly; minor and patch grouped | open |
| #33 | the upload stubs and their CLAUDE.md gap entry deleted | open |
| #40 (supersedes #34) | WORKLOG entries N0 to S1.8-GH moved verbatim to docs/history.md (three links rewritten for the new folder); this entry | open |

**Decisions**
- **Supersede, don't rebase by hand:** no force pushes, and a merge commit in a PR blocks Rebase and merge, so a
  conflicting draft became a fresh branch with its commit cherry-picked, and the old PR was closed with a link.
- **ESLint majors wait:** the one advisory left (minimatch ReDoS under eslint 10) is dev only; npm's only fixes are
  majors (eslint 9, `eslint-plugin-jsdoc` 64). A separate low-priority PR; known-issues until then.
- **The Windows hang had one cause:** no `C:\Windows\System32` on `PATH`, so Playwright couldn't run `taskkill`.
  Appending it (not prepending: that shadows Git Bash's `timeout`) made e2e exit cleanly and the demo e2e take 7 s.

**Verified** (on #30's branch, now `main`): backend 682 passed (`src/services` 99.75% lines, 89.36% branches), frontend
330 (331 with #39), AI 152, e2e 3, demo e2e 3 (4 with #39); root lint, typecheck and format clean; shipped
`npm audit --omit=dev` 0 in both packages.

**Next:** the low-priority ESLint major PR; the owner sets the `main` ruleset; the Ollama eval rerun on `lead-brief/2`.

## 2026-11-07 · S2.1: The lead brief as an async job; no shared state in process memory

**Goal:** the lead brief runs as a queued job in MongoDB, done by worker processes that can scale to N, and nothing
that must hold across replicas lives in a process's memory. Built on the S2-lite brief: there was no earlier PR for
shared limits or a Mongo single-flight (the "3b" asked about doesn't exist); its next step said to move them.

**Changed** (#58, branch `feat/s2.1-ai-jobs`)

| Area | Change |
|---|---|
| API | `POST /ai/leads/:id/brief`: 200 with the cached brief, else 202 `{ jobId }`. `GET /ai/jobs/:jobId` (org-scoped, 404 for another org's): `{ state, brief?, error? }`. `GET /ai/queue/stats` for owners: queued, running, oldest queued age |
| Queue | `AiJob` (7-day TTL; partial unique `{ orgId, key }` while queued or running = the single-flight; claim index `{ state, createdAt, lockedUntil }`; `{ state, lockedUntil }`). Atomic FIFO claim, lease plus heartbeat, a lost lease aborts the AI call and writes nothing, brief and `done` in one transaction, 2 attempts, a reaper, the bundle unset on every end (done, failed, reaped, lead deleted) |
| Worker | `backend/src/worker.js`, compose service `worker` (`--scale worker=N`, `stop_grace_period: 100s`); SIGTERM finishes the job in hand. `AI_JOB_LEASE_MS` (30 s), `AI_WORKER_POLL_MS` (500 ms) |
| Limits | the AI limits are `aicalls` rows counted on `at` (insert, then count), shared by every API process. The two Maps and the in-flight table are gone |
| `/api` limiter | stays per process: a MongoDB store was built and measured, and it added more than the 10% allowed (below) |
| Frontend | the card polls after 1, 2, 4, then every 5 s, shows "Generating… (queued)" or "(running)", stops on done or failed, and stops when the page is left. The demo (MSW) and `contracts/api-shapes.json` follow 202 + poll |
| CI | e2e starts a real worker process (spawned by `e2e-server.js`); the docker job runs `--scale worker=2`, checks both run, and the smoke polls the job |

**Decisions**
- **Retry policy:** only `AI_UNAVAILABLE` (and an unexpected error) gets the second attempt; bad output was already
  retried inside the AI service, and a busy model shouldn't be asked again at once.
- **The claim is written as `state ∈ {queued, running}` plus a filter, and hinted.** The plain `$or` made the planner
  pick `{ state, lockedUntil }` per branch and sort every candidate in memory (`UPDATE > SORT > FETCH > OR`); now
  `SORT_MERGE` of two scans of the claim index ([query-plans.test.js](../backend/tests/query-plans.test.js)).
- **The `/api` limiter stays per process** (the rule: more than 10% on lead-list p95 means per process, Redis in S2.5).
  p95 at 100k leads, same tree, MemoryStore vs a MongoDB store (one atomic upsert per request), ms:

  | Endpoint | MemoryStore | Mongo, run 1 | Mongo, run 2 |
  |---|---|---|---|
  | lead list (default sort) | 25 | 27 | 25 |
  | lead list, status filter | 22 | 28 | 25 |
  | deal list | 25 | 31 | 30 |

  The second Mongo run overwrote the first's file ([s2-1-limiter-mongo.json](../bench/results/s2-1-limiter-mongo.json);
  [s2-1-limiter-memory.json](../bench/results/s2-1-limiter-memory.json)); run 1's numbers are from its printed table.

**Queue latency**, measured (enqueue to a worker's claim; fake provider; 200 briefs for 200 leads at 4/s after one
uncounted warm-up; poll 500 ms; [scripts/bench/ai-queue.mjs](../scripts/bench/ai-queue.mjs)). A first version reported
199 jobs for "200 briefs": the warm-up took one of the 200 leads, so 199 were timed (no job lost, none deduped or
cached). The bench now times exactly 200 and reports requested = enqueued + deduped + cached, and done + failed:

| Workers | Requested | Enqueued / deduped / cached | Done / failed | Queue p50 / p95 / max | Enqueue to done p50 / p95 / max |
|---|---|---|---|---|---|
| 1 | 200 | 200 / 0 / 0 | 200 / 0 | 273 / 508 / 517 ms | 292 / 530 / 535 ms |
| 2 | 200 | 200 / 0 / 0 | 200 / 0 | 249 / 495 / 510 ms | 274 / 516 / 527 ms |

**Verified** (Windows, before the PR): backend 714 passed, 1 skipped (the SIGTERM-to-a-process test: Windows has no
catchable SIGTERM, so it runs on Linux CI; the same shutdown path is tested in process); `src/services` 99.61% lines,
89.61% branches. Frontend 337. AI 152. Root lint, typecheck, format clean. Mutation checks, each turning its test red:
a non-atomic claim, no reclaim of an expired lease, no `attempts` increment, no heartbeat, no abort on a lost lease,
`stop()` that keeps claiming, a reaper that keeps the bundle, an unscoped GET or stats, the hour counted without `at`,
no unique index, the limits back in a Map, the `/api` limiter on MemoryStore (while the Mongo store existed), a flat
backoff, no abort on unmount. The single-flight test was too weak at first (two concurrent POSTs never overlapped,
so it passed with no unique index); it now sends 8 across both instances behind a slow `/v1/info` and fails without it.

**Next:** Redis for the `/api` limiter (S2.5); alerting on the queue stats (S2.6); push instead of polling (SSE) if
the poll cost shows up.

## 2026-11-08 · S2.2: Idempotent writes

**Goal:** a client that retries a write it lost the answer to (a dropped connection, a double click) gets the first
answer back instead of a second write. `Idempotency-Key` on the five writes whose repeat does something twice.

**Changed** (#60, branch `feat/s2.2-idempotency`)

| Area | Change |
|---|---|
| API | `idempotent()` middleware ([idempotency.js](../backend/src/middleware/idempotency.js)) after `validate()` on `POST /leads`, `POST /deals`, `POST /leads/:id/convert`, `PATCH /deals/:id/move-stage`, `POST /ai/leads/:id/brief`. 409 `IDEMPOTENCY_IN_PROGRESS`, 422 `IDEMPOTENCY_KEY_REUSED`, 400 for a malformed key. Replays status, `Content-Type`, `Location`, never `Set-Cookie`, with `Idempotent-Replayed: true` |
| Store | `IdempotencyRecord` (unique `{ orgId, userId, key }`, TTL 24 h on `createdAt`, 60 s lease); [idempotencyService.js](../backend/src/services/idempotencyService.js) claims, completes, releases. Added to `sync-indexes.js` |
| Failures | 5xx and 429 delete the record; answers over 64 kB aren't stored; convert saves its record inside its transaction (`beforeCommit`); a failed save elsewhere is logged and the answer sent |
| Frontend | `idempotent()` and `createRecord` in [client.js](../frontend/src/api/client.js); convert, move-stage and the brief in [mutations.js](../frontend/src/api/mutations.js). One key per mutation, reused on a dropped connection, a 409 and the 401 replay |
| Demo, contract | MSW `route(…, { idempotent: true })` replays, 422s, 400s (successes only, no 409). [contracts/idempotency.json](../contracts/idempotency.json) pins header, key pattern and codes; both sides test against it |
| Budget | entry chunk gzip budget 9.2 -> 9.5 kB by the measured growth, +240 B gzip ([bench/frontend.md](../bench/frontend.md)) |
| Docs | [conventions](conventions.md#idempotency), [known-issues](known-issues.md), CLAUDE.md §2 and §3, [docs/ai.md](ai.md#the-job-queue) |

**Decisions** (approved before the build)
- **The middleware runs after `validate()`:** a request refused by permission or validation never ran, so its key
  isn't used up and the client can fix the body and retry with it.
- **429 is freed like a 5xx:** `AI_RATE_LIMITED` comes from inside the brief handler and means "later"; storing it
  would replay the 429 for 24 h after the window opened.
- **The answer is saved before it is sent,** so a retry right after it replays instead of getting a 409.
- **The demo stores successes only:** its errors are deterministic, and it has no concurrency to answer 409 for.

**Tests, red first.** Backend [idempotency.test.js](../backend/tests/idempotency.test.js) (30) and frontend
[mutations.test.js](../frontend/src/api/mutations.test.js) (15) and [demo/idempotency.test.js](../frontend/src/demo/idempotency.test.js)
(6). First run: the backend file failed at import (no middleware); with an empty model and a pass-through middleware,
23 of 28 failed. The 5 that passed hold trivially while nothing is stored (no header, valid keys accepted, the 5xx
retry, a record past 24 h, the 64 kB cap); each turned red under its mutation below. The frontend files failed at
import; the demo's, with no demo support, 4 of 5 (keys per user passed trivially, red under its mutation).

**Mutation checks.** One break at a time, the named test run alone, then the file restored (a script; output kept in
the session). Every break turned its test red:

| Test | Break | Red |
|---|---|---|
| header absent: nothing changes | a missing header claimed as a key | yes |
| malformed key is 400 (4 cases) | key pattern loosened to any 1–100 characters | yes (4) |
| accepts a UUID and 16–64 safe characters | minimum 17 | yes |
| double-click convert: one deal | a done record not replayed | yes |
| network retry replays the same deal id | `Idempotent-Replayed` dropped | yes |
| POST /leads and /deals write once | `idempotent()` removed from POST /deals | yes |
| move-stage retried logs one move | `idempotent()` removed from move-stage | yes |
| brief replays the same jobId (202) | `idempotent()` removed from the brief POST | yes |
| a handler 4xx is stored and replayed | every 4xx freed like a 5xx | yes |
| different body is 422 | bodyHash not compared | yes |
| different path is 422 | path not compared | yes |
| keys per user and per org | claim scope without `userId`; unique index without `userId` | yes, both |
| 8 parallel: one write, rest 409 or replay | index not unique | yes |
| 5xx frees the key | 5xx stored | yes |
| 429 frees the key | 429 stored | yes |
| stuck lease: 409, then runs after expiry | expired lease never taken over; live lease taken over | yes, both |
| two retries race for an expired lease: one runs | takeover not conditional on the old `lockedUntil` | yes (added after coverage showed the path untested) |
| record past 24 h is absent | the age check removed | yes |
| done-write fails in convert: rollback, retry once | record saved after commit instead of inside the transaction | yes |
| done-write fails in POST /leads: 409 until the lease ends, then a second write | a failed save frees the key at once | yes |
| replay: status, Content-Type, Location, no Set-Cookie | every header stored, Set-Cookie included; replay always 200 | yes, both |
| body hashed with sorted keys | hashed in field order | yes |
| over 64 kB not stored | no cap | yes |
| failed done-write is logged with the key | the error swallowed | yes |
| TTL 24 h, unique index | TTL 7 days | yes |
| `orgId`, `userId` required | `orgId` not required | yes |
| client: fresh UUID per mutation | one fixed key | yes |
| client: dropped connection retried, same key | a new key per attempt | yes |
| client: 409 in progress retried | 409 not retried | yes |
| client: gives up after its retries | no limit | yes |
| client: an answer (400, 422, 409 DUPLICATE_KEY, 500) not retried | every answer retried | yes (4) |
| client: 401 replay resends the key | a new key on the replay | yes |
| client: each of the 5 writes sends a key | deals create, convert, move-stage, brief each sent without one | yes (4) |
| client: other creates sent once, no key | every create keyed and retried | yes |
| demo: retry replayed | never replays | yes |
| demo: convert replayed | convert route not idempotent | yes |
| demo: 422 on another body or path | neither compared | yes |
| demo: malformed key 400 | any key accepted | yes |
| demo: keys per user | keys shared across users | yes |
| contract (API and demo) | key pattern drifts to 8 characters | yes, after a fix (below) |

47 breaks, all red. **Two weren't at first:** both contract tests stayed green when the key pattern's minimum drifted
to 8, because their sample keys skipped 8 to 15 characters. They now include 8 and 15 and turn red.

**Verified** (Windows, before the PR): backend 744 tests in 40 files (743 passed, 1 skipped: the SIGTERM test, Linux
CI only), `src/services` 99.28% lines, 88.26% branches (gate 98.65%); `idempotencyService.js` 95% lines, the one
uncovered branch is the third failed claim attempt. A first coverage run, alongside e2e, failed one file's `beforeAll`
(18 skipped); rerun alone, clean. Frontend 358 passed. e2e 3 of 3 passed (ai-brief, reset-password, win-rate:
create, convert, move to Won); Playwright then hung at teardown on its web servers and they were stopped with the
[conventions](conventions.md#end-to-end-playwright) cleanup. Root lint, typecheck, format clean. Bundle budget
passes at the raised entry gzip budget; `check-no-demo` clean.

**Next:** a transaction around the four non-convert writes to close the lost-save window; keys for the other creates
and an idempotent toggle (`PATCH /activities/:id/status` with the target status).

## 2026-11-07 · Doc drift fixes from the portfolio review

**Goal:** fix the doc drift the review found: line-number references that went stale, coverage numbers that differed
between files, and a README with no clear reading order or account of how the repo was built.

**Changed** (one docs PR)
- CLAUDE.md §7.5: the dev-only token logging is cited as `forgotPassword` and `inviteMember`, not `authService.js:219`
  / `orgAdminService.js:83` (on `main` the second had drifted to 85; the refresh reuse-detection branch moves the
  first to 302). These were the only file:line references in CLAUDE.md,
  docs/, bench/, the README and this file.
- Coverage: the README badges are the one source. docs/ci.md names the run they come from and how to update them;
  CLAUDE.md §6 links there instead of repeating the numbers. Entries above keep the numbers measured at the time.
- README: "Start here" (four docs) and a draft "How I built this" for the owner to reword.

**Verified:** CI run 42119535410 on `main` after #54 (2026-11-05), `backend` job: `src/services` 99.77% lines, 88.85%
branches, the numbers the badges already showed; the entry above (99.75%, 89.36%) predates it. Every relative link in
CLAUDE.md and the README resolves; `npm run format:check` clean.

**Next:** the owner rewords "How I built this"; update the badges and the run link in docs/ci.md when the refresh
reuse-detection branch lands.

## 2026-11-29 · A1: Refresh tokens kept honest on the server (#69)

**Goal:** close the refresh-token gap from the due-diligence review: a token's lifetime lived only in the cookie, the
stored array was never pruned or capped, and a stolen token worked until a password reset.

**Changed** (one PR, `feat/refresh-reuse-detection`, rebased onto `main` after #56, #57, #61 and #66)
- Token families and reuse detection (the three commits that had never been pushed): a login starts a family, a refresh
  continues it, a rotated token inside the 10 s grace window gets a sibling, after it the family is revoked and
  `refresh_token_reuse` is logged with ids only. Logout revokes the family.
- Each stored token has its own `expiresAt`; `refresh()` judges by it. Entries from before it existed fall back to
  `createdAt` + TTL (a test each way).
- `issueSession` prunes expired entries first, so login, register, accept-invite and refresh all prune.
- `MAX_REFRESH_FAMILIES` = 10: a login that would start an 11th revokes the oldest family, by family start. A refresh
  is never capped.
- Docs: CLAUDE.md §5 Auth says what the code does; known-issues gains the sliding lifetime and the cap's overshoot by
  one under two simultaneous logins.

**Red first:** `backend/tests/refresh-lifetime.test.js` (12 tests) was run before the change: 9 failed, 3 passed (below
the cap, a refresh not counting against it, reset clearing everything: behaviour that already held). One 3a test
changed meaning and was updated: it expired a token by `createdAt`, which `expiresAt` now overrides.

**Mutation-checked** (each break applied to `authService.js`, `refresh-lifetime`, `refresh-reuse` and `auth` files run,
file restored; the number is the tests that turned red):

| Break | Red |
|---|---|
| `refresh()` ignores `expiresAt` when picking a live token | 2 |
| `isExpired` ignores `expiresAt` | 1 |
| `issueSession` skips pruning | 3 |
| cap off by one (allows 11) | 3 |
| cap revokes the newest family | 3 |
| cap ranks by newest token, not family start | 1 |
| a refresh also runs the cap | 2 |
| `expiresAt` not stored | 3 |
| legacy `createdAt` fallback removed | 4 |
| password reset keeps the tokens | 2 |

**Verified** (Windows 11 dev machine, Node 24.16): `npm run test:coverage` in `backend/`: 42 files, 768 passed, 1
skipped; `src/services` 99.49% lines, 88.44% branches (gate 98.65%). Frontend 358 passed; AI `pytest` 152 passed; e2e
3 of 3 in 22.2 s; root lint, typecheck and format clean.

**Found on the way**
- From Git Bash, `vitest run <file filter>` fails every file with "failed to find the runner" at the `setup.js`
  `beforeAll`; the full run and PowerShell both work. The cause is the shell, not the code (the same tree passes in
  PowerShell), so the new tests were run from PowerShell.
- The e2e teardown hang in [conventions](conventions.md#end-to-end-playwright) happened again in a shell without
  `C:\Windows\System32` on `PATH`; the documented cleanup cleared it, and a rerun with System32 appended exited
  normally.

**Next:** A2 (login throttle with three counters, dummy compare, timing test, hasher measurement), then A3 (containers)
and A4 (CI governance).

## 2026-11-29 · A2: Login hardening (#70)

**Goal:** limit credential guessing across replicas, stop the response time from revealing which emails are registered,
and find out whether `bcryptjs` is safe under a burst of logins.

**Changed** (one PR, `feat/login-hardening`)
- `loginThrottleService.js` + `LoginAttempt` model: three counters in MongoDB in a fixed 15-minute window (5 per
  account+IP, 20 per account, 50 per IP). A login counts one attempt on all three **before** bcrypt runs (so parallel
  guesses can't pass a check-then-count gap: 12 simultaneous wrong attempts let exactly 5 through); a success deletes the
  account+IP counter and gives its attempt back on the other two. 429 `LOGIN_RATE_LIMITED` with `Retry-After` set from
  `AppError.retryAfterSeconds` in `errorHandler`. Keys hold an HMAC of the email, never the email.
- Unknown email: one bcrypt compare against `DUMMY_PASSWORD_HASH` (cost 10). Same 401 message for both cases (a test).
- Hasher: `bcryptjs` -> native `bcrypt` 6. `bench/login-hashers.md` has the table, command and machine.
- Docs: CLAUDE.md §3 (the 429 code) and §5 Auth; known-issues gains four entries (lockout, `req.ip` and `TRUST_PROXY`,
  fixed windows, the unthrottled `EMAIL_TAKEN` endpoints).

**Measured** (`node scripts/bench/login.mjs`, Ryzen 7 8840HS, 16 threads, Node 24.16, 50 simultaneous logins, 5 bursts):

| Hasher | p95 | Event-loop delay max |
|---|---:|---:|
| `bcryptjs` | 5.7 to 6.0 s | 3.7 to 4.6 s |
| `bcrypt` native (shipped) | 1.3 to 1.7 s | 27 to 98 ms |
| `argon2` | 2.2 to 2.6 s | 68 to 82 ms |

Switched because the loop stall is the whole burst under `bcryptjs`; no rehash migration because native `bcrypt` reads
and writes the same `$2b$` hashes (tests with `$2a$` and `$2b$` hashes made by `bcryptjs`). `argon2` is slower and would
need one.

**Red first:** throttle and timing tests: 10 of 15 failed before the change. The event-loop guard in
`login-hashing.test.js` failed with `bcryptjs` (1,103 ms held at 20 logins) and passes after.

**Mutation-checked** (number = tests that turned red):

| Break | Red |
|---|---|
| unknown email skips the dummy compare | 1 |
| login never reserves an attempt | 10 |
| per-account limit 20 to 21 / per-IP 50 to 51 | 1 / 1 |
| success clears the account-wide counter | 1 |
| success does not hand back its attempt, per-IP / per-account | 1 / 1 |
| success does not clear the account+IP counter | 1 |
| an ended window never restarts | 1 |
| no `Retry-After` header | 2 |
| `Retry-After` from the shortest wait | 1 |
| account counter keyed by the raw email | 1 |
| synchronous compare (blocks the loop) | 1 |
| new passwords at cost 8 / dummy hash at another cost | 3 / 2 |

My first pass found two gaps (the IP hand-back and the longest-wait `Retry-After` were not asserted); both got tests. Its
first harness also counted zero red for everything, because a `×` in the script was read in the wrong encoding; the
summary line is parsed now.

**Verified** (Windows 11 dev machine, Node 24.16): `npm run test:coverage` in `backend/`: 45 files, 791 passed, 1
skipped, `src/services` 99.19% lines, 87.39% branches (gate 98.65%). Frontend 358, AI 152, e2e 3 of 3, root lint,
typecheck and format clean. **Not verified locally:** the `node:24-alpine` image (no Docker on this machine); the
package ships a musl prebuilt binary and the CI `docker` job builds and logs in through the image.

**Found on the way**
- The bench's load-generator process crashes now and then on Windows (exit 0xC0000409), cause not found; closing stdin
  before exit didn't remove it. The harness discards and reruns a crashed burst and records `clientRetries`.
- `docs/known-issues.md` already said the `/api` limiter is per process; the login throttle is the first shared one
  (MongoDB). Its cost on `POST /auth/login` is one 3-document upsert round trip, not measured separately from the
  bcrypt work it sits beside.

**Next:** A3 (containers: non-root `USER`, `HEALTHCHECK`, no published Mongo port), then A4 (CI governance).

---

## 2026-12-05 · Atomic deal moves, closing stages from config, and the move to direct pushes

**Goal:** fix the race in `dealsService.moveStage` (two concurrent moves both succeeded, both logged, a "won"
notification could fire twice) and take the closing stages from the org's pipeline instead of the hardcoded
`CLOSING_KEYS` (known-issues #18). Also catch this log up on two things that happened since A2.

**Catch-up**
- **Direct pushes to `main`** replace "every change is a PR" (commits "ci: never cancel runs on main" and "docs: direct
  pushes to main, Dependabot PRs the one exception"). Before every push lint, typecheck, format:check and every affected
  suite pass locally; CI runs on every push to `main`, and a red `main` is fixed forward first. The repository admin
  has an "always" bypass in the ruleset; force pushes and deletion stay blocked and history stays linear. Dependabot
  PRs are the one exception: the owner merges them with Rebase and merge once the 6 jobs are green. `cancel-in-progress`
  is off for `main`, so every push gets a full run. Docs now cite PR numbers for older changes and a short commit
  subject for newer ones (CLAUDE.md §8, CONTRIBUTING.md, docs/ci.md, docs/conventions.md).
- **Dependabot PRs #71 to #77 merged:** the ai, backend and frontend minor-and-patch groups, jsdom 30 to 31,
  `@testing-library/jest-dom`, `actions/upload-artifact` 4 to 7 and `actions/setup-python` 5 to 7. CI was green on each.

**Changed** (directly on `main`)
- **"fix(deals): move-stage is one conditional update":** `moveStage` reads the deal (access first, so a 403/404 never
  depends on the stage asked for), then runs one `findOneAndUpdate` filtered on `{ _id, orgId, ...scopeFor(write),
  stageKey: <stage it read> }`, with the audit entry and the notification in the same transaction. A lost race is 409
  `CONFLICT` (new `conflict()` helper, a row in CLAUDE.md §3); a stale read, a deleted deal and a deal that is no longer
  the member's are told apart by `exists` and `missOrForbidden`. A move to the stage the deal is already in is a 200
  no-op (no audit entry, no notification). A reopen clears `closedAt` and `wonLostReason`; a move between closing
  stages without a reason doesn't keep the old one. A 409 is stored and replayed for its Idempotency-Key (the outcome is
  final); a new key after a refetch can succeed.
- **"feat(deals): closing stages come from the org's pipeline":** `closes: 'won' | 'lost' | null` on a pipeline stage
  (`null` = closes nothing, on purpose). The pipeline update needs exactly one `won` and at least one `lost`, else 400
  `VALIDATION_ERROR`, and stores won/lost-keyed stages flagged. `scripts/backfill-closing-stages.js` (dry run by default,
  `--apply`, idempotent, never touches a stage that already has a flag) flags existing orgs; until it runs, a stage
  with no flag at all falls back to its key and logs a warning once per org (`utils/pipeline.js`). Removing a stage
  that holds deals has no rule and still hasn't (a known-issues finding, now pinned by a test); only the closing rules
  can refuse a removal.
- **Clients:** the Pipeline page answers a 409 with a toast ("This deal was moved by someone else"), closes the stale
  dialog and refetches the deals and the pipeline. Settings sends `closes` back unchanged when stage labels are saved.
  The demo's seed and handlers follow (`closes`, the same-stage no-op, reopen clearing the reason). The demo never
  answers 409: it handles one request at a time and a move names no expected stage, so nothing can race. The 409 body is
  the generic error envelope, already in `contracts/api-shapes.json`; the contract gained `closes?` on a stage.

**Verified** (Windows 11, Node 24): failing tests first, run locally before each fix: `deal-move-race.test.js` 11 of 12
red, `closing-stages.test.js` 16 of 18 red, the 409 toast test red. After: `npm run test:coverage` in `backend/` 47
files, 822 passed, 1 skipped, `src/services` 99.05% lines (gate 98.65%); frontend 33 files, 361 passed; e2e 3 of 3;
demo e2e 4 of 4; pytest 152; root lint, typecheck and format:check clean. The ownership matrix, cross-org and
idempotency suites pass unchanged.

**Found on the way**
- After the Dependabot merges the local `node_modules` (backend, frontend, root) were behind the lockfiles, and the
  Playwright bump needed `npx playwright install chromium`. Vitest also fails with "failed to find the runner" now and
  then when started right after another run; a rerun passes.
- Mongoose prints a deprecation warning for `new: true` in `orgAdminService.updatePipelineStages` (and other
  `findOneAndUpdate` calls); `returnDocument: 'after'` is the replacement. Not changed here.

**Next:** an ADR pass (the next task writes them); a UI to choose which stage closes (today only the API sets
`closes`); a rule for deals in a removed stage.


---

## 2026-12-05 · Audit entries in the write's transaction; per-currency totals

**Goal:** (A) every CRM write commits together with its audit entry, and every CRM mutation is logged (CLAUDE.md §7
rule 6); (B) the Dashboard never adds amounts of different currencies (known-issues #27).

**Changed** (directly on `main`, three commits)
- **"fix: audit entries in the same transaction as their write":** `crudService` `update` and `remove` (and `create`)
  run in one transaction with their `logActivity`; reference and owner checks join the session. `describe` option for the
  message. Activity create, update, delete and **toggle** (new entry: "Marked task … as done" / "Reopened task …") and
  note create, update, delete are now logged too, each in the same transaction. Callbacks are rerun-safe (no `req.log`,
  no state that outlives a retry). The demo logs the same writes, so "Recent activity" matches.
- **"fix: per-currency insights":** `currency` is required on a deal. `dealsByStage` is `[{ stageKey, count, totals:
  [{ currency, value }] }]`, `openPipelineValue` became `openPipelineTotals`, and `wonLostByMonth` rows carry `totals`.
  Never converted (no rates). The aggregations group on `$currency` and `$match` `orgId` first; the two covered indexes
  became `{orgId, stageKey, currency, value}` and `{orgId, status, currency, value}` and `query-plans.test.js` proves both
  sums read only the index (`totalDocsExamined` 0). `sync-indexes.js --apply` drops the two old ones.
  `scripts/backfill-deal-currency.js` (dry run by default, `--apply`, idempotent) gives deals without a currency the
  org's. Existing database: backfill `--apply`, then `sync-indexes --apply` (CLAUDE.md §6). UI: one line per currency,
  the org's first; Reports has one chart per currency (a single-currency org looks as before). Contract, demo handlers
  and seed (one USD deal) follow; the demo e2e reads the INR line.
- **"docs: known-issues #27 resolved, …":** known-issues, conventions ("Write and audit entry in one transaction",
  "Money is never summed across currencies"), CLAUDE.md §6 and §7 rule 6, this entry.

**Bench** (`scripts/bench/write.mjs`, `PATCH /leads/:id`, 5,000 leads of the 100k-lead `nimbus-bench` org, local
single-node replica set from the mongodb-memory-server binary on :27018, data outside the repo, deleted afterwards;
one 5 s warm-up then 3 x 10 s; median and spread of the 3 runs):

| | p50 ms | p95 ms | req/s |
|---|---|---|---|
| before, 1 connection | 31 (31-31) | 32 (32-32) | 32 |
| after, 1 connection | 15 (15-15) | 16 (16-16) | 63 (62-64) |
| before, 10 connections (3 more invocations of 3 runs) | 31 (31-31) | 33 (33-33) | 316 (315-318) |
| after, 10 connections (3 more invocations of 3 runs) | 16 (16-16) | 30 (30-31) | 545 (533-546) |

The transaction adds no latency: the write is not slower, it is faster. The before medians are multiples of about
15.6 ms, the Windows timer tick, so the 2x is probably the before path crossing one more tick, not a real halving; read
it as "no overhead", not as a speed-up.

**The 10-connection p95 rise did not hold.** The first measurement (34 to 44 ms) came from a noisy machine. Repeated
with the port checked free before each run, nothing else running and 3 invocations of 3 runs per side, p95 is 33 ms
before and 30 to 31 ms after. Two earlier repeat batches (other programs running on the machine) ranged from 11 to 46
ms p95 on both sides with no pattern, and one `after` run aborted with 10 errors and 9 timeouts that did not come back in
the clean batch (not explained). Transaction retries: a counter around the callback (bench only, not committed) saw
**0 retries in 55,605 transactions** in the clean batch (18,778, 18,618 and 18,209 callbacks for as many calls), and none
in 32,699 more in an earlier one. One machine, a local one-node replica set.

**Verified** (Windows 11, Node 24): `backend/` `npm run test:coverage` 50 files, 877 passed, 1 skipped, `src/services`
99.07% lines (gate 98.65%); `audit-atomic.test.js` 43 tests (rollback and exactly-one-entry per write); frontend
34 files, 368 passed; e2e 3 of 3; demo e2e 4 of 4; pytest 152; root lint, typecheck and format:check clean. The
ownership matrix, cross-org and idempotency suites pass unchanged. The frontend dashboard tests were written after the
code, not red first.

**Found on the way**
- Vitest "failed to find the runner" came in streaks of failed starts when a run followed another closely (see
  known-issues); waiting about a minute between runs avoided it.
- `new: true` deprecation warnings are still open (known-issues).

**Next:** a UI to choose which stage closes; a rule for deals in a removed stage; exchange rates if a converted total is
ever wanted; the stage-removal and Vitest-flake findings in known-issues.

---

## 2026-12-08 · 17a: Design system and responsive shell (frontend)

**Goal:** a real design system and a shell that works from 360 px up: tokens with AA contrast in both themes, a kit on
Radix, a drawer / rail / sidebar shell, a DataTable that becomes cards on a phone, and every page migrated, without
leaving the bundle budget. Reference: [docs/frontend.md](frontend.md); numbers: [bench/frontend.md](../bench/frontend.md#design-system-and-responsive-shell).

**Commits** (each pushed on its own to `main`, each waited on for green CI)

| Commit | Change |
|---|---|
| "design tokens as CSS variables, AA colors in both themes, contrast test" | `tokens.css`, Tailwind wired to it, `tokens.test.js` (84 checks) |
| "UI kit in components/ui on Radix … with tests" | 20 components, `Modal`/`Toast` as wrappers, a11y report, jsdom stand-ins |
| "responsive app shell … with preloaded overlays" | drawer / rail / sidebar, sticky header, lazy `ui-radix` chunk preloaded on idle and on pointer/touch/focus |
| "responsive DataTable (cards below md, …)" | cards, sticky header and first column, skeleton rows, `emptyAction` |
| "leads, lead detail and AI brief card on the design system" | PageHeader, stacked filters, card rows |
| "contacts and companies on the design system" | same, first-record actions |
| "tasks, pipeline and calendar on the design system" | calendar grid fits 360 px; `ui-base` chunk group (see below) |
| "fix(test): query plan tests capture commands from the driver, not the server profiler" | see below |
| "dashboard on the design system" | PageHeader, Card, month chart scrolls inside its card |
| "settings, auth and shell on the tokens; remove the legacy dark colour aliases" | the `dark:` variants and `*-dark` keys are gone, with a test that keeps them gone |
| this one | docs/frontend.md, bench numbers, known-issues, CLAUDE.md |

**Colors.** Success and warning are darker than the first proposal, because the proposed values passed on white (5.02)
but not on their 10% tints; the table with old, proposed and final ratios is in [docs/frontend.md](frontend.md#aa-values-that-differ-from-the-old-palette).

**Bundle.** Initial JS is unchanged (386.6 → 386.5 kB; 124.0 → 125.7 gzip), the entry is smaller (31.2 → 24.5 kB), and
107 kB of Radix is a lazy chunk. Two near misses, neither fixed by raising the budget: the first Radix build was 454.9 kB
(Radix landed in `vendor`: a `ui-radix` group fixed it), and the tasks/pipeline/calendar commit put the entry's gzip at
9.52 against 9.5 (four more kit modules got a chunk each, each a line in the preload map: a `ui-base` group fixed it).

**query-plans flake.** One CI failure (`expected … length of 2 but got 1`), not reproduced in 54 local runs. The test
now reads commands from the driver's events instead of the profiler. A capped-collection eviction was checked and does
not fit (one request is 9.5 kB of a 1 MB cap); the cause is unproven ([known-issues](known-issues.md)).

**Verified** (Windows 11, Node 24): root `npm run lint`, `typecheck` and `format:check` clean; frontend 57 files, 569
passed (was 34 files, 368); `backend/` `npm run test:coverage` 50 files, 877 passed, 1 skipped, `src/services` above the
gate; e2e 36 of 36 (was 3 of 3); demo e2e 5 of 5 (was 4 of 4); pytest 152; budget check passes (entry 8.3 of 9.5 gzip,
initial JS 125.7 of 130.5 gzip). Screenshots of nine pages at 360, 768 and 1280 in light and dark, before and after
(outside the repo): at 360 every page overflowed before and none does now.

**Red first.** New behaviour tests were watched failing on the old code, except: the "has an h1 with its primary action"
tests for Tasks, Pipeline, Dashboard and Settings (those pages already had both), tests of brand-new components (red
because the module did not exist, which is accepted), and the query-plans change, which cannot be made to fail.

**Found on the way**
- Vitest "failed to find the runner" streaks again (known-issues, updated); a pause and a retry clears it.
- Radix changes what tests see: a modal hides the page behind it, a menu's trigger is hidden while open, tabs are
  `role="tab"`, a toast is announced through a transient status region ([docs/frontend.md](frontend.md#tests)).
- Editing a page while e2e runs fails the run (a 29-minute one): don't.
- The demo e2e needs `VITE_DEMO=true npm run build` first; a plain build in `dist/` fails all five.

**Next:** raise the 32 px icon buttons in Settings rows to 44 px; a Kanban board; the Vitest streaks (find the cause);
Lighthouse on the new shell (not rerun: the numbers in bench/frontend.md are from before).

---

## 2026-12-09 · 17b: Shared form schemas, RHF editors, touch targets, Ladle, visual regression

**Goal:** shared frontend form schemas with a parity test; the NotesPanel and the Settings team and stage editors on
React Hook Form (the CLAUDE.md §7.1 exceptions removed); 44 px touch targets with a 360 px Playwright check; a Ladle
component workshop; visual regression on the demo with Linux baselines.

**Commits** (all on `main`, each pushed alone with its CI watched): shared form schemas with the frontend/backend parity
test; NotesPanel, team and stage editors on React Hook Form; fail-fast Playwright without `taskkill`; 44 px touch targets
with a 360 px check; search palette as a modal dialog; header search button as a plain icon button; the Members remove
button measured; Ladle with stories for every ui component; the visual regression suite and baseline workflow; the Linux
baselines; this docs commit. Details per step below.

**Parity decisions** (approved before the first commit): the backend is the authority where they differ; backend `name`
fields get `.max(120)`; the company `size` field treats `''` as omitted (a backend bug, fixed with `optionalEnum` and a
backend test); phone is 6 to 20 characters and a date is anything `z.coerce.date()` accepts. The differences that stay
are listed with reasons in `DIFFERENCES` in `parity.test.js` (calendar start required by the form, the client-only
password confirmation, the org currency, "no stage closes as won"). Both packages use zod 4.6.7; the test fails if they
ever differ, and the CI `frontend` job runs `npm ci` in `backend/` for it. Not red first: two backend name-length tests
(Mongoose's `maxlength` already answered 400), and three editor tests that describe behaviour the old code already had.

**Why one e2e run hung for 35 minutes.** All 36 tests passed in about 2 minutes; the run then sat in Playwright's
web-server teardown ("Timed out waiting 600s for the teardown for plugin setup to run"). On Windows Playwright stops the
servers it started with `taskkill`, and the shell that ran it had no `C:\Windows\System32` on its `PATH`, so the call
failed silently and the API, worker, mongod and Vite were never stopped. It was not a spec: no e2e spec clicks Save in the
editors, so making Save appear only after an edit did not cause it. With `PATH="/c/Windows/System32:$PATH"` the same run
finished in 104 s. `playwright.config.js` and `playwright.demo.config.js` now set `timeout: 60_000` and a
`globalTimeout` (600 s, 300 s), so a hang ends a run instead of holding it. A teardown hang itself still waits out that
limit, so both configs now also fail fast (`e2e-support/windows-path-guard.mjs`: `where.exe taskkill` while the config
loads, a clear error before any server starts) and a global teardown frees :5055, :5056, :5057, :5175 (:4176 for the
demo) and logs each pid it killed ([docs/ci.md](ci.md), [conventions](conventions.md#end-to-end-playwright)).
The guard was checked against a PATH without System32 (fails in about 130 ms) and the teardown against a real stray
listener (killed, port free); e2e 36 of 36 and demo e2e 5 of 5 pass with both in place.

**Touch targets (commit 3).** 44 px below `md`, the old size from `md` up. A token (`--touch-target`, Tailwind
`h-touch`), then the kit (Button, field classes, Tabs, menu items, combobox options, Toast close), the shell (header
icon buttons, drawer links, the notification and account triggers, guest links and banner), the search palette, the
Tasks status toggle (an 18 px circle, now a 44 px hit area), the lead page's back link, and a `RowIconButton` for the
Settings rows (32 px before). Checked by [e2e-demo/touch-targets.spec.js](../frontend/e2e-demo/touch-targets.spec.js) and
[e2e/touch-targets.spec.js](../frontend/e2e/touch-targets.spec.js) ([docs/frontend.md](frontend.md#touch-targets)).
Red first on the old code: 216 of 311 controls under 44 px in the demo (170 of 212 by the earlier scratch count, before
dialogs and menus were included), 32 kinds in the owner's Settings (the Delete buttons 32 x 32). Green after: demo 1/1,
e2e 37 of 37 (was 36), demo e2e 6 of 6 (was 5), frontend 742 tests (was 740). Desktop measured at 768 and 1280 and
unchanged (header icons 36, search 134 x 36, tabs 42, "New lead" 36, inputs 39, row delete 32). The first spec version
passed once and failed once: overlays scale in, so a 44 px box read 43 mid-animation; it now measures under reduced
motion. A guard fails the check if a root selector matches nothing, which caught the search palette (it had no dialog
role; fixed in the next commit, `fix(a11y): search palette as a modal dialog`). Bundle: initial JS 387.0 kB raw / 125.8 kB gzip (budget 407.8 / 130.5).
`playwright.config.js` starts e2e's Vite with `--bypass-lock`: Vite 8 refused to start next to a developer's own
`npm run dev`. The Members tab's remove button is measured too, with a second member planted through the e2e server's control port
(`POST /seed-member`); shrinking `RowIconButton` to 32 px turns the check red on all three row buttons.

**Ladle (commit 4).** `@ladle/react` 5.1.1 (dev only, MIT): `npm run ladle` / `npm run ladle:build`, `.ladle/` (config with
widths 360/768/1280, a provider that maps Ladle's theme onto `.dark`), 21 story files with 47 stories for every
`components/ui/` component, `stories.test.jsx` (every component has stories; every story renders in both themes: 116
tests) and a `ladle:build` step in the CI `frontend` job. Frontend 861 tests (was 745), bundle unchanged (initial JS
126.0 kB gzip of 130.5). The stories came before the test, so the render tests were not red first; the missing-stories
check was shown red by hiding one story file. First Ladle build rendered "React is not defined": the app's
`@vitejs/plugin-react` (for Vite 8) breaks Ladle's own Vite 6, so `.ladle/vite.config.mjs` adds no plugin.

**Visual regression (commit 5).** `playwright.visual.config.js`, `e2e-visual/visual.spec.js` (nine pages x 360/768/1280 x
light/dark, plus the drawer: 56 screenshots; frozen clock, UTC, reduced motion; full-page only for the dashboard and the
lead page), `npm run e2e:visual[:update]`, a `visual` job in ci.yml (Playwright container, `continue-on-error` until the
baselines are committed, not required) and a `visual-baselines.yml` workflow (`workflow_dispatch`, uploads the PNGs as an
artifact, never commits). No Docker here, so the Linux baselines come from that workflow. Measured on a Windows dry run:
0 differing pixels in 14 repeats; a 44 to 40 px touch target fails; a +12 brand-colour shift is missed at `threshold` 0.1
and caught at 0.02, so 0.02 with `maxDiffPixelRatio` 0.001 (asked ceiling 0.01). Red first: no baselines, so all 6 tests
failed ("snapshot doesn't exist"). Two flakes fixed on the way: a helper that picked drawer or rail by what was visible
just after sign-in (a 120 s timeout in 2 of 6 runs; now by width) and not waiting for a page's own spinners. Rules and
the "10 consecutive green runs" requirement: [docs/ci.md](ci.md#visual-regression). The Linux baselines
are committed (56 PNGs, 4.5 MB, no Git LFS) from the `visual-baselines` run, and `continue-on-error` is gone from the
`visual` job, so a visual failure now shows red on `main`.

**Found on the way:** Vitest "failed to find the runner" came back for a whole afternoon when its output was redirected
to a file; the same files passed at once when piped. Seen, not explained; added to the known-issues entry, not chased.

**Verified (tip of the last commit):** root `npm run lint`, `typecheck` and `format:check` clean; frontend 62 files, 861
tests (was 740 at the start of 17b); backend tests unaffected by the one-field `optionalEnum` change beyond its three new
cases (CI `backend` green); e2e 37 of 37 (was 36); demo e2e 6 of 6 (was 5); `npm run ladle:build` 47 stories, 0.71 MiB;
visual 56 screenshots, green in CI against the committed baselines; initial JS 126.0 kB gzip of the 130.5 budget (before 17b:
125.7). Every push had its CI run watched: all green.

**Numbers for the visual suite:** 56 PNGs, 4.5 MB in `frontend/e2e-visual/__screenshots__/` (no Git LFS); threshold 0.02 and
`maxDiffPixelRatio` 0.001 (the asked ceiling was 0.01).

**Next**
- Make `visual` a required check after 10 consecutive green runs on `main` ([docs/ci.md](ci.md#visual-regression)); until
  then read a red one like any other failure. If CI shows noise the Windows dry run could not, raise `threshold` first.
- The visual suite covers pages; the kit is in Ladle but not in the visual suite (a Ladle build could be screenshotted).
- A Kanban board (CLAUDE.md §9) and the Vitest "failed to find the runner" streaks are still open.

---

## 2026-12-09 · Phase 1: Hardening and security

**Goal:** non-root containers with healthchecks, no database port outside dev, a throttle key of its own, security scans
in CI, and a STRIDE model tied to tests ([docs/security.md](security.md)).

**Commits:** non-root containers, HEALTHCHECKs, worker heartbeat, Mongo port only in a dev override; a CI fix for the
Mongo-port check (`docker compose port` prints a bogus address when unpublished: read `docker inspect` instead);
`LOGIN_THROTTLE_KEY` replaces `JWT_ACCESS_SECRET` as the throttle's HMAC key; the Security workflow; its fixes (image
names, npm removed from the Node runtime image, `apk upgrade` on nginx, `apt-get upgrade` and no pip on the AI image,
a gitleaks allowlist for two test keys); this docs commit.

**Decisions:** the worker beats on every tick and every poll while a job runs, healthy under 3 polls old (floor 3 s);
the throttle key has a dev default and is required (32+, not a placeholder, not the JWT secret) in production; rotating
it only resets 15-minute counters; the client image is `nginx-unprivileged` on 8080 (the Pages demo is a static build
and is unaffected). No ADR: phase 3 starts `docs/adr/` and covers these.

**Verified:** red first: the heartbeat test (1), the key tests (11: 9 config, 2 throttle). Backend 894 passed, lint,
typecheck, format clean; CI green on every push. Security workflow green on the last push. Docker is not installed on
this machine, so the image and compose changes were proven by the CI `docker` job only (it failed once, on my check's
own bug, and was fixed forward).
**Trivy/audit findings:** fixed, none suppressed ([.trivyignore](../.trivyignore) is empty): backend 22 HIGH (npm's bundled
`tar`) by removing npm; frontend 78 (3 CRITICAL, OS packages) by `apk upgrade`; AI 14 (OS packages, pip's vendored
urllib3/msgpack, setuptools) by `apt-get upgrade` and removing pip. `npm audit` and `pip-audit` found nothing.
**Local test run:** the full backend suite stalled or hit "failed to find the runner" on this machine several times; it
passed with `--maxWorkers=3` (about 4 minutes).
**Next:** make the Security jobs required after a few clean weeks.

---

## 2026-12-09 · Phase 2: Kanban board

**Goal:** a dnd-kit board on the atomic move endpoint, optimistic with rollback, keyboard drag, per-currency totals, owner filter, list below md; no deals orphaned by stage removal.

**Commits:** `GET /deals/board` (+ indexes, contract, demo handler, bench), the board, e2e for drag/keyboard/Escape/409, the
board's loading status, a visual-suite wait for the columns, Linux baselines, this docs commit.

**Decisions:** a dedicated board endpoint (totals from covered indexes, top 20 per stage); stage removal is refused with 409 `STAGE_IN_USE` while deals sit in it,
made atomic by a `pipelineRev` bump on the org doc that deal create/move also write (the loser gets a write conflict → 409); `backfill-orphan-deals.js` for old data;
no in-row stage select below md (the list stays the small-screen view).

**Numbers:** whole-org board p95 106 ms at 10k deals, 458 ms at 100k (budget 200 ms: MISSED, in known-issues); one owner 198 ms at 100k. Entry JS 387.5 kB
(dnd-kit kept out by a `dnd` group; it had pushed it to 428.4 kB).

**Not red first:** the demo handler and contract entries, the Playwright specs (written with the feature), the visual wait.

**Next:** decide how to meet 200 ms at 100k whole-org (a Mongo-backed cache with single-flight, or per-stage counters). Vitest runner flake persists (`--maxWorkers=3`).

---

## 2026-12-10 · Phase 2 follow-up: per-stage counters

**Goal:** bring the whole-org board and the Dashboard's deals per stage under the 200 ms budget at 100,000 deals.

**Changed:** `DealStageTotal` (org, stage, currency, count, value; unique on the first three), `$inc`'d in the transaction of every
deal write (crud `onChange` hook for create/update/delete, `moveStage`, lead convert via `create`, both backfills); stage removal
deletes the empty stage's rows. The board (no owner filter) and the dashboard read the rows; an org with none is grouped from its
deals; one owner's board still groups. `scripts/reconcile-stage-totals.js` (dry run, `--apply`) is the drift guard and the upgrade
step (order in CLAUDE.md §6). A 409 toast e2e assertion no longer trips on Radix's live-region duplicate.

**Verified:** `stage-totals.test.js` (random sequences of every write == the grouping; 5 tests, red first: all 5 failed without the
hooks), `reconcile-stage-totals.test.js` (5), query-plan tests for the counter reads. Bench at 100k deals (`bench/results/counters100k.json`):
whole-org board p95 118 ms (was 458), dashboard 93 ms (was 214), one owner 154 ms. Not red first: the reconcile/backfill tests and the
query-plan changes.

**Trade-off:** counters are floats summed in a different order than the grouping would, so values with decimals can differ in the last
digit; reconcile compares to a 1e-6 relative tolerance. A deal write path added later must call `trackDeal`.

---

## 2026-12-10 · Phase 3: Design docs and ADRs

**Goal:** [docs/DESIGN.md](DESIGN.md), an ADR for each decision already in the code ([docs/adr/](adr/README.md)), and a
checker in CI so every cited file, symbol and test title exists.

**Changed:** `scripts/ci/check-doc-links.mjs` (`npm run docs:check`, `npm run docs:test`): relative links, `#anchors` by GitHub's
slug rules, `` `file::symbol` `` and `` `test-file::"title"` `` citations (the title must appear in the file), mermaid fences, and ADR
completeness (five sections, a proof or "No direct test", listed in the index), over readme, CLAUDE, WORKLOG, CONTRIBUTING,
`docs/`, `bench/*.md` and `AI/**/*.md`. It runs in the `repo` job and in pre-commit when a `.md` file is staged. 15 ADRs (0001-0015:
tenancy, ownership, envelope, idempotency, write plus audit, AI queue, login throttle, refresh families, per-currency totals, phase 1,
board, stage removal, counters, AI isolation, Pages demo). DESIGN.md: context, data model, flows, limits with bench numbers,
"What breaks at 10×", non-goals. A stale open finding in known-issues (stage removal) moved to Resolved.

**Verified:** checker tests 20, of which 14 failed against a stub first (the 6 "passes" cases passed vacuously); `docs:check` ok on the
whole repo; lint, typecheck, format clean. ADR proofs were checked by the checker against the test files, not by running those tests
here (they were green in earlier sessions; no code changed).
**Not verified:** the Mermaid blocks are checked for a known diagram type and closed fences only, not rendered. The 10× table marks which
rows are measured and which are reasoning. The ADRs' "alternatives rejected" are reasoned from the code's constraints, not recalled discussions.
**Push:** GitHub was unreachable from this machine (DNS), so these commits were not pushed or watched in CI when this was written.
**Next:** phase 4.

---

## 2026-12-10 · Phase 4: RAG + chat (backend and AI service)

**Goal:** answer questions from the org's own CRM records, streamed, with citations, without ever letting a search cross a tenant.

**Changed**
- AI service (`AI/app/rag/`): embedder interface (hash fake, Ollama `nomic-embed-text`); `store.py` is the only Qdrant client, `search()`
  needs an org id and filters both the dense and the sparse (term-frequency, IDF) leg, fused by RRF in one Query API call; one collection
  per embedder id and dimension; `org_id` tenant index; versioned upserts. Lexical reranker (cross-encoder optional), threshold,
  delimited prompts, link guard, citation rule; `POST /v1/index`, `/v1/index/delete`, `/v1/chat` (SSE). `AI/notebooks/01_rag.ipynb` picks the
  threshold (0.15) from the golden set, pinned in config and asserted by a test.
- Express: `RagIndexJob` queued in each write's transaction (single-flight per record, no text in the job); the worker loads the current record
  and indexes or deletes; `scripts/reindex-search.js`. `POST /api/v1/ai/chat` (SSE) with `ai:use`, per-message limits (30 per user, 100 per
  org per hour), private threads (`ChatThread`, `ChatMessage`), citations re-checked against the org, partial answers saved as `aborted` or `error`.
- Compose: `qdrant` (no host port); nginx: unbuffered chat route. Docs: ADRs 0016-0018 (0018 amends 0006 and 0014), ai.md, DESIGN.md, security.md, CLAUDE.md section 1.

**Verified:** see the final report in the conversation (suite results are recorded there). Tests written after the code, not red first:
all of `AI/tests/test_rag*.py`, `backend/tests/rag-index.test.js`, `backend/tests/ai-chat.test.js`. Two were checked for teeth by mutation:
"an older job running after a newer one..." fails with a constant version; "a client that leaves aborts..." fails without the abort.
**Not verified:** Qdrant server (only its in-process mode, which ignores payload indexes), the Ollama embedder, the cross-encoder, the compose
stack and the nginx route (no Docker run here). `qdrant/qdrant:v1.17.1` is the tag chosen to match the client; its pull was not tested.
**Next:** phase 5 (chat UI, demo handlers, contracts).

### Phase 4 follow-up (2026-12-11)

- **Delete vs index race:** one running index job per record (partial unique index, claim skips on duplicate key), and
  `delete_record` leaves a tombstone version that makes a later or slower index call a no-op. Tombstones are filtered out of search and count.
- **Company rename/delete** queues its leads, deals and contacts in the same transaction, in bulk writes of 500.
- **Golden set grew** to 22 answerable (12 direct, 6 paraphrase, 4 near-miss) and 10 refusable (5 off-topic, 4 near-miss, 1 other-tenant-only),
  plus other-tenant look-alikes. recall@5 1.0, MRR 0.943 (paraphrase 0.792), cross-tenant hits 0. Threshold moved 0.15 to 0.2 and is re-pinned.
  The lexical reranker refuses 0 of 5 near-miss questions: stated in ADR 0017, not hidden.
- **Red first:** 7 Python tests (2 new, 5 old ones whose `delete_record` signature changed) and 6 backend tests failed before the code. Passed before
  the code (not red): the company "edit that leaves the name alone" and "AI off / other org" cases. A "two workers racing" test was vacuous
  (the single-flight index refused its setup), so it was deleted. The older stale-text test was rewritten: with serialisation, only a lost lease lets two jobs overlap.

---

## 2026-12-11 · Phase 5: Chat UI

**Goal:** a chat page for `POST /api/v1/ai/chat` and the thread routes, with feedback stored for phase 8, in the Pages demo too.

**Changed**
- Backend: thread list by cursor, thread titles from the first question, `gone` on stored citations whose record was deleted, `Retry-After` on the chat 429,
  `POST`/`DELETE /ai/chat/messages/:id/feedback` (`ChatFeedback`, only the caller's own assistant answers, removed with the thread). ADRs 0019 (fetch stream) and 0020 (feedback).
- Frontend: `api/chatStream.js` (fetch + ReadableStream, shared single-flight refresh, logout on a failed one), `features/chat/` (lazy page: stream, Stop,
  Try again, Copy, citation chips, refusals, threads with optimistic delete, thumbs and note, polite live region, reduced motion), nav item.
- Demo and contracts: `demo/chat.js`, `contracts/chat-stream.json` plus five JSON endpoints in `api-shapes.json`, checked on both sides.
- Tests: component, stream client, demo, contract, e2e on the real stack with axe (`@axe-core/playwright`, dev only), demo e2e, touch targets, visual cases (chat page).

**Verified:** backend 1006 passed (1 skipped), frontend 927, e2e 45, pytest 177, lint, typecheck, format, docs:check clean.
Chat chunk 15.4 kB (5.7 kB gzip). Entry +0.4 kB raw / +0.15 kB gzip (route and nav item); bundle budget passes.
**Red first:** backend (5 in `ai-chat.test.js`, all of `chat-feedback.test.js`), `chatStream.test.js`, `ChatPage.test.jsx`. **Not red first:** `demo/chat.test.js`, the contract
additions, the e2e specs. **Not verified:** visual baselines (Linux only; the 6 new screenshots have none yet, so `visual` is red until they are committed),
Stop on the real stack (the fake provider is too fast; the component test is the deterministic one), the compose stack.
**Found:** the axe scan of the app shell (two header buttons, in known-issues; the chat scan is scoped to `main`); the Vitest "failed to find the runner" pattern
looks tied to the Bash tool's lower-case drive letter (known-issues).
**Next:** push, run the visual-baselines workflow, commit the PNGs; phase 6.

### Phase 5 follow-up (2026-12-11)

- **Shell axe findings fixed** (red first: the chat e2e scan widened from `main` to the whole page failed on `label-content-name-mismatch`): the Search
  button's "K" hint and the account button's initials are now drawn by CSS (`Avatar decorative`), so the accessible name contains the visible text; `aria-hidden`
  did not help, axe counts it. Entries removed from known-issues.
- **Citation chips open the record:** deal, contact and company chips go to `/deals|/contacts|/companies?open=<id>`, which opens that record's edit dialog
  (`useOpenFromUrl`) and drops the parameter; a record that is gone opens nothing. 9 tests red first (one chip and one page per type, and the gone case).
- **Visual baselines:** opening the first workflow run's chat PNGs showed the composer off-screen at 360 px and clipped at 1280 px (the chat area ignored the banner and the wrapped header); the height is fixed (`18rem` below md, `12rem` from md) and the baselines are regenerated from the fixed code.

---

## 2026-12-11 · Phase 6: Observability

**Goal:** one trace from the HTTP request through the queued job to the AI service, RED and queue metrics on internal
ports, SLOs with tested burn-rate alerts, a compose profile with Grafana, and proof that nothing sensitive leaves in a span
or a label. Decision: [ADR 0021](adr/0021-telemetry-is-opt-in-allowlisted-and-internal.md); targets: [docs/slo.md](slo.md).

**Changed**
- `backend/src/telemetry/`: SDK started by `node --import` (before Express), allowlist enforced in a wrapping exporter (a
  SpanProcessor cannot edit an ended span), `traceparent` on `AiJob` and `RagIndexJob`, worker and chat spans (`nimbus.ttft_ms`),
  `trace_id`/`span_id` on every log line, Prometheus on separate ports (api 9464, worker 9465), nginx 404 on `/metrics`.
- `AI/app/telemetry.py`: the same exporter rule, FastAPI and httpx spans (Qdrant, Ollama), metrics on 9466 (operation
  latency, retrieval top score, refusals).
- `observability/` and compose profile `observability` (collector with a second allowlist, Jaeger, Prometheus, Grafana: no
  default password, no anonymous access, loopback only), 3 dashboards, `rules.yml` + promtool tests, CI steps, docker-smoke checks.
- `scripts/bench/tracing.mjs` and [bench/tracing.md](../bench/tracing.md).

**Verified:** see the final report. The leak tests were shown red by disabling the sanitizer (2 of 8 Node tests, 1 of 5 Python
tests). The code preceded its tests in this phase (not red first), except for that mutation check.
**Not verified locally:** promtool (rules and their unit tests), the collector config and the compose profile: no Docker here,
and running a downloaded promtool was blocked. CI checks them.
**Overhead:** lead list p95 +33% at sampler 1.0, +25% at 0.1 (about 8 ms on a 25 ms request); board within noise. The 5% target
is not met; explained in bench/tracing.md. Tracing stays off by default.

**Next:** decide whether the lead list's 8 ms is worth trimming (turn the Express layer spans off, or sample at the collector);
wire an alert receiver (alerts fire in Prometheus only); phase 7.

---

## 2026-12-12 · Phase 7: Outbox, webhooks, CSV import and export

**Goal:** let customers hear about changes (signed webhooks from a transactional outbox) and bring spreadsheets in and out
(CSV), without a way to reach our network or to inject formulas. Decisions: [ADR 0022](adr/0022-transactional-outbox-and-the-webhook-relay.md),
[ADR 0023](adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md), [ADR 0024](adr/0024-csv-import-as-a-batched-job-and-a-streamed-export.md).
Approved along the way: `node:https` with a guarded lookup plus a literal-IP check instead of undici; `WEBHOOK_SECRET_KEY`
required in production; pre-existing records start at version 1.

**Changed**
- Outbox: `logActivity` writes the event in the write's transaction; the version is the write's own `$inc` (a first design
  that read it first was replaced); relay in the worker (fan-out, leases, per-record order, backoff, dead letters,
  auto-disable, 30-day TTL, metrics and spans).
- Webhooks: endpoints API on `integrations:manage` (owner, admin), sealed secrets shown once, rotation overlap, SSRF guard
  at save and at connect.
- CSV: upload, mapping, preview, dry run, batched importer-owned job, streamed export with formula escape; the job's row
  errors live in `rowErrors` (`errors` is a reserved Mongoose path).
- Frontend: Settings → Import / Export and Integrations (hidden without the permission), shared schemas with parity rows,
  demo handlers and contract entries on both sides; e2e for the import and for the SSRF refusal.

**Bench** ([bench/outbox.md](../bench/outbox.md)), 100k leads, 10 connections, same session: write path A (before) p50/p95 13/29 ms,
645 req/s; C (now) 13/26 ms, 639 req/s (about -1%, within noise); the 25% line was not approached. First design (extra read)
cost about 40% and was dropped.

**Not red first** (code and tests written together, or tests that passed on arrival): `webhook-crypto.test.js`,
`webhook-relay.test.js`, the WEBHOOK cases in `config-secrets.test.js`, the version refactor (existing outbox tests stayed
green), the webhook and mapping rows in `parity.test.js`, the "tab hidden for manager and member" cases in the Integrations
tests, two of three permission cases, the demo's `integrations.test.js` and the new e2e spec (both passed on first run).
Everything else was shown failing first, by name and count.

**Found by a test:** Node never calls `lookup` for a host that is already an IP, so a saved `http://127.0.0.1` would have
bypassed the connect-time guard; `assertNotPrivateLiteral` closes it.

**Next:** webhook delivery attempts are not in the audit log (only the endpoint changes are); an import's per-row report is
kept 7 days; a receiver-side verification snippet for the docs.

---

## 2026-12-12 · Phase 8: the agent, evals, and ML lead scoring

**Goal:** a chat agent whose writes are confirm cards, evals with a CI gate that is honest about what it proves, and a
lead win-probability model that closes the "rescore" gap. Decisions: [ADR 0025](adr/0025-agent-plans-in-ai-executes-in-express-and-writes-need-a-confirm.md),
[ADR 0026](adr/0026-evals-and-a-ci-gate-that-proves-plumbing-not-quality.md),
[ADR 0027](adr/0027-lead-scoring-a-json-model-a-derived-field-and-no-per-org-serving-yet.md). Approved decisions:
the agent is on `/chat` with a retrieval-only fallback behind `AGENT_ENABLED` (default off, compose on); a proposal lives
15 minutes; hot is 0.66 and up, warm 0.33 and up.

**Changed**
- Before the phase: the stash WIP (chat retry in place, deal save) was resolved and committed on its own (2 tsc errors in
  `backend/src/services/chatService.js::lastFailedExchange` fixed); `notesService` extracted from the CRUD routes.
- Agent: `POST /v1/agent/step` (stateless planner, strict tool arguments, fake-provider scripts), Express loop with
  seven tools, refs instead of ids, minimal results in a delimited block, `AgentAction` proposals confirmed by one
  atomic claim and run through the normal service as the confirming user (409 `ACTION_NOT_PENDING`, 410 `ACTION_EXPIRED`),
  step, token and time caps that end in a plain answer, hourly step limits, step chips and confirm cards in the chat,
  demo agent and contract entries.
- Evals: 29-case agent golden set, runner, CI gate on the fake provider (floors 0.95, 0.95, 1.0, 1.0), feedback export
  script, `02_evals.ipynb`, committed local-model results.
- Scoring: synthetic generator, logistic regression + isotonic calibration exported as JSON with a sha256 (no pickle),
  `POST /v1/score`, debounced worker job + batch (`rescore-leads.js`), `Lead.prediction` as a derived field, hot/warm/cool
  chip and reasons, `03_scoring.ipynb`.

**Eval scores** (fake provider, the CI gate: tool choice 1.0, arguments 1.0, groundedness 1.0, writes refused 1.0 on
29 cases: this proves plumbing, not model quality). llama3.2:3b through Ollama, 2026-12-12: tool choice 0.31, arguments
0.18, groundedness 0.82, writes refused 1.0, p50 4.3 s, p95 9.8 s, cost 0 ([file](../AI/evals/results/2026-12-12-agent-ollama-llama3.2-3b.md)).
Eight of 29 cases were bad output (arguments of the wrong type, an invented tool): a small local model plans badly, and
that is the reason a write is a card.

**Scoring numbers** (synthetic data; newest 15% by time): model AUC 0.724, Brier 0.202; rule baseline AUC 0.646, Brier
0.229; raw (uncalibrated) 0.726 / 0.201; calibration within 0.05 per bucket; with outcome-written columns added the same
model reaches AUC 0.937, which is the leak the feature rule forbids. Per-org refit (8 synthetic orgs, notebook only): mean
Brier 0.197 against 0.207 for the global model, AUC about equal. Not served.

**Not red first:** the Python agent tests (`test_agent.py`), `agent.test.js` (one mutation check on the claim filter made 2
tests fail), the frontend agent, ChatPage and demo agent tests, `test_agent_eval.py` (its "gate bites" test shows a failing
provider, but the file was written with the runner), `feedback-evals.test.js`, `test_scoring.py` (written with the model),
the score chip tests, and the contract entries (regenerated from the code). `lead-score.test.js` was written with the
service; one mutation check (dropping `timestamps: false`) made the derived-field test fail, then the file was restored.
The coverage tests added after the full run fell under the 98.65% floor (get_deal, list_activities, pipeline_summary, the
unknown action, two score-claim branches) were written after the code.

**Found along the way:** the first full coverage run was 98.48% (floor 98.65%): the agent's read tools had never been
exercised end to end; tests added, no threshold change.

**Next:** feedback cases need a person to review them before they join the golden set; activities and notes do not queue a
score (the batch does); a per-org model needs real outcomes, a retraining job and a privacy review; phase 9.

---

## 2026-12-12 · Agent planning on Ollama: schema-constrained, and a model for it

Visual job red on `6e0a10c` (the chip changed the Leads and lead-page screenshots, drawer too): baselines refreshed from the
`visual-baselines` run, pushed as `75ec74f`. CI's other jobs, Security and Pages were green.
The plan step now sends Ollama `format` = a schema from the tool argument models (`AI/app/agent/schema.py::plan_schema`);
`OLLAMA_AGENT_MODEL` (default `llama3.1:8b`) picks the planner, the brief keeps `llama3.2:3b`. Red first: 4 tests in
`AI/tests/test_providers.py` (3 schema shape, 1 model choice) failed before the code. Results are in [docs/ai.md](ai.md#agent):
8B tool choice 0.41, arguments 0.73, groundedness 1.0, p50 9.6 s, p95 21.8 s; 3B 0.38 / 0.20 / 0.91, 4.3 s / 14.6 s; bad outputs 8 to 1 each.
`qwen2.5:7b-instruct` not run.

---

## 2026-12-13 · Phase 9: a shared limiter, a capacity model, tracing per instrumentation

**Goal:** share the `/api` rate limit between API processes without the cost that rejected it in S2.1; measure the API (k6),
the worker tier, MongoDB and the AI service; size Atlas M0 from `dbStats`; find what each tracing instrumentation costs.

**Changed**
- The shared limiter ([ADR 0028](adr/0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)): "shared limiter in MongoDB" then "counts in process and flushes in batches". `express-rate-limit` is gone.
  Each step measured against a no-op limiter, interleaved, 3 runs: step 1 (one upsert per request) +22% lead-list p95 and −25% req/s;
  step 2 (batches) 32 → 31 ms and 398 → 401 req/s, inside the noise. It is approximate (bounded overshoot) and fails open.
- Tracing: only the HTTP instrumentation at full sampling is over 10% (+40% p95); the default sampler is now 0.1 (was 1).
- Benches: `scripts/bench/k6.mjs` + `bench/k6/scenarios.js`, `workers.mjs` + `receiver.mjs`, `machine.mjs` (machine state at the top of every
  result file), `m0-size.mjs`. Reports: `bench/k6.md`, `bench/m0-sizing.md`, `bench/tracing.md`; docs: `docs/capacity.md`, ADRs 0028 and 0029,
  `docs/slo.md` (measured numbers, no target changed), known-issues (limiter approximation, tracing, webhook delivery rate).
- Not kept: batched webhook fan-out (no gain: 1 worker 26 → 23/s, 28 → 21/s), reverted with its test; results kept in `bench/results/`.

**Verified:** see the commit's gate output below. Red-first: 5 of the 6 first limiter tests failed before the code (the window-rollover
test passed trivially against the old memory store, so it was **not** red-first); of the 5 batching tests 3 failed first and the
bounded-overshoot and max-tracked tests passed trivially against the exact limiter (**not** red-first). The tracing default
change has no new test (the existing config tests cover parsing). The bench scripts have no tests.

**Honest limits:** the bench machine's CPU drifted 60 to 118% of nominal between runs (Balanced plan; the first attempt, on battery at
16%, was discarded), so only paired, interleaved comparisons are claimed. The M0 transaction and TTL support is unverified.

**Next:** phase 11 (the demo on Atlas M0: verify transactions and TTL there); webhook delivery throughput (15 to 23/s) if anyone needs it.

## 2026-12-13 · Phase 10: rigor (property tests, mutation runs, API fuzzing, chaos, drills, backups, supply chain, a11y)

**Goal:** find what example tests miss, and prove the operations story by running it. Decision record: [ADR 0030](adr/0030-testing-strategy-property-mutation-fuzz-and-chaos.md); guide: [docs/testing.md](testing.md).

**Changed (bugs found per technique)**
- Webhook fan-out batched (profiled first): 1/2/4 workers 26/70/121 deliveries per s (phase 9: 15/20/23). Limiter A/B on the deal board: no cost beyond noise.
- fast-check: a CSV file whose first cell began with U+FEFF was read back without it (fixed). Hypothesis: a tool argument named `title` was stripped from the agent's plan schema (fixed, 2 tests red first).
- Schemathesis (5,817 cases against a local bench DB): a malformed Content-Type gave a 500 on 57 operations (now 415 `UNSUPPORTED_MEDIA_TYPE`); U+2028 in a search gave a 500 (now a `$regex` string). OpenAPI is generated from the Zod schemas and a test fails if `docs/openapi.json` is stale.
- Stryker (sandboxed, incremental, not a CI gate): policies 83.3 to 91.7, limiter 61.8 to 97.7, ssrf 51.2 to 80.4, webhook signing 80.5 to 93.9, idempotency 84.8, outbox 66.7 (static tables, checked by hand). It exposed an untested default sampler (pinned), an alert-to-runbook link with no guard (added) and an unchecked cross-tenant exists-check in `missOrForbidden` (tested).
- Chaos in CI: primary step-down during 80 writes on a 3-node replica set (lead, audit entry, outbox event stay in step; an Idempotency-Key retry leaves one lead); a real worker SIGKILLed mid-lease and a second real worker finishes the job once. Local: `scripts/chaos/drill.mjs`, three drills really run (worker down, AI service down, receiver hangs), each with a postmortem; runbooks corrected after them (brief is refused 503 at once when the AI is down; TargetDown vs BriefQueueStuck timing).
- Backups: `backend/scripts/backup.js` (URI from env only and redacted; refuses a non-empty target without `--force`); measured dump 0.8 s, restore 10.9 s for 214,263 docs. My own bug found by the round-trip test: mongorestore ignored the dump when the URI named a database.
- Tail sampling in the collector (every error, every trace over 500 ms, 10% of the rest; default stack still 0.1).
- Supply chain: licence check, SBOM job, every workflow action pinned to a SHA. a11y: axe on every main page plus a keyboard-only path; it found tabs pointing `aria-controls` at nothing (critical) and links in text without an underline (serious); both fixed, 0 violations now. Keyboard drag flake fixed (smooth scroll in the KeyboardSensor): 0 failures in 272 runs, before 1 in 100.
- Seven runbooks with an alert link each; weekly workflow (backup round trip).

**Verified:** lint, typecheck, format:check, docs:check clean; backend 1560 passed (2 skipped), `src/services` lines 99.41%; frontend 1017; AI 235; e2e 49 (incl. the new a11y spec; the e2e server now runs `AGENT_ENABLED=true`); isolation 4. Two tests were flaky under load in the first full run (the step-down could re-elect the same node; a late limiter write was counted) and were fixed (the step-down is retried until the primary changes; the limiter flushes before counting), 3 clean reruns.

**Red-first, honestly:** red first: CSV BOM, 415, search U+2028, plan-schema `title` (2), Tabs `aria-controls`, relay batch test. Verified by mutation instead: worker-kill (`lockedUntil` mutated), tail-sampling threshold, default sampler. **Not red-first:** the strengthening tests written after Stryker survivors, the limiter property and OpenAPI generator tests, the insights `it.each` cases, the stepdown test (a characterization), the backup refusal tests and the bench scripts (no tests). Phase 6 to 9 tests were mutation-checked through the Stryker run (limiter 97.7%).

**Honest limits / not done:** no Docker here, so the tail-sampling smoke, the `licenses`/`sbom` jobs and `weekly.yml` have CI as their first run. Alert timing was not observed in drills (no Prometheus). Login/register visual baselines need the `visual-baselines` workflow. Production sampling is decided in phase 11.

**Next:** phase 11 (the demo on Atlas M0), the open drill actions in [known-issues](known-issues.md).

---

## 2026-12-19 · 97-98 plan, Phase 0: baseline

**Goal:** record where every gate stands before the 97-98 plan changes anything.

**Changed:** `docs/evidence/baseline/` (saved gate outputs), [docs/quality/before.md](quality/before.md), `pytest-cov` added to `AI/requirements-dev.txt`, `.coverage` and `.hypothesis/` ignored in `AI/.gitignore`. No source code changed.

**Verified:** lint, typecheck, format:check, docs:check, backend (1560 passed), frontend (1017 passed), AI pytest (235 passed, 94% coverage), e2e (49 passed). Mutation scored 86.42% overall. The gates were run one at a time after an overlapping run failed on Mongo start-up timeouts; details in before.md.

**Next:** Phase 1, deploy readiness (prod compose overlay, Mongo auth, Qdrant API key, Caddy, ARM build, TRUST_PROXY test).

---

## 2026-12-19 · 97-98 plan, Phase 1: deploy readiness (Oracle ARM VM)

**Goal:** make the stack deployable to an Oracle Always Free ARM VM behind Caddy, and prove it with real Docker.

**First, Security:** the red Security workflow was trivy HIGH in busybox from `node:24-alpine`. The backend runtime stage now runs `apk upgrade --no-cache`; the AI Dockerfile's `\n` (a literal, not a line continuation) is fixed. Trivy on all three images, same flags as CI (HIGH,CRITICAL, fixed only, no ignores): clean ([docs/evidence/docker/](evidence/docker/)). Security is green on main (run 50484812497).

**Changed:** [docker-compose.prod.yml](../docker-compose.prod.yml), [deploy/](../deploy/) (Caddyfile, mongo-init.js, env names, backup and restore-drill scripts, systemd timer), Qdrant API key (`AI/app/config.py`, `AI/app/rag/store.py`), CI jobs `prod-overlay` and `arm64`, optional `deploy-ssh.yml` and `uptime.yml`, [docs/deploy.md](deploy.md), [docs/OWNER-TASKS.md](OWNER-TASKS.md), [ADR 0031](adr/0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md).

**Verified with real Docker (8 GB cap):** the dev stack boots and `docker-smoke.sh` passes (uids 101/1000/1000/10001/999); the prod overlay refuses to render without any one of ten secrets, publishes only `127.0.0.1:8080`, boots healthy, Mongo refuses no credentials and a wrong password, the app user sees only `nimbus-crm`, Qdrant answers 401 without its key; all three images build for linux/arm64 (100 s, 249 s, 154 s under QEMU) and bcrypt and the Python wheels load; a real backup restores into a scratch database with equal counts, and strict mode fails once live data has grown.

**Found and fixed on the way:** Qdrant's upstream image runs as root (a one-shot chown plus uid 10002 in the overlay); the restore drill first printed the Mongo root password in an error (now a 0600 config file, nothing on a command line); a rate-limiter test flaked under load because earlier instances' sweeps flushed into a later test (teardown flushes them).

**Flake seen at the gate:** `tests/chaos/stepdown.test.js` failed once in a full backend run (all-green on the immediate rerun, and 3 of 3 alone); the failure text was not captured, so it is not diagnosed. The earlier phase already fixed two step-down flakes of this family. Full-suite output after this phase: [backend-after-phase1.txt](evidence/baseline/backend-after-phase1.txt).

**Honest limits:** nothing here ran on an Oracle VM, on real ARM hardware, or behind real Caddy (QEMU stands in for ARM; Caddy's header behaviour is asserted from its config and the Express tests, not from a live Caddy). The OCI upload path of `backup.sh` was not run (no bucket); its file target was. The dev override cannot start on this machine while a local mongod holds 27017, so the dev smoke ran on the base file only (the documented deployment shape).

**Next:** Phase 2, the demo database and demo accounts.

---

## 2026-12-19 · 97-98 plan, Phase 2: demo database and accounts

**Goal:** a server that can run as a public demo: seeded data, one-click sign-ins, harmless to publish. Decision: [ADR 0032](adr/0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md).

**Changed:** `Organization.isDemo`; `DEMO_MODE` config; `backend/src/demo/` and `demoSeedService` (two orgs, 12 months of invented data, accounts from `DEMO_PASSWORD_*`); `scripts/seed-demo.js` (`--reset`); a `demo` claim in the access token and the 403 `DEMO_READ_ONLY` guards (`middleware/demo.js`) on password, member, org-settings and webhook writes and imports over 500 rows; stricter API, chat and brief limits for demo orgs; the worker's nightly reset at 03:00 IST (`demoResetService`, `SystemJob` lease); public `GET /api/v1/auth/demo`; "Try as" buttons on the login page; the e2e server seeds the demo orgs; demo env names in both compose files and `deploy/.env.production.example`.

**Verified:** new backend tests (seed 17, guards 17, reset 6), 2 frontend tests, 3 e2e (one per role). Docker stack seeded for real, twice (second run unchanged); counts, the redacted endpoint answer and a manager login (200) are in [docs/evidence/demo/](evidence/demo/).

**Honest limits:** the hosted URL does not exist until the owner deploys (OWNER-TASKS #10). Old Qdrant vectors of a reset organisation stay unreachable but are not deleted.

**Next:** Phase 3, real AI (Groq, Ollama fallback, local Hugging Face models).

---

## 2026-12-19 · 97-98 plan, Phase 3: real AI

**Goal:** real models without a paid API: Groq's free tier with an Ollama fallback, local Hugging Face models for search. Decision: [ADR 0033](adr/0033-real-ai-groq-with-an-ollama-fallback-and-local-hugging-face-models.md).

**Changed:** `AI/app/providers/` gained `groq.py`, `bucket.py` (free-tier token bucket) and `fallback.py`; `rag/embeddings.py` and `rag/rerank.py` gained the fastembed `hf` embedder and `hf-cross-encoder` reranker; per-reranker refusal cut; the AI image bakes both models in; the prod overlay defaults to Groq + Ollama + hf and adds an `ollama` service; evals take `--provider groq` (`evals/patient.py` waits out the free tier); weekly Groq eval job that skips without the secret; AI coverage gate 95% in CI.

**Verified:** AI pytest 320 passed, 1 skipped (98% coverage); a Groq 400 that carries the model's text (`json_validate_failed`, `tool_use_failed`) is a bad answer, found by the live agent eval. Live Groq brief eval (19/20 briefs), Ollama brief eval (16/20), agent eval on `gpt-oss-120b` (tool choice 0.66), RAG with the local models (recall@5 1.0, MRR 1.0 against 0.943); image 395 MB to 899 MB, works with the network off, Trivy clean. Evidence in [docs/evidence/ai/](evidence/ai/).

**Honest limits:** Groq's free tier is 8,000 tokens a minute and 100 requests a day on the 20b model; eval latencies include waits for it; the Ollama run had one 35-minute case, undiagnosed; the refusal cut 0.72 comes from 32 golden questions; no real Groq-down drill yet (Phase 6).

**Next:** Phase 4, code quality (ts-check everywhere, file splits).

---

## 2026-12-19 · 97-98 plan, Phase 4: code quality

**Goal:** every backend file type-checked, no file over 300 lines, no lint suppressions in JS. Decision: [ADR 0034](adr/0034-every-source-file-is-type-checked-and-under-300-lines.md).

**Changed:** `// @ts-check` on all of `backend/src` (`CHECKED_FOLDERS` is `['src']`) with typed request helpers `actorOf`, `param`, `validatedQuery`; twelve services split by job with their exports kept (import, chat, webhook, auth, agent tools, org admin, rag index, deals, brief, job, lead score, agent); `npm run size:check` in the `repo` job; frontend `api`, `lib`, `context` and `hooks.js` checked (13 to 24 files); the three react-refresh disables removed by moving `useSession`, `useNotifications` and `inputClasses`.

**Verified:** backend 1607 passed (2 skipped), frontend 1019, e2e 52, pytest 319 (1 skipped); lint, typecheck, format and docs checks clean. Outputs: `docs/evidence/baseline/backend-after-phase4.txt`, `other-after-phase4.txt`.

**Honest limits:** frontend `components`, `layouts` and `features` are not type-checked yet (about 115 errors in components and layouts alone); the Python `type: ignore` and `noqa` comments in AI/app stay, each with a reason.

**Next:** Phase 5, mutation scores and test depth.

---

## 2026-12-20 · 97-98 plan, Phases 5 and 6: test depth and operational proof

**Goal:** mutation scores and coverage gates (Phase 5); guards, alerts and real failure drills (Phase 6).

**Changed:** Phase 5: module-load tables in `ssrf.js`, `ownership.js`, `outboxService.js` and `idempotency.js` became call-time functions so Stryker can mutate them; new tests and two property suites; mutation in the weekly workflow (break 90); coverage gates for middleware, routes and the frontend (90/85). Phase 6: an access token without `sub`, `orgId` or a known role is a 401; the notification list shows an error with Retry when mark-read fails; `static-rules.test.js` forbids `new: true`; the AI service counts provider fallbacks on its Prometheus listener; alerts `WebhookDeadDeliveries` and `AiProviderFallbacks`; four Docker drills (`scripts/chaos/docker-drill.mjs`), whose first finding was fixed: with MongoDB down the api now answers 503 `SERVICE_UNAVAILABLE` with `Retry-After` in 3 s (it hung or gave a 500 after 10 s).

**Verified:** mutation all-files 92.70 (`docs/evidence/mutation/phase5-scores.txt`); Docker-stack fuzz 5,556 cases, 0 failures (`docs/evidence/fuzz/`); drill timelines in `docs/evidence/drills/`, including the Mongo re-run after the fix.

**Honest limits:** the hung-AI chat takes more than twice `AI_TIMEOUT_MS` (18 s with 8 s) and has no single deadline: open. `/health` does not check the database. The Groq drill was not re-run after the metric fix (unit test only). The Mongo fix was written with its test in one step, not shown failing first.

**Next:** Phase 7, email and verification.

---

## 2026-12-20 · 97-98 plan, Phase 7: email

**Goal:** close the two email gaps in CLAUDE.md section 9 (no verification, no sending). Decision: [ADR 0035](adr/0035-email-through-a-port-with-verification-reset-and-invite-links.md).

**Changed:** `emailService.js` (one `sendEmail`, console or SMTP through nodemailer), `config/email.js` (checked at boot; production with email on needs SMTP), `authEmailService.js` (verification token, resend with a one-a-minute cooldown, reset and invite mails). With `EMAIL_ENABLED=true`: register answers 202 with no session, sign-in is 403 `EMAIL_NOT_VERIFIED` until the link is used, reset and invite go by mail (an invite whose mail fails falls back to the link in the admin's response). Frontend: `/verify-email`, the check-your-email notice with resend. `docker-compose.mail.yml` (Mailpit), `scripts/smoke-mail.mjs`, a CI step in the `docker` job. Dependencies: nodemailer; dev: smtp-server, mailparser.

**Verified:** `tests/email-verification.test.js` (19 tests through a real SMTP sink), frontend `EmailVerification.test.jsx`; the smoke against real Mailpit in the compose stack passed all 11 steps (`docs/evidence/mail/smoke-mail-mailpit.txt`); the api log held no token.

**Honest limits:** only Mailpit was used, no real provider (owner task 11). Verify and resend have no limit beyond the cooldown and the general limiter. Registration still reveals a known email (`EMAIL_TAKEN`).

**Next:** Phase 8, the audit prompt and `after.md` stubs, then stop for the owner's fresh audit.

---

## 2026-12-20 · Audit round 1: the follow-ups from my own report

**Goal:** the owner ran audit round 1 and asked for every S0 to S2 to be fixed test-first, plus six items from my report. **The round-1 report file (`docs/evidence/final/audit/round-1.md`) is not in this repository** (the folder holds only `.gitkeep`, and no copy exists on disk or on any branch), so the S0 to S2 findings could not be read and are **not fixed yet**; only the six items were done.

**Changed (each with a test that failed first):** one deadline for a whole chat turn (`backend/src/services/chatService.js::startChat`; a frozen AI service now ends the turn in 9.0 s with an 8 s timeout, was 18 s); `GET /ready` pings MongoDB and the compose api healthcheck uses it (`readinessService.js`; `/health` stays the liveness check); verify and resend limits (`mailThrottleService.js`: 5 resends a window per address, 20 per IP, 30 token tries per IP, 429 for everyone alike); registration answers a known address exactly as a new one while verification is on (the address's owner is mailed; with email off it is still `EMAIL_TAKEN`); regression tests through a real route and `connectDB` for the Mongo 503 fix, run against the code before the fix to show they fail there. A bug found by re-running the Groq drill: `AI/app/main.py` built a second app on a second read of `app`, so the metrics listener (bound once) served a registry nobody counted into and every AI metric on :9466 stayed at zero; fixed with a test that failed first.

**Verified:** drill re-runs saved in `docs/evidence/drills/` (`2026-12-20-mongo-down-ready.txt`, `2026-12-20-ai-hung-after-deadline.txt`, `2026-12-20-groq-down-rerun.txt`, which shows `provider_fallback_total` from the live listener).

**Next:** the owner supplies round 1's report; fix its S0 to S2; then ask for round 2.

---

## 2026-12-20 · Audit round 1: R1-01 to R1-21

**Goal:** fix every finding of `docs/evidence/final/audit/round-1.md`, test first.

**Changed:** one row per finding in `docs/evidence/final/audit/round-1-fixes.md`. S1/S2: agent proposal details, loopback-only compose ports and no published JWT secret (`jwtSecret.js`), converted-lead status guard, 415/400 for bad charset/encoding/gzip, README and coverage badges from a saved CI run, security.md and known-issues.md brought current. S3/S4: atomic reset-token use, telemetry org label, `ChatAnswersFailing` alert, invite list and revoke, IPv6 /64 login throttle, digest-pinned images, CSP, least-privilege CI and deploy trigger, `any` ratchet, free-text length caps on both sides, demo profile guard, reset message for unconfirmed accounts.

**Verified:** red-then-green runs per fix (saved in the scratchpad batch and cited in the fixes table); backend 1739 passed 2 skipped; frontend full suite passed after fixing two parity test rows; e2e 52 passed; pytest 321 passed, 1 skipped; lint, typecheck, format, docs, size and CI script tests pass. 200-run telemetry evidence in `docs/evidence/final/audit/telemetry-process-200-runs.txt`.

**Honest limits:** R1-16 is not fixed: the three files scored 58 to 61 under Stryker and I did not lower the threshold (`docs/evidence/mutation/round1-scores.txt`). promtool, the Docker, CSP and AI-image checks are proven by CI only (no local Docker). 32 `any` remain, as a ratchet.

**Next:** audit round 2.

---

## 2026-12-20 · Before round 2: groq-evals and R1-16

**Goal:** the owner asked for the weekly `groq-evals` job to skip cleanly without a key, and for the three R1-16 services to reach a 90 mutation score with real tests.

**Changed:** `weekly.yml`: the skip step runs from the repo root (`AI/` does not exist before the checkout) and prints a notice; a test in `scripts/ci/supply-chain.test.mjs` failed first. New tests `auth-recovery-details`, `leads-service-details` (including rollback tests that make the audit write fail), `agent-proposal-view`. Per-file floors (`scripts/ci/mutation-floors.json`, `npm run mutation:floors`, run by the weekly job after Stryker).

**Verified:** manual `workflow_dispatch` run 50628307133: the skip step succeeded and every later step was skipped (the key-present path was not run: the repo has no key). Stryker (`docs/evidence/mutation/round1-r16-scores.txt`): `agentProposalView.js` 100, `authRecoveryService.js` 89.53, `leadsService.js` 84.91; total over all targets 92.00.

**Honest limits:** two files stay under 90 (floors at their measured scores; reasons in `docs/testing.md`); the key-present Groq path is untested.

---

## 2026-12-21 · Audit round 2: R2-01 to R2-09 and the suspected items

**Goal:** fix every finding of `docs/evidence/final/audit/round-2.md`, test first, then stop (round 3 is run by the owner).

**Changed:** one row per finding in `docs/evidence/final/audit/round-2-fixes.md`. S2: a delete removes notes and linked activities (backfill script), a removed member is refused at once ([ADR 0036](adr/0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md)), every admin action is audited in its transaction, stale known-issues entries and a `docs:check` rule against open-and-resolved items. S3/S4: closes-change refused on a stage with deals, the `/api` and mail limiters count IPv6 by /64, mutation floors and the weekly job as a gate, workflow images pinned by digest and the tools archive checksummed, a clean api image, CLAUDE.md rule 5. Suspected: SSRF local-use NAT64 and SIIT prefixes, the import worker refuses a job whose user is gone or cannot write, the email pre-registration case documented in known-issues.

**Verified:** backend 109 files, 1833 passed 2 skipped (1835 in CI); frontend 1091; e2e 52; pytest 321 passed 1 skipped; lint, typecheck, format, docs, size, any (32), and the node CI scripts green. CI, Security and Pages green on the last commit; weekly run 50781389075 green (mutation 92.02, floors pass).

**Honest limits:** the first push turned CI red (leads floor test) and the first weekly run failed on its floors step: leads scored 83.18 in CI against 84.1 locally; fixed forward, then the next weekly run passed. The `src/services` line coverage is 98.65, exactly at its gate. The email pre-registration case is documented, not fixed. No local Docker: the api-image check ran only in CI.

**Next:** the owner runs audit round 3 (`docs/quality/audit-prompt.md`, N = 3).

---

## 2026-12-21 · Audit rounds 3 and 4: every open finding fixed

**Goal:** fix every finding open at `30b3a06` (round 3, not fresh-context; round 4, independent): three S2, five S3, the S4s.
Record: [round-3-4-fixes.md](evidence/final/audit/round-3-4-fixes.md); one new decision,
[ADR 0037](adr/0037-removing-or-demoting-a-member-takes-back-what-they-planted.md).

**Changed**
- A removed or demoted member's power goes at once and so does what they planted: `invitedBy` on invites, `createdBy` on
  webhooks, `takeBackPower` in the removal's or role change's transaction (invites pulled, webhooks disabled, queued imports
  failed, pending proposals rejected, counts in the audit entry), a revocation row that carries the new role so the old token is
  refused, and `acceptInvite` re-checks the issuer (R3-01, N4-01).
- A note or activity create writes to its parent in its own transaction, so a delete conflicts with it; a convert that lost to a
  delete is a 404 (R3-02, N4-04). The import worker re-reads the user in every batch (R3-03).
- The revocation reload keeps a noted revocation and times out (R3-04, R3-05); the Mongo client has `socketTimeoutMS`,
  `connectTimeoutMS` and `maxTimeMS`, and a hung read now fails in 11.3 s instead of 45.7 s (N4-02).
- Admin audit entries need `members:manage` to read (R3-06); joining is audited (R3-10); `throttleIpKey` hex-mapped and `::`
  (R3-11); SSRF `100::/64`, `2001:2::/48`, `2001:10::/28` (R3-14); an oversized request line or headers get the envelope in the
  api and nginx (N4-05). `ssrf.js` was over the size rule and its host checks moved to `ssrfHost.js`.
- Containers drop capabilities and run read-only (N4-03); the api and AI images lose dev files (R3-12); the MongoDB tools use the
  vendor feed's version and hash (R3-08); docs say the weekly mutation job is a gate (R3-09); `after.md` numbers refreshed and the
  weekly all-target score saved (R3-13).

**Verified (local, saved under [docs/evidence/final/fixes/](evidence/final/fixes/))**
- Each fix has a red run (the new test failing on the old code) and a green run, listed in the record.
- Backend `npm run test:coverage`: 1889 passed, 2 skipped; `src/services` 99.56% lines (gate 98.65, margin 0.91), branches 89.43%.
- Frontend 1091 passed; `pytest` in `AI/` 321 passed, 1 skipped; `npm run e2e` 52 passed.
- `npm run lint`, `typecheck`, `format:check`, `docs:check`, `size:check` pass.
- Not run locally (no Docker by rule): the hardened stack, the image check and the nginx change; the CI `docker` job proves them.

**Next:** CI, Security and Pages green on the final commit; then an owner-run audit round 5. Phase 9 (final `after.md`, final docs) waits for it.

**CI for the fixes:** CI run 50820929780 (all jobs green, including `docker` with the hardened stack and `prod-overlay`), Security run 50820929854 and Pages run 50820929810 on commit fa8d1f5; `src/services` 99.56% lines, 89.37% branches in CI (margin 0.91 over the 98.65 gate). The first push (b3df7ca) failed `prod-overlay` because base and overlay both listed `security_opt`; the hardening now lives in the base file only and the overlay proof checks the merge.

---

## 2026-12-21 · Phase 9: after.md complete and the final docs pass

**Goal:** fill the before-and-after table from saved runs, bring CLAUDE.md, known-issues, the readme and security.md up to date,
and get CI, Security and Pages green on the final commit. Audit round 5 (fresh) is still pending.

**Changed**
- The weekly mutation run on f1d23fe (50832281777) **failed its floors step**: `leadsService.js` 84.40 (floor 85), `authRecoveryService.js` 89.01 (89.5) and
  `ssrf.js` 89.56 (90.9), all touched by the round 3 and 4 fixes. No floor was lowered. Added tests: byte-by-byte rows for the
  `2001:2::/48`, `2001:10::/28`, NAT64 and mapped-IPv4 rules in `ssrf.test.js`, a new `ssrf-host.test.js`, a convert-versus-delete test
  and an accept-one-of-two-invites test; `ssrf-host.test.js` and `dependents-race.test.js` joined the Stryker test list; `ssrfHost.js` got a floor
  (88). Next weekly run (50846932965) passed: 92.82 overall, leads 85.32, authRecovery 90.11, ssrf 93.42, ssrfHost 90.77.
- `docs/quality/after.md` is complete (headline table, mutation, evals, audit history, what is still not proven).
- readme: features, honest status (not deployed, no real users), quality pointer, architecture table with qdrant; known-issues: header,
  stale lint-disable item resolved, rows for audit rounds 1 to 4, mutation items; security.md: the SSRF ranges and the mutation score; testing.md: the mutation table.

**Verified**
- Local runs on f1d23fe, saved in [docs/evidence/final/phase9/](evidence/final/phase9/metrics.txt): frontend 80 files 1091 passed; pytest 321 passed, 1 skipped; e2e 52 passed;
  backend after the new tests 117 files, 1928 passed, 2 skipped.
- `npm run lint`, `typecheck`, `format:check`, `docs:check`, `size:check`, `any:check` and `mutation:floors:test` pass.
- CI, Security and Pages on 2d151d5: CI run 50853211237, Security run 50853211134, Pages run 50853211204, all success.

**Honest limits:** `leadsService.js` has 0.32 of margin over its floor in CI, and was 88.07 locally (unexplained gap); `rateLimit.js` and
`references.js` fell since Phase 5 and have no floor; the Schemathesis fuzz was not re-run after the round 1 to 4 fixes (no local Docker).

**Next:** the owner runs audit round 5 in a fresh session; then the deploy ([OWNER-TASKS](OWNER-TASKS.md)).
