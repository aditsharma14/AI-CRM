# ADR 0015: A public demo that answers the API in the browser, pinned by contracts

**Status:** Accepted · **Date:** 2026-12-10

## Context

There is no hosted backend and no budget for one, but a reader should be able to try the product. A mock that drifts from
the real API shows screens that cannot happen.

## Decision

- **The demo is a `VITE_DEMO=true` build on GitHub Pages** ([pages.yml](../../.github/workflows/pages.yml)). The client still
  calls same-origin `/api/v1`; in the demo build, Mock Service Worker answers in the browser from
  `frontend/src/demo/handlers.js::createDemoApi` with seed data. [demo/start.js](../../frontend/src/demo/start.js) boots it.
- **Shapes are pinned by [contracts/](../../contracts/).** `contracts/api-shapes.json` is recorded from real responses and
  checked with `contracts/shape.js::checkShape` by both suites: the backend against real responses, the demo through the
  app's own client. Neither side can change a shape alone. `contracts/idempotency.json` does the same for the key.
- **The demo never ships in a normal build:** `frontend/scripts/check-no-demo.mjs` fails CI if a normal bundle holds MSW,
  the worker, `404.html` or demo data. The Pages deploy runs a smoke spec against the exact artifact first and only from `main`.
- Features that need the real stack (the AI service) answer with a clear "not available in the demo".

## Alternatives rejected

- **A hosted backend.** Costs money and needs an account to keep running; one more thing to secure ([CLAUDE.md §1](../../CLAUDE.md#1-architecture)).
- **Screenshots or a video.** Cannot be tried and go stale silently.
- **A separate mock server with hand-written JSON.** Drifts; nothing ties it to the real shapes.

## Consequences

- The demo is single-user state in the browser tab; rules that need concurrency (the 409 on a lost race) are not reproduced
  (it honours the Idempotency-Key but never answers 409).
- A changed API shape fails a test on one side until `UPDATE_CONTRACT=1` regenerates the contract and the demo is fixed.
- A live deploy of the real stack is a separate phase.

## Proof

- `backend/tests/api-contract.test.js::"covers exactly the endpoints the contract lists"`
- `frontend/src/demo/contract.test.js::"answers every endpoint in the contract, and only those"`
- `frontend/scripts/check-no-demo.mjs::"the demo leaked into"` (the CI `frontend` job runs it against a normal build)
