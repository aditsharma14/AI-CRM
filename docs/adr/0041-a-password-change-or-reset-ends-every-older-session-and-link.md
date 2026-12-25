# ADR 0041: A password change or reset ends every older session and link

**Status:** Accepted · **Date:** 2026-12-25

## Context

Changing a password cleared the refresh tokens, but an access token already issued kept working until it expired (15 minutes), on
every device; a reset link asked for before a change still worked after it, so whoever held it could set a password of their own; and
two changes at once both succeeded. A timestamp comparison ("tokens issued before the change") would also have refused a sign-in made in
the same second as the change, since a JWT's `iat` has one-second resolution.

## Decision

- **A counter, not a clock.** `User.tokenVersion` (0 for users from before it) is raised by every change or reset; the access token
  carries the value it was signed with (`tv`, `backend/src/services/authSession.js`). A token below the user's standing version is
  refused (`backend/src/services/revocationService.js::isRevoked`), so a sign-in made after the change, in the same second, carries
  the new version and works.
- **One conditional update in one transaction** (`backend/src/services/credentialService.js`): the new hash, `tokenVersion + 1`, no
  refresh tokens, no reset token, a `RevokedUser` row with `minVersion`, and the audit entry (`password_change`, or `password_reset`),
  which holds no password, hash or token. A change is matched on the hash it checked, so of two at once exactly one wins and the other
  gets 409 `CONFLICT`. A reset link is spent by the same update, as before (audit R1-08).
- **A session is only started while the version that was read is still current.** `issueSession` pushes the refresh token with a
  filter on that `tokenVersion` (a missing field is 0) and checks `matchedCount`; on a miss the answer is 401 and nothing is
  issued (`backend/src/services/authSession.js::issueSession`). Without it a sign-in or a refresh that read the user before a change
  and pushed after it left a token behind the cleared list, and the next refresh signed the new version (reproduced: 20 of 34 sign-ins,
  22 of 60 refreshes). This covers the sign-in, the refresh and the grace-window sibling, against a change and a reset. Two tabs
  refreshing together still both get a session.
- **One merged standing per user** in the revocation cache: a removal is final, the newest role wins, the highest `minVersion` wins.
  So a demotion and a password change, in either order, and a removal after both, each hold. The process that handled the change
  refuses the old tokens at once; another replica within 5 seconds (ADR 0036).
- **The screen signs this device out** and says so ("Password changed. Sign in with your new password."): this device's own token is
  refused too, so waiting for its next request to fail would look like a bug.
- **A reset request takes the same time for a known and an unknown address** (D15): the same reads and writes in the same order, the mail
  waited for no longer than the floor, and an answer no sooner than 60 ms. Measured over 200 requests each: before, known p50 7.9 ms against unknown 4.2 ms
  ([evidence](../evidence/plan80/d15-timing-before.txt)); after, 77.5 against 77.3 ms ([evidence](../evidence/plan80/d15-timing-after.txt)).

## Alternatives rejected

- **`passwordChangedAt` against the token's `iat`.** One-second resolution: a new sign-in in the same second is refused, or an old token in it is accepted.
- **Checking the user row on every request.** Removes the stateless access token and adds a read to every call; the cached set already exists.
- **Leaving access tokens to expire.** Fifteen minutes in which a stolen token survives the password change that was meant to end it.

## Consequences

- The random 40-round version of the session race passed before the fix as well: the window is too narrow to hit by chance, so the held cases are the proof.
- A replica other than the one that handled the change keeps the old token for up to 5 seconds (listed in [known-issues](../known-issues.md)).
- Every device is signed out by a change; there is no "keep this one".
- A reset request costs at least 60 ms; a mail transport slower than that keeps going after the answer and no longer shows in it.
- The revocation rows live as long as an access token can (the TTL index), then go; the user's `tokenVersion` stays.

## Proof

- `backend/tests/credential-version.test.js::"refuses every older access token at once, and the old refresh token, but not a new sign-in in the same second"`
- `backend/tests/credential-version.test.js::"kills a reset link asked for before the change"`
- `backend/tests/credential-version.test.js::"two changes at once: one wins, the other is refused"`
- `backend/tests/credential-version.test.js::"a demotion and then a password change: the old token is refused, a new sign-in carries the new role"`
- `backend/tests/session-race.test.js::"a sign-in with the old password ends in 401 and leaves no refresh token"` (and the refresh and sibling cases beside it; [before: 6 of 8 failed](../evidence/plan80/session-race-before.txt))
- `backend/tests/forgot-password-timing.test.js::"a known and an unknown address take the same time, within 10% at the median"`
