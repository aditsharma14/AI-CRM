# ADR 0003: One response envelope and typed error codes

**Status:** Accepted · **Date:** 2026-12-10

## Context

A browser client, the Pages demo and tests all read the same API. If success and error bodies differ by route, each
caller needs its own parsing and error messages drift.

## Decision

- Every response is `{ success, data, error, meta }`. Success is built only by `backend/src/utils/http.js::apiResponse`;
  errors are thrown as `backend/src/utils/http.js::AppError` (helpers `badRequest`, `forbidden`, `notFound`, `conflict`, …)
  with a stable `code`.
- `backend/src/middleware/errorHandler.js::errorHandler` is the only code that writes an error. It also maps Mongo
  duplicate keys, Mongoose validation and cast errors, malformed JSON and oversized bodies to the same shape, and answers
  anything else as 500 `INTERNAL_ERROR` with the request id logged.
- Request validation errors are `VALIDATION_ERROR` with `field: message` joined by `; ` (`backend/src/utils/http.js::zodIssuesMessage`).
- Lists are cursor-paginated with `meta.nextCursor` or page-numbered with `meta`; the code table is in
  [CLAUDE.md §3](../../CLAUDE.md#3-api-contract).
- Routes never call `res.json` by hand ([CLAUDE.md §7](../../CLAUDE.md#7-coding-rules), rule 7).

## Alternatives rejected

- **Bare resources with HTTP status only.** No machine-readable code, so the client branches on message text.
- **RFC 7807 `application/problem+json`.** A fine standard, but it changes success bodies not at all, so clients would
  still need two parsers; one envelope is simpler for a small client.
- **GraphQL.** A different API style with its own error model; nothing in the product needs it.

## Consequences

- Clients read `response.data.data` and branch on `error.code`.
- A new error condition needs a code and a row in the CLAUDE.md table.
- The shapes are also pinned for the demo ([ADR 0015](0015-pages-demo-via-msw-and-contracts.md)).

## Proof

- `backend/tests/error-contract.test.js::"malformed JSON -> 400 VALIDATION_ERROR naming the body"`
- `backend/tests/error-contract.test.js::"a body over the size limit -> 413 PAYLOAD_TOO_LARGE"`
- `backend/tests/api-contract.test.js::"covers exactly the endpoints the contract lists"`
