# ADR 0022: A transactional outbox, and a relay that delivers it in order

**Status:** Accepted · **Date:** 2026-12-12

## Context

Customers want to hear about CRM changes (a lead created, a deal moved) in their own systems. A webhook sent from the
request would be lost when the process dies after the commit, and sent for a write that then rolls back. Receivers also
need an order per record (never version 2 of a deal before version 1), and a dead receiver must not be hammered, nor
hold up other records. The audit log already has the right shape: it commits with the write
([ADR 0005](0005-write-and-audit-in-one-transaction.md)).

## Decision

- **Every write that is audit-logged also writes an `OutboxEvent` in the same transaction.**
  `backend/src/services/activityLogService.js::logActivity` is the one funnel and calls
  `backend/src/services/outboxService.js::emitForWrite`, so "every CRM mutation is logged" and "every CRM mutation
  emits an event" are one rule. `logActivity` takes the record the write left (as it was, for a delete), so an event
  costs no extra read.
- **Versions come from the write itself.** Lead, contact, company, deal, activity and note have a `version` (1 for
  records that exist before this change: no backfill) that the write's own update `$inc`s; a delete uses the last
  version plus one; pipeline events use `pipelineRev`. A unique index `{ orgId, aggregateId, version }` makes a missed
  or repeated version a write error. A first design that read the version first cost about 40% of write throughput at 10
  connections; this one is within noise ([bench/outbox.md](../../bench/outbox.md)).
- **The relay is a worker loop, not the API.** `backend/src/services/webhookRelayService.js::fanOut` turns each unrelayed
  event into one `WebhookDelivery` per active, subscribed endpoint of the same org, idempotently (unique
  `(eventId, endpointId)`). `claimNext` leases a delivery and refuses one whose aggregate has an earlier version still
  queued or running for the same endpoint, which is the per-record order. `deliver` renews the lease while it works, and
  `backoffMs` spaces the retries (exponential, jitter between 50% and 100%, capped at 6 hours). After
  `WEBHOOK_MAX_ATTEMPTS` the delivery is dead: it is kept, with no expiry, until redelivered or purged, and the record's
  later versions go on. After `WEBHOOK_DISABLE_AFTER` failures in a row the endpoint is switched off and the owner and
  admins are notified. `reapExpired` kills a delivery whose workers keep dying.
- **Retention:** relayed events and done deliveries expire after 30 days (TTL index); dead letters do not.
- **Observable:** the metrics and the `outbox.relay` / `webhook.deliver` spans (the span resumes the event's stored
  `traceparent`) are in [ADR 0021](0021-telemetry-is-opt-in-allowlisted-and-internal.md)'s allowlisted pipeline.
  `backend/src/worker.js` runs the relay next to the AI job loop.

## Alternatives rejected

- **Send from the request, after the commit.** Loses events on a crash, and a retry has no order.
- **Change streams on the collections.** Needs the replica set's oplog sizing to hold a week, gives no per-endpoint
  state, and ties the format to the storage.
- **A message broker.** A new stateful service for an event rate Mongo handles; the compose stack stays small.
- **Read the latest version before the write.** Measured: about 40% of the write throughput at 10 connections.

## Consequences

- **A new write path must emit an event** through `logActivity` and `$inc` the version in its own update
  ([conventions](../conventions.md#every-write-path-emits-an-outbox-event)).
- Delivery is at least once. Receivers de-duplicate on `X-Nimbus-Event-Id`; the version orders what they see.
- Order holds per record and per endpoint, not across records.
- Pre-existing records start at version 1; their first event after this change is version 2, which receivers read as
  "a change", not as a gap.

## Proof

- `backend/tests/outbox.test.js::"is written in the transaction of the write: a failing event write rolls the lead back"`
- `backend/tests/outbox.test.js::"every write route in the CRM route files has a case above"`
- `backend/tests/outbox.test.js::"has an id, org, type, aggregate, a version that grows per aggregate, a payload and no __v or secrets"`
- `backend/tests/webhook-relay.test.js::"is idempotent: relaying the same event again makes no second delivery"`
- `backend/tests/webhook-relay.test.js::"never sends version 2 of a record before version 1 has been delivered"`
- `backend/tests/webhook-relay.test.js::"a failing receiver is retried later with exponential backoff and jitter, then succeeds"`
- `backend/tests/webhook-relay.test.js::"after the maximum attempts the delivery is dead: no expiry, and its aggregate is unblocked"`
- `backend/tests/webhook-relay.test.js::"the first worker, having lost its lease, writes nothing"`
- `backend/tests/webhook-relay.test.js::"after N failures in a row the endpoint is switched off, owner and admins are notified, and nothing more is queued for it"`
