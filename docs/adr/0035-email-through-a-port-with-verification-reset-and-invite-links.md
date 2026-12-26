# ADR 0035: Email through one port, with verification, reset and invite links

**Status:** Accepted · **Date:** 2026-12-20

## Context

There was no email. Every user was created `isEmailVerified: true`, a password reset or an invite printed its link in the
development console (and nowhere in production), and with `EMAIL_ENABLED=false` the inviting admin copied the link by hand.
That is honest, but it left two open gaps in the CLAUDE.md list (no verification, no sending) and made "reset works" true
only for a developer reading a terminal.

## Decision

- **One port, two transports.** `sendEmail({ to, subject, text })` in `backend/src/services/emailService.js`.
  `EMAIL_TRANSPORT=console` (default) prints the mail in development and, in production, logs only the subject, never the body
  (it holds a live token). `EMAIL_TRANSPORT=smtp` sends through `nodemailer` to `SMTP_HOST` / `SMTP_PORT` (Mailpit locally, any
  SMTP provider in production). The settings are read and checked in `backend/src/config/email.js`; a bad value fails at boot,
  and production with `EMAIL_ENABLED=true` and the console transport is refused.
- **`EMAIL_ENABLED` still decides everything.** Off (the default): registration signs in at once, an invite returns its link to
  the admin, reset is not offered, as before. On: the flows below.
- **Verification, unless switched off.** `EMAIL_REQUIRE_VERIFICATION=false` keeps reset and invite mail but does not gate sign-up (the end-to-end suite runs this way, because every spec registers through the UI and the owner's accessibility spec must not change). Registering with email on creates an unverified owner, answers **202** with no session and no cookie, and
  mails a link (`/verify-email?token=…`). Sign-in is refused until it is used. *(Amended by [ADR 0044](0044-a-link-alone-does-not-confirm-an-address-and-every-sign-in-refusal-looks-the-same.md): the refusal is the same 401 as a wrong password, because a stranger who registers an address supplies the right password; and the link also needs the sign-up password.)* The token is 32 random bytes; only its SHA-256 is
  stored, with a 24 hour expiry. `POST /auth/verify-email` consumes it with one atomic update, so it works once.
- **Resend.** `POST /auth/resend-verification` answers 200 whether or not the address exists, is verified, or asked too soon. A
  new link at most once a minute per account, and at most five asks per address and 20 per IP in a 15-minute window (a 429
  `RATE_LIMITED` for everyone alike, whether or not the address exists); using a link is limited to 30 tries per IP. The cooldown is one conditional write, so parallel requests send one mail, and a
  new link replaces the old one.
- **Reset and invite go by mail.** The reset link still lives 15 minutes and the invite 7 days. If an invite mail cannot be sent,
  the inviting admin gets the link in the response instead of a lost invite; a failed verification or reset mail is logged
  (without the address or the body) and the answer stays the same.
- **Invited users and demo accounts are verified at creation.** An invite link proves control of the address (it was mailed
  there); the demo's accounts are seeded verified and never mailed. A reset on a demo account still does nothing.
- **Mailpit for development and CI.** `docker-compose.mail.yml` adds Mailpit (inbox on `127.0.0.1:8025`) and points the api at
  it; `scripts/smoke-mail.mjs` drives the whole flow against it and runs in the `docker` CI job.

## Alternatives rejected

- **Log in and gate features until verified.** Every route would need to know about verification. Refusing the session until the
  address is confirmed is one check, and no unverified account holds a token.
- **A queue for mail (the worker sends).** Mail is rare and a failed send is visible to the user who can ask again; a queue adds a
  second place where a token is stored in clear text.
- **A hosted provider's SDK.** SMTP is the common denominator and keeps the choice of provider an owner task, not a code change.
- **Verification on invite acceptance.** The invite already went to the address; a second mail would only add a step.

## Consequences

- With email on, a lost mail locks a new owner out until a resend (one a minute). The sign-in page offers it.
- A real provider needs the owner's account, a verified sender domain and its SMTP credentials ([OWNER-TASKS](../OWNER-TASKS.md)); until then production keeps `EMAIL_ENABLED=false`.
- Tokens are in URLs, so the client's nginx access log holds them for the length of its retention, as it already did for the reset link.
- Registration hides a known address only while verification is on (it answers 202 and mails the owner of the address; a bcrypt compare keeps the time alike). With email off there is no channel to tell them, so it still answers `EMAIL_TAKEN` ([known issues](../known-issues.md)).

## Proof

- Register, mail, hash-only storage: `backend/tests/email-verification.test.js::"answers 202 with no session, mails one link, and stores only the hash"`.
- Sign-in blocked until verified, link single use: `backend/tests/email-verification.test.js::"cannot sign in until the link is used; the link works once"`.
- Resend cooldown, replacement, one mail under parallel requests: `backend/tests/email-verification.test.js::"sends a new link, once a minute, and the old one stops working"`, `backend/tests/email-verification.test.js::"parallel requests send one mail"`.
- No token in a production log: `backend/tests/email-verification.test.js::"the console transport prints the mail in development and never its body in production"`; the older `backend/tests/email-disabled.test.js::"never run in production, so no raw token reaches the logs"`.
- Limits: `backend/tests/email-verification.test.js::"a sixth resend for one address in the window is a 429 with Retry-After, whether or not the address exists"`, `backend/tests/email-verification.test.js::"guessing verification tokens from one IP is a 429 after 30 tries"`.
- A known address gets the new address's answer: `backend/tests/email-verification.test.js::"answers exactly as for a new address, creates nothing, and mails the owner of the address instead"`.
- Production needs SMTP: `backend/tests/email-verification.test.js::"production with email on needs the smtp transport"`.
- Through a real SMTP server and the real stack: `scripts/smoke-mail.mjs`, output in `docs/evidence/mail/smoke-mail-mailpit.txt`.
