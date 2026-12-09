# ADR 0009: Money is grouped by currency and never converted

**Status:** Accepted · **Date:** 2026-12-10

## Context

A deal carries its own currency. A dashboard that adds 10,000 USD to 10,000 EUR shows a number that is true in no
currency, and a pipeline total that moves with an exchange rate is not a record of what was sold.

## Decision

- Anything that adds deals up groups by `currency` and returns one total per currency (`[{ currency, value }]`); nothing
  converts and there are no exchange rates. `backend/src/services/insightsService.js::dashboardOverview` and
  `backend/src/services/insightsService.js::dashboardReports` do it, and the per-stage counters are keyed by currency too
  ([ADR 0013](0013-per-stage-counters-with-stagetotalsready.md)).
- The deal's currency is required; a new deal defaults to the org's currency
  (`backend/src/services/dealsService.js::create`). `backend/scripts/backfill-deal-currency.js` fixes old data.
- The clients show one line per currency, the org's currency first ([conventions](../conventions.md#money-is-never-summed-across-currencies)).

## Alternatives rejected

- **Convert with a rate API.** Needs a rate source (an account or a paid tier), and historical rates for closed deals;
  a free feed would be a runtime dependency of the dashboard.
- **One currency per org, enforced.** Loses real mixed-currency pipelines.
- **Store a converted value at write time.** Freezes an arbitrary rate into the data and can be wrong the next day.

## Consequences

- No single "pipeline value" number exists; a user with three currencies sees three lines.
- Counters are floats, and per-currency sums of decimals can differ in the last digit from a fresh grouping; reconcile
  compares to a 1e-6 relative tolerance.

## Proof

- `backend/tests/insights-currency.test.js::"sums each currency on its own, never together"`
- `backend/tests/insights-currency.test.js::"has no flat value left to misread"`
- `backend/tests/insights-currency.test.js::"splits each month and status by currency"`
