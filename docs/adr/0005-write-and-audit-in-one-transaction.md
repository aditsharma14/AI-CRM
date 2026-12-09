# ADR 0005: A CRM write and its audit entry commit in one transaction

**Status:** Accepted · **Date:** 2026-12-10

## Context

The audit log and notifications answer "who did this" and feed the UI. A write that succeeded without its log entry
(or the reverse) is a silent gap or a false record.

## Decision

- `backend/src/services/activityLogService.js::logActivity` is the sole writer of the audit log, and `notify` of
  notifications. Both take the caller's `session`.
- `backend/src/services/crudService.js::createCrudService` wraps the write and the log in `Model.db.transaction`; a custom
  write wraps itself the same way. A failed log write rolls the record back ([conventions](../conventions.md#write-and-audit-entry-in-one-transaction)).
- Reads and reference checks join the session. Transaction callbacks must be safe to rerun: no logging with `req.log`
  inside them.
- The same transaction carries the derived counters ([ADR 0013](0013-per-stage-counters-with-stagetotalsready.md)).

## Alternatives rejected

- **Log after the write, best effort.** A crash between the two loses the entry; the failure is invisible.
- **Change streams or an outbox.** More moving parts for the same guarantee at this scale; an outbox is planned for
  integrations, where the consumer is external.
- **Log first, then write.** Records a change that never happened if the write fails.

## Consequences

- MongoDB must be a replica set (the compose file, CI and tests all start one); a standalone `mongod` fails on convert.
- A write-conflict retry reruns the callback, so side effects belong after the commit.
- No measurable cost on the bench ([bench/sde1-baseline.md](../../bench/sde1-baseline.md)).

## Proof

- `backend/tests/audit-atomic.test.js::"when the audit write fails, the write rolls back"`
- `backend/tests/audit-atomic.test.js::"otherwise it leaves exactly one audit entry, with a clear message"`
- `backend/tests/audit-atomic.test.js::"rolls back when its close entry fails"`
