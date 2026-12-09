# ADR 0008: Refresh tokens are rotated in families, with a short grace window

**Status:** Accepted · **Date:** 2026-12-10

## Context

A stolen refresh token is a 7-day session. Rotating on every use makes a stolen copy detectable, but two browser tabs
refreshing at once would present the same token twice and look like theft.

## Decision

- The access JWT (15 minutes) lives in memory; the refresh token is an httpOnly, `SameSite=strict` cookie scoped to
  `/api/v1/auth`, stored hashed with its own `expiresAt`.
- **Families.** A login starts one; `backend/src/services/authService.js::refresh` marks the presented token rotated and adds
  the next to the same family, with atomic updates.
- **Grace.** A rotated token presented within `backend/src/services/authService.js::REFRESH_REUSE_GRACE_MS` (10 s) gets a
  sibling in the same family. Later, it revokes the whole family and logs one `refresh_token_reuse` warning with ids only.
- **Logout** (`backend/src/services/authService.js::logout`) revokes the family. A password reset clears every token.
- **Cap.** At most `backend/src/services/authService.js::MAX_REFRESH_FAMILIES` (10) families per user; a login that would
  start an 11th revokes the oldest (`backend/src/services/authService.js::makeRoomForFamily`). A refresh is never capped.
- Every write prunes expired entries first.

## Alternatives rejected

- **Long-lived access tokens.** Cannot be revoked; a theft lasts until expiry.
- **Server-side sessions.** Work, but need a store on every request; the stateless JWT keeps reads off the database.
- **Rotation without a grace window.** Two tabs log each other out.
- **Revoke every token of the user on reuse.** Logs the user out of every device because one old token leaked.

## Consequences

- A role change takes effect when the access token expires, up to 15 minutes.
- The grace window is a deliberate 10-second hole: a thief who replays within it also gets a sibling token
  ([known-issues](../known-issues.md)).

## Proof

- `backend/tests/refresh-reuse.test.js::"is refused and revokes the whole family, including the newest token"`
- `backend/tests/refresh-reuse.test.js::"both concurrent refreshes with the same token succeed, and nothing is revoked"`
- `backend/tests/refresh-reuse.test.js::"leaves the user's other families (other devices) alone"`
- `backend/tests/refresh-reuse.test.js::"logout revokes the whole family, rotated tokens included, and no other"`
