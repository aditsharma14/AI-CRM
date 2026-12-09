# ADR 0011: A dedicated board endpoint, and an optimistic board on the atomic move

**Status:** Accepted · **Date:** 2026-12-10 · Phase 2

## Context

The Kanban board shows every stage with its count, per-currency totals and a few cards, and lets a user drag a deal
between stages. Paging the deal list once per stage cannot give true totals, and downloading all deals does not scale
(100,000 deals in one org is the bench size).

## Decision

- **`GET /deals/board`** (`backend/src/services/dealsService.js::board`) returns the stages in pipeline order, each with its
  count, per-currency totals and the newest `backend/src/services/dealsService.js::BOARD_CARDS` (20) cards. `?ownerId=` narrows
  all three to one owner. Totals come from counters ([ADR 0013](0013-per-stage-counters-with-stagetotalsready.md)).
- **A move is the existing atomic endpoint.** `backend/src/services/dealsService.js::moveStage` does one conditional write
  with the audit entry in one transaction ([ADR 0005](0005-write-and-audit-in-one-transaction.md)); a lost race is 409
  `CONFLICT`, someone else's deal is 403 ([ADR 0002](0002-ownership-404-vs-403.md)).
- **The UI is optimistic with rollback.** The card moves at once; on 409 or 403 it goes back, a toast says why and the
  board refetches. Drag works by pointer and keyboard (space lifts, arrows choose the stage, space drops, escape cancels).
  dnd-kit sits in its own lazy chunk to keep the entry bundle within [bundle-budget.json](../../frontend/bundle-budget.json).
- Below the `md` breakpoint the list stays the small-screen view; there is no in-row stage select.

## Alternatives rejected

- **The list endpoint per stage.** N requests and no stage totals beyond the loaded page.
- **Group all deals in the browser.** Transfers the whole pipeline to draw 20 cards per column.
- **Pessimistic moves (wait for the server).** The card visibly lags the drop on a slow link.
- **Live updates by WebSocket.** More infrastructure; the 409 path already handles a stale board.

## Consequences

- Whole-org board p95 is 118 ms at 100,000 deals after the counters (458 ms before), within the 200 ms budget; one
  owner's board still groups and takes 154 ms ([bench/results/counters100k.json](../../bench/results/counters100k.json)).
- A new stage-changing write must keep the counters in its transaction.

## Proof

- `backend/tests/deals-board.test.js::"counts and totals cover every deal in the stage, per currency, while only the 20 newest are sent"`
- `backend/tests/deals-board.test.js::"?ownerId= narrows counts, totals and cards to that owner"`
- `backend/tests/deal-move-race.test.js::"is 409 CONFLICT in the envelope, and logs and notifies nothing"`
- `frontend/e2e/pipeline-board.spec.js::"409: the move is refused because someone else moved the deal first"`
- `frontend/e2e/pipeline-board.spec.js::"keyboard: space lifts, arrow keys choose the stage, space drops"`
- `frontend/e2e/pipeline-board.spec.js::"keyboard: escape cancels and the card stays"`
