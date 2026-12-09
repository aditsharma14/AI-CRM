# ADR 0004: `Idempotency-Key` on the writes whose repeat does harm

**Status:** Accepted · **Date:** 2026-12-10

## Context

A client that loses the answer to a write (dropped connection, timeout, double click) cannot tell whether the server
committed it. Retrying a create makes a second record; retrying a convert answers `ALREADY_CONVERTED` instead of the deal.

## Decision

- Five endpoints take an optional `Idempotency-Key`: create lead, create deal, convert lead, move stage, request an AI
  brief ([conventions](../conventions.md#idempotency)). `backend/src/middleware/idempotency.js::idempotent` runs after
  auth, permission and validation, so a refused request does not use up its key.
- `backend/src/services/idempotencyService.js::claim` inserts a record `in_progress` under a unique
  `(orgId, userId, key)` index, so exactly one of any number of parallel requests runs. A repeat gets the stored status
  and body byte for byte with `Idempotent-Replayed: true`, never `Set-Cookie`.
- The body is compared by `backend/src/services/idempotencyService.js::hashBody` over
  `backend/src/services/idempotencyService.js::canonicalJson`, so field order does not matter. Another body or path is 422
  `IDEMPOTENCY_KEY_REUSED`.
- 4xx answers are stored and replayed; 5xx and 429 delete the record so a retry runs again; answers over
  `backend/src/services/idempotencyService.js::MAX_RESPONSE_BYTES` are not stored. Records live 24 hours (TTL index).
- Lead convert saves the answer inside its own transaction, so the deal and the record commit together.

## Alternatives rejected

- **Make every write naturally idempotent (PUT-style).** `PATCH` already is, but creates and the stage move write audit
  entries and notifications that a repeat would duplicate.
- **Deduplicate by content (same name within N seconds).** Wrongly merges two real records.
- **A client-side lock only.** Does not survive a retry after a lost response or two tabs.
- **Keys on every endpoint.** Cost and complexity for writes where a repeat is harmless.

## Consequences

- The client sends one `crypto.randomUUID()` per mutation and retries with the same key.
- Of the other creates, none has a key yet, and the activity toggle flips on a repeat ([known-issues](../known-issues.md)).
- A save failure on the four non-transactional endpoints leaves the key in progress until its 60 s lease ends.

## Proof

- `backend/tests/idempotency.test.js::"double-click convert: one deal, and every 201 carries it"`
- `backend/tests/idempotency.test.js::"a network retry after the server committed replays the same deal id"`
- `backend/tests/idempotency.test.js::"absent: nothing changes, two creates make two leads"`
