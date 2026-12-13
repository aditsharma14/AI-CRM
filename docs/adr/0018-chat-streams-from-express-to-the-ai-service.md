# ADR 0018: The chat streams from Express to the AI service; the worker stays the only caller for jobs

**Status:** Accepted · **Date:** 2026-12-10 · **Amends** [0006](0006-ai-job-queue-with-lease.md) and [0014](0014-ai-service-never-touches-mongodb.md)

## Context

[ADR 0014](0014-ai-service-never-touches-mongodb.md) says the worker is the only caller of the AI service, and
[ADR 0006](0006-ai-job-queue-with-lease.md) says AI work is a queued job. Both fit a brief that nobody watches being made.
A chat answer is read as it is written: a queue adds its poll delay before the first word, and a result saved in MongoDB
cannot be streamed.

## Decision

- **Jobs stay as they were.** Lead briefs and search-index updates are MongoDB jobs run by a worker; the worker is the only
  caller for those.
- **The chat is the one request-time call.** `backend/src/services/chatService.js::startChat` (behind `POST /api/v1/ai/chat`)
  calls the AI service from the API process with the same token, through `backend/src/services/aiProxyService.js::chatStream`,
  and relays its server-sent events. The browser still never talks to the AI service.
- **Everything that makes the call safe happens first and is enveloped:** `ai:use` permission, validation, the AI-on check,
  the hourly limits counted per message (`backend/src/services/chatService.js::CHAT_USER_PER_HOUR`,
  `backend/src/services/chatService.js::CHAT_ORG_PER_HOUR`), the caller's own thread, and the open call. After the first
  byte a failure is an `error` frame.
- **The org comes from the token.** The body is strict; `orgId` is added by Express, never read from the client.
- **A client that leaves aborts the call** to the AI service at once, and a time limit applies to the whole stream. What
  arrived is saved as the assistant message, marked `aborted` or `error`.
- **Citations are re-checked.** `backend/src/services/chatService.js::verifyCitations` keeps only records that exist in the
  caller's org now, with their current titles.
- **Threads are private.** A thread and its messages are found by `{ _id, orgId, userId }`; another user's thread, in the
  same org or another, is a 404.

## Alternatives rejected

- **Relay the stream through a job** (the worker writes tokens to MongoDB, the browser polls). Adds the poll delay to every
  word and a write per token.
- **The browser calls the AI service.** Needs the internal token in the browser or a second auth system.
- **Persist only complete answers.** A user who navigates away loses what was written, and a timeout leaves no trace.

## Consequences

- The API process now holds a connection per open chat; nginx has a no-buffering location for the route
  ([nginx.conf](../../frontend/nginx.conf)). The `/api` limiter was per process when this was written (shared since [ADR 0028](0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md)); the chat limits are in MongoDB.
- The AI service has two kinds of caller: the worker (jobs) and the API (chat). Both use the one token.
- The chat route is the one that does not answer with the JSON envelope once it has started
  ([ADR 0003](0003-response-envelope-and-error-codes.md)).

## Proof

- `backend/tests/ai-chat.test.js::"a client that leaves aborts the call to the AI service and the partial answer is saved as aborted"`
- `backend/tests/ai-chat.test.js::"a timeout ends the stream with an error frame and the partial text is saved as error"`
- `backend/tests/ai-chat.test.js::"drops a citation to a record of another org, a missing one, and a made-up type"`
- `backend/tests/ai-chat.test.js::"sends the caller's org from the token (never the body) and the thread's history on a follow-up"`
- `backend/tests/ai-chat.test.js::"refuses before streaming: validation, AI off, an unknown thread, the AI service down"`
- `backend/tests/ai-chat.test.js::"every message counts, a follow-up and an aborted one included"`
- `backend/tests/ai-chat.test.js::"another org's owner sees none of them"`
