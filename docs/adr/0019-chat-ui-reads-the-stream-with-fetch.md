# ADR 0019: The chat UI reads the stream with fetch, not EventSource

**Status:** Accepted · **Date:** 2026-12-11

## Context

`POST /api/v1/ai/chat` answers with server-sent events ([ADR 0018](0018-chat-streams-from-express-to-the-ai-service.md)).
The browser's `EventSource` is the usual reader, but it can only send a GET, cannot set an `Authorization` header, and
gives no way to refresh an expired access token and replay. The access token lives in memory only
([CLAUDE.md](../../CLAUDE.md#auth)), so a cookie-borne identity for a stream is not an option.

## Decision

- **`fetch` with a `ReadableStream` reader** (`frontend/src/api/chatStream.js::streamChat`) sends the POST with the bearer
  token and parses the frames itself, across chunk boundaries.
- **One refresh path.** A 401 before the first byte calls `frontend/src/api/client.js::refreshAccessToken`, the same
  single-flight call the axios interceptor uses, and replays once. A failed refresh clears the session and runs the same logout hook.
- **Errors before the first byte are typed** (`frontend/src/api/chatStream.js::ChatStreamError`): the envelope's code and
  message, and the `Retry-After` seconds for a 429, which the UI shows as a wait.
- **Leaving cancels.** An `AbortSignal` (Stop, unmount, route change) cancels the read and closes the connection; the server
  keeps the partial answer as `aborted` ([ADR 0018](0018-chat-streams-from-express-to-the-ai-service.md)).
- **Answers are plain text.** No Markdown parser in the browser: nothing the model writes can become markup.

## Alternatives rejected

- **`EventSource` with the token in the query string.** The token would land in proxy and access logs, and a POST body is not possible.
- **A fetch polyfill for `EventSource`** (`@microsoft/fetch-event-source`). A dependency for about forty lines the client already needs.
- **WebSocket.** A second protocol, upgrade handling in nginx and Express, and the same auth question.

## Consequences

- The chat code owns SSE parsing; the frame names are pinned by `contracts/chat-stream.json` for the API and the demo.
- The demo (MSW) streams a canned answer through the same reader, so the Pages build exercises this path.

## Proof

- `frontend/src/api/chatStream.test.js::"yields the frames, even when a chunk ends in the middle of one"`
- `frontend/src/api/chatStream.test.js::"on a 401 refreshes once and replays with the new token"`
- `frontend/src/api/chatStream.test.js::"a failed refresh logs out (like the axios path) and throws"`
- `frontend/src/api/chatStream.test.js::"a 429 is a ChatStreamError with the code, the message and the Retry-After seconds"`
- `frontend/src/api/chatStream.test.js::"aborting ends the read with an AbortError"`
