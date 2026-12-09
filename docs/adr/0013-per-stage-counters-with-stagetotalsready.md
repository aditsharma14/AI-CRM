# ADR 0013: Per-stage deal counters kept in each write's transaction, read once `stageTotalsReady`

**Status:** Accepted · **Date:** 2026-12-10 · Phase 2

## Context

The board and the Dashboard need, per stage and currency, a count and a value. Grouping 100,000 deals on every read took
458 ms (board) and 214 ms (dashboard), over the 200 ms budget.

## Decision

- **A row per (org, stage, currency)** in `DealStageTotal` ([model](../../backend/src/models/DealStageTotal.js)), with a
  count and a value. `backend/src/services/stageTotalsService.js::trackDeal` turns a deal's before and after into `$inc`
  deltas and `backend/src/services/stageTotalsService.js::applyDeltas` applies them **in the transaction of the deal write**,
  so a rolled-back write leaves them alone and a rerun re-applies only its own. Create, update and delete (through the crud
  `onChange` hook), move-stage, lead convert and both backfills all call it.
- **Reads** use `backend/src/services/stageTotalsService.js::stageGroups`: the counters if the org is marked
  `Organization.stageTotalsReady`, else the grouping of its deals (`backend/src/services/stageTotalsService.js::groupDeals`).
  Registering an org sets the flag (`backend/src/services/authService.js::registerOrg`); an existing org gets it from
  `backend/scripts/reconcile-stage-totals.js --apply`, which rebuilds the rows from the deals in one transaction. Until then
  an old database reads right, just slower.
- **Drift guard.** Reconcile runs as a dry run any time and compares to a 1e-6 relative tolerance; a negative counter is
  logged with its org, stage and currency.
- Stage removal deletes the empty stage's rows. A one-owner board still groups that owner's deals.

## Alternatives rejected

- **A cache with single-flight (TTL).** Shows stale numbers after a move, the thing the board exists to show.
- **Faster aggregation only.** The grouping already ran on covered indexes (board 106 ms at 10,000 deals, 458 ms at 100,000); its cost still grows with the number of deals.
- **Change streams or a nightly rollup.** Eventually consistent; the board would disagree with the card just moved.
- **Flip the counters on for every org at deploy.** An org whose rows do not exist yet would read zero totals, which is
  worse than slow; the flag makes the switch per org and safe.

## Consequences

- Every deal write path must call `trackDeal` in its transaction ([conventions](../conventions.md#derived-counters-dealstagetotal)).
- Counters are floats summed in another order than the grouping, so decimals can differ in the last digit.
- Hot rows: many writes to one (org, stage, currency) row contend on one document. Not measured yet.
- Whole-org board p95 118 ms and dashboard 93 ms at 100,000 deals ([bench/results/counters100k.json](../../bench/results/counters100k.json)).

## Proof

- `backend/tests/stage-totals.test.js::"equal the grouped deals after a random run of writes (seed %i)"`
- `backend/tests/stage-totals.test.js::"stay put when a write is refused"`
- `backend/tests/stage-totals.test.js::"a write before reconcile does not make the board show the few rows it made"`
- `backend/tests/stage-totals.test.js::"a negative counter is drift: it is logged with its org, stage and currency"`
- `backend/tests/reconcile-stage-totals.test.js::"--apply builds missing rows, fixes wrong ones and deletes rows no deal backs; a second run changes nothing"`
