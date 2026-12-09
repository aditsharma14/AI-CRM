# ADR 0012: A stage that still has deals cannot be removed, enforced with `pipelineRev`

**Status:** Accepted · **Date:** 2026-12-10 · Phase 2

## Context

An org's pipeline stages are a list on its `Organization` document. Removing a stage while deals sit in it orphans them:
the board shows only configured stages, so those deals vanish from it. Checking "no deals in this stage" and then removing
it is a check-then-act race: a deal can move into the stage between the two.

## Decision

- `backend/src/services/orgAdminService.js::updatePipelineStages` refuses to remove a stage that still has deals: 409
  `STAGE_IN_USE`, naming each stage and its count, the pipeline unchanged. Relabelling or reordering a stage that has deals is
  always allowed, and only this org's deals count.
- **The race is closed by a revision counter.** Every deal create and move bumps `Organization.pipelineRev` in its own
  transaction (`backend/src/services/dealsService.js::claimStage`), and the stage update bumps it too. All of them write
  the same document, so whichever commits second hits a write conflict and answers 409: the removal loses to a move that
  committed in the window, and a deal created into a vanishing stage never lands in a stage that is gone.
- **Old data** with deals already in a missing stage is repaired by `backend/scripts/backfill-orphan-deals.js` (a dry run,
  then `--apply`).

## Alternatives rejected

- **Move the deals to the first stage automatically.** Silently rewrites history and the audit trail.
- **Allow removal and hide orphans.** The data is still there and the totals disagree with the board.
- **Check only in the UI.** Another client or tab can still orphan deals.
- **A lock or range-guard on deals.** MongoDB has no range lock; a write on one shared document gives the same guarantee.

## Consequences

- Every deal create or move writes the org document, so moves within one org serialise on it. At CRM volumes that is an
  occasional retry, not a queue; it is the first thing to measure for hot-row contention ([DESIGN.md](../DESIGN.md#what-breaks-at-10)).
- A new write that places a deal in a stage must call `claimStage`.

## Proof

- `backend/tests/stage-removal.test.js::"is refused with 409 STAGE_IN_USE naming the stage and the count; the pipeline is unchanged"`
- `backend/tests/stage-removal.test.js::"a move that commits while the removal is between its check and its write: the removal loses (409), nothing is orphaned"`
- `backend/tests/stage-removal.test.js::"a deal created into the stage in that window loses or wins the same way: never in a stage that is gone"`
- `backend/tests/backfill-orphan-deals.test.js::"--apply moves each orphan to the first open stage by order (not array position), reopens it and logs it"`
