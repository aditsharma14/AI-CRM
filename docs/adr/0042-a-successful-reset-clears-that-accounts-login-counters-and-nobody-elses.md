# ADR 0042: A successful reset clears that account's login counters, and nobody else's

**Status:** Accepted · **Date:** 2026-12-26

## Context

Five wrong passwords, then a correct reset from the mailbox, then the new password: 429 with `Retry-After: 900`. The person who just
proved they own the account was locked out by the guesses made against the password they had thrown away. With the account-wide
counter (20 across all addresses) reached, a reset did not help either, from any address.

## Decision

- A successful reset deletes this account's own counters: the account-wide one and every (account, IP) one
  (`backend/src/services/loginThrottleService.js::clearAccountThrottle`, called by `backend/src/services/credentialService.js::resetWithToken` after the reset committed).
- The per-IP counters stay, and so does every other account's. An address that has sprayed its 50 attempts stays blocked, whoever
  resets; a reset of one account changes nothing for another.
- A reset that fails (a spent, expired or unknown link) clears nothing.

## Alternatives rejected

- **Keying the counters by `tokenVersion`.** It needs a read of the user before counting every attempt, unknown addresses included, and ties the
  throttle to the session design.
- **Leaving the counters (the old behaviour).** Locks out the one person who has just proved the mailbox.
- **Clearing the IP counters too.** An address shared by an office would be unblocked for everyone's guesses by one person's reset: extra guesses for others.

## Consequences

- The trade-off: someone guessing at the account gets a fresh budget (5 per address, 20 in all) against the *new* password. The
  guesses already made were against a password that no longer exists, and starting the new budget needs the mailbox owner to
  complete a reset, which the guesser cannot do.
- A reset needs the mailbox, so this does not let anyone bypass the throttle on someone else's account.

## Proof

- `backend/tests/login-throttle-reset.test.js::"5 wrong passwords, then the reset, then the new password signs in (it was a 429)"` ([before: 2 of 4 failed](../evidence/plan80/throttle-reset-before.txt))
- `backend/tests/login-throttle-reset.test.js::"with the account-wide limit reached from many addresses, the person still signs in, from any address"`
- `backend/tests/login-throttle-reset.test.js::"gives nobody else more guesses: an address at its own limit stays blocked for other accounts, and another account keeps its count"`
