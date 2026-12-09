# ADR 0007: Login throttle with three counters in MongoDB

**Status:** Accepted · **Date:** 2026-12-10

## Context

Passwords can be guessed from one IP, sprayed across accounts from one IP, or hammered at one account from many IPs. A
throttle held in process memory is bypassed by replicas and reset by every deploy, and a lockout that is too eager
becomes a way to lock a victim out.

## Decision

- `backend/src/services/loginThrottleService.js::reserveLoginAttempt` counts one attempt on three counters before bcrypt
  runs, in a fixed 15-minute window (`backend/src/services/loginThrottleService.js::LOGIN_WINDOW_MS`): 5 per (account, IP),
  20 per account, 50 per IP (`backend/src/services/loginThrottleService.js::LOGIN_LIMITS`). Over any of them: 429
  `LOGIN_RATE_LIMITED` with `Retry-After` set to the longest wait.
- A success clears only the (account, IP) counter and gives its attempt back on the other two
  (`backend/src/services/loginThrottleService.js::recordLoginSuccess`), so one good login cannot reset an attack on the account.
- Counters are documents in `LoginAttempt` (TTL), so every replica shares them. The account is hashed with
  `LOGIN_THROTTLE_KEY` ([ADR 0010](0010-hardening-and-security-scans.md)).
- Unknown emails are counted and answered like known ones, and cost one bcrypt compare against
  `backend/src/services/authService.js::DUMMY_PASSWORD_HASH`, so neither status nor timing reveals which emails exist.
- Hashing uses the native `bcrypt` package at cost 10 ([bench/login-hashers.md](../../bench/login-hashers.md)).

## Alternatives rejected

- **express-rate-limit with a memory store on `/auth/login`.** Per process: N replicas allow N times the attempts.
- **Redis.** A new service to run for one feature, when MongoDB already shares state for the AI queue.
- **Only a per-account lockout.** An attacker locks any victim out by typing wrong passwords.
- **CAPTCHA.** Needs a third party and breaks the zero-cost, no-account rule.

## Consequences

- Each login makes three counter writes before the hash; the window is fixed, not sliding, so a burst at a boundary can get
  up to twice the limit.
- Rotating `LOGIN_THROTTLE_KEY` only resets 15-minute counters.

## Proof

- `backend/tests/login-throttle.test.js::"are 5 per (account, IP), 20 per account and 50 per IP, in a 15-minute window"`
- `backend/tests/login-throttle.test.js::"refuses even the right password while blocked, and sets no session"`
- `backend/tests/login-throttle.test.js::"Retry-After is the longest wait among the counters that are over their limit"`
- `backend/tests/login-timing.test.js::"the dummy hash is a real bcrypt hash at the same cost as stored passwords"`
