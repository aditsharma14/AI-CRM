# ADR 0039: Deal amounts are stored and summed as whole minor units

**Status:** Accepted · **Date:** 2026-12-25

## Context

The stage counters and every dashboard total added `value` as a double. Adding 0.1 and 0.2 gives 0.30000000000000004, so a counter
and a regrouping of the same deals could differ in the last digits. `scripts/reconcile-stage-totals.js` hid that with a tolerance of
1e-6, and a counter kept by `$inc` could drift away from the deals by that much for ever.

## Decision

- **Every deal stores `valueMinor`, a whole number of minor units** (12.34 is 1234), next to the decimal `value`. `value` stays what the
  API shows and sorts by; `valueMinor` is storage (`select: false`, removed from JSON by the model's `toJSON`) and the only thing summed
  (`backend/src/models/Deal.js`, `backend/src/utils/money.js::toMinor`).
- **The two stay in step on every write path** by model hooks: `validate` for create, insertMany and save, and the update hooks for the
  CRUD factory's `findOneAndUpdate`.
- **`DealStageTotal.valueMinor` is an integer sum.** `$inc` of integers is exact, so reconcile compares with `===`; the tolerance is gone
  (`backend/src/services/stageTotalsService.js`, `backend/scripts/reconcile-stage-totals.js`). The board, the dashboard and the counters
  divide by 100 once, at the end (`backend/src/utils/money.js::fromMinor`).
- **The rule is the one from D1:** 0 to 10 billion, at most 2 decimals. The largest allowed deal is 1e12 minor units, and integers are exact in a double up to about 9e15,
  so a stage can hold thousands of the largest deals before a sum stops being exact.
- **A deal that cannot be stored counts as 0.** A decimal beyond 2^53 minor units (a `1e300` from before the rule) gets no
  `valueMinor`, and `minorOrZero` / `MINOR_OF_DEAL` give it 0 in every counter delta and every grouping, so editing, moving,
  deleting or changing the currency of it never takes back what was never added (`backend/src/utils/money.js::storableMinor`).
- **An org is read in minor units only once it is migrated.** `Organization.dealMoneyReady` (select: false) is set at
  registration, by the demo seed and by `migrate-deal-money.js --apply`, and cleared by `--rollback`. Until it is set the board,
  the dashboard and the won/lost report add the deals' decimals themselves (`MINOR_OF_DEAL`) and ignore the counters, so new code
  on a database not migrated yet shows the right totals, only without the covered indexes
  (`backend/src/services/stageTotalsService.js::dealMoneyReady`, `::stageGroups`).
- **Migration** is `backend/scripts/migrate-deal-money.js`: a dry run (default) that lists every deal outside the rule and every deal
  whose `valueMinor` is not the one its `value` gives, and writes nothing; `--apply` (idempotent; sets `valueMinor` where missing,
  repairs a wrong one and lists each repair, never changes `value`, rebuilds the counters, then sets the flag); `--check` (exit 1
  on a missing or wrong amount, a counter that differs or an org not ready); and `--rollback`. The rollback touches only an org
  that holds something new (a counter with `valueMinor`, a deal with it, or the flag): in one transaction it rebuilds the
  counters as decimal sums of the deals (what the previous code keeps with `$inc`), unsets `valueMinor` on the deals and clears
  the flag, so running it 0, 1 or 2 times is safe and an old integer never overwrites a later change.
  Order: migrate `--apply`, `sync-indexes.js --apply` (the two dashboard indexes now end in `valueMinor`).

## Alternatives rejected

- **Decimal128.** Exact, but every service, the OpenAPI shapes and the browser would handle a new type for the sake of two decimals.
- **Rounding at the end only.** It hides the drift in the display and leaves the counters wrong.
- **Rejecting or repairing out-of-rule deals in the migration.** A deal above the limit or with more than 2 decimals is a business fact
  somebody must decide on; the dry run lists them and apply rounds a 3-decimal amount to the nearest unit and stores a large one as is.
  A value too large to store exactly is skipped and the check fails until it is dealt with.

## Consequences

- Until an org is migrated its totals come from grouping its deals, as they do before the counters are reconciled.
- 3-decimal amounts that are not exact in binary round by the stored double (1.005 is 100, not 101). Such deals are listed by the dry run.
- `value` and `valueMinor` can only disagree through a write that skips the model, such as the previous code running after the
  migration; `--check` finds it and `--apply` repairs it. `--check` fails for ever while a deal cannot be stored, until someone decides about it.

## Proof

- `backend/tests/deal-money-minor.test.js::"0.1 and 0.2 in one stage total 0.3 on the board and in the counter, as an integer"`
- `backend/tests/migrate-deal-money.test.js::"a dry run lists every deal outside the rule and writes nothing"`
- `backend/tests/deal-money-legacy.test.js::"an edit to 500 adds 50000 and takes back nothing"`
- `backend/tests/deal-money-legacy.test.js::"the board and the dashboard read 350.50, then still do after the migration"`
- `backend/tests/deal-money-legacy.test.js::"on a database never migrated changes nothing, however often it runs"`
- `backend/tests/deal-money-legacy.test.js::"is listed by the dry run, repaired by apply, and then --check passes"`
- `backend/tests/migrate-deal-money.test.js::"rollback gives the counters their decimal value back and removes valueMinor from the deals"`
