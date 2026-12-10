# ADR 0020: Chat feedback is stored as an eval case, and goes with its thread

**Status:** Accepted · **Date:** 2026-12-11

## Context

A thumbs up or down on an answer is the cheapest signal of its quality, and the evals planned for phase 8 need cases:
the question, the answer, what it cited, and a verdict. A thread, though, is private to its user and the user may delete it.

## Decision

- **One row per user and answer** (`backend/src/models/ChatFeedback.js::ChatFeedback`, unique on `orgId, userId, messageId`),
  holding the rating, an optional note (500 characters), and a snapshot of the question, the answer and the cited record ids.
- **Only the caller's own assistant messages take feedback** (`backend/src/services/chatService.js::rateAnswer`): a user message,
  another user's answer (same org or not) and an unknown id are all 404. The org comes from the token.
- **Deleting a thread deletes its feedback**, in the same transaction (`backend/src/services/chatService.js::deleteThread`):
  no copy of a conversation outlives the user's delete. Cases are therefore the feedback on threads that still exist.
- **The rating can be taken back** (`DELETE`), and a second rating replaces the first.

## Alternatives rejected

- **Keep feedback after the thread is deleted.** Retains text the user asked to remove.
- **Store only ids and the rating.** The answer text is not recoverable once the thread is gone, so no replayable case.
- **Feedback on any message of the org.** Another user's private thread would become writable by a colleague.

## Consequences

- Phase 8 reads cases per org from `ChatFeedback`; they shrink when users delete threads, which is the intended privacy trade.
- No separate retention job: the thread's lifetime is the case's lifetime.

## Proof

- `backend/tests/chat-feedback.test.js::"a user message is a 404"`
- `backend/tests/chat-feedback.test.js::"another user's answer in the same org, another org's answer and an unknown id are 404"`
- `backend/tests/chat-feedback.test.js::"a second rating replaces the first (one per message and user); a note is optional"`
- `backend/tests/chat-feedback.test.js::"deleting the thread deletes its feedback (no copy of a deleted conversation is kept)"`
