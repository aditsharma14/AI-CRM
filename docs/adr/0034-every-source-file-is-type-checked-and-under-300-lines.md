# ADR 0034: Every backend source file is type-checked and every source file is under 300 lines

**Status:** Accepted · **Date:** 2026-12-19

## Context

The type-checking migration (conventions: JSDoc under `tsc --strict`) had stopped at `services`, `utils`, `policies`,
`schemas` and `models`. Routes, middleware, config and telemetry were plain JavaScript, so the code that reads
`req.user`, `req.params` and `req.query` (where a wrong type becomes a tenancy or validation bug) was the part `tsc`
did not see. Separately, a few services had grown to 350 to 630 lines holding three or four jobs each (an import's
parsing, its worker and its export; a chat's turn, its limits and its thread list), which made them hard to review.

## Decision

- **Every file in `backend/src` starts with `// @ts-check`.** `CHECKED_FOLDERS` is `['src']`, so
  `backend/scripts/check-ts-optin.js` and the JSDoc lint rules cover all of it. The request is read through three typed
  helpers instead of casts at each use: `actorOf(req)` (the verified user, or a 401), `param(req, name)` (a route
  parameter, or a 400) and `validatedQuery(req)` (the query `validate()` already parsed).
- **No source file in `backend/src` or `AI/app` is over 300 lines.** `scripts/ci/check-file-size.mjs` fails the `repo` CI job
  above that. The frontend's `src/demo` and test files are not counted (they are data and fixtures).
- **A split keeps the public surface.** The service that was split re-exports what callers used, so no route, worker
  or test changed its import; the new module holds one job (`importRows`, `importWorkerService`, `importExportService`;
  `chatSupport`, `chatThreadService`; `authSession`, `authRecoveryService`; and so on).

## Alternatives rejected

- **Migrating one folder per commit as the conventions said.** Fine while folders were independent; the last three
  (routes, middleware, config) share the request helpers, so they move together.
- **A higher limit, or a warning only.** A limit that is crossed once without failing is crossed again; 300 lines is
  roughly what one screen-and-a-half review can hold.
- **Splitting by layer (a `queries/` folder).** It would scatter one feature across folders; a service stays together
  with its helpers.

## Consequences

- A new file over 300 lines fails CI; the fix is to split it by job, not to trim comments.
- Some modules import each other in a cycle (a worker loop calls the claim functions of the service that re-exports it).
  Only functions are used, at call time, so the cycle is safe, but a new top-level use of an import across such a pair is not.
- `tests/` helpers are still checked only where they opt in.

## Proof

- Every file is checked: `backend/scripts/checked-folders.js::CHECKED_FOLDERS`, enforced by `npm run typecheck`.
- The limit: `scripts/ci/check-file-size.test.mjs::"tooLong reports a file over the limit in either tree and none at the limit"`;
  `scripts/ci/check-file-size.mjs::tooLong`, run by the `repo` job.
- Behaviour did not change: the whole backend suite passes before and after the split
  (`docs/evidence/baseline/backend-after-phase4.txt`).
