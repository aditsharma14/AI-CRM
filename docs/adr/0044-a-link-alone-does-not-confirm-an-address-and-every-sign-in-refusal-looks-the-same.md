# ADR 0044: A link alone does not confirm an address, and every sign-in refusal looks the same

**Status:** Accepted · **Date:** 2026-12-27 · Amends [ADR 0035](0035-email-through-a-port-with-verification-reset-and-invite-links.md)

## Context

With `EMAIL_ENABLED=true`, anyone can register any address. A stranger registered a victim's address with a password P; the victim got a
"confirm your email" mail, followed the link, and the account became usable with **P**: the stranger signed in (200). The link proved the
mailbox, but it switched on a password the mailbox's owner never saw. Separately, signing in with P answered 401 `INVALID_CREDENTIALS` when the
address already had an account and 403 `EMAIL_NOT_VERIFIED` when it did not, so the sign-in page told anyone which addresses were registered
(ADR 0035 had accepted this because only a right password reached the 403; a stranger who registers the address supplies that password).

## Decision

- **Confirming takes the link and the password the registration was made with** (`backend/src/services/authEmailService.js::verifyEmail`,
  `POST /auth/verify-email {token, password}`). The mailbox's owner who did not register cannot supply it; the registrant never receives the link.
  A wrong password, a missing or old link and an expired one are one answer (400 `INVALID_VERIFICATION_TOKEN`). The fifth wrong password spends the
  link, so the link cannot be used to guess the password; a resend gives a new one. The page the link opens (`frontend/src/features/auth/VerifyEmailPages.jsx::VerifyEmailPage`)
  asks for the password and sends nothing on arrival, so a mail scanner that opens the link spends nothing.
- **A registration nobody confirmed is not a claim on the address** (`backend/src/services/pendingRegistration.js::findPending`: unconfirmed,
  the owner, alone in its org, never signed in, with a link time on record). The address's real owner registering later
  (`backend/src/services/authService.js::registerOrg`) or accepting an invite (`backend/src/services/authRecoveryService.js::acceptInvite`)
  replaces it, its empty org with it, in the same transaction; an invite for such an address is not refused (`backend/src/services/orgAdminService.js::inviteMember`).
  Two registrations at once leave one account; an address that is confirmed is never replaced (the owner is mailed, as before).
- **A password reset confirms the address** (`backend/src/services/credentialService.js` through `resetWithToken`): the link proved the mailbox and the
  password is the one its holder just chose. It also spends the confirmation link.
- **Every refusal to sign in is the same 401 `INVALID_CREDENTIALS`** (`backend/src/services/authService.js::login`): unknown address, wrong password,
  and an address nobody confirmed, even with the right password. One message (with email on it also says what to do when the address was never
  confirmed), one bcrypt compare, one login-throttle counter increment, and no success is recorded for an unconfirmed account. The code
  `EMAIL_NOT_VERIFIED` no longer exists. The sign-in page offers the confirmation mail again after any refusal, and `POST /auth/resend-verification`
  answers every address alike.
- **The public routes that take an address answer alike for a known, an unknown and an unconfirmed address, in the same time**: `login` (above),
  `register-org` (202 and the same body whichever it is), `forgot-password` and `resend-verification` (both answer after a floor, and a slow mail server
  is not waited for; `forgot-password` waited for it before this change, as the async function flattened the promise it returned, which the timing test caught).
- **With email off nothing changes**: registration signs in at once, a second registration says `EMAIL_TAKEN`, a sign-in refusal keeps its old message.

### What happens to accounts that are unconfirmed when this is deployed

- A registration made while verification was on and not yet confirmed stays pending. Its old link now asks for the password; the person who registered
  knows it, so it works. Nobody has to do anything.
- Accounts from **before email existed** (the field `isEmailVerified` defaulted to false and registration did not set it until ADR 0035) are not pending
  registrations and would be locked out the moment email is switched on. `backend/scripts/backfill-email-verified.js` confirms them (a dry run, then `--apply`;
  it never touches an account that was mailed a link). Run it before switching email on. Until then such an account gets the refusal above, and a new
  confirmation cannot be asked for it.

## Alternatives rejected

- **Setting the password after opening the link** (no password at registration). A larger change to the form and the API contract for the same guarantee; asking for the one already chosen keeps both.
- **Expiring unconfirmed accounts only.** The victim's confirmation inside the window is the attack.
- **Telling an unconfirmed address apart at sign-in** (the 403). It is the oracle this removes.
- **Refusing a second registration of an unconfirmed address.** The address's owner would be locked out by whoever registered it first.

## Consequences

- A person who signs up and cannot remember the password cannot confirm; they use "forgot password", which confirms as well.
- Someone can still register an address to make its owner's own registration replace it (an empty org, no data), and can re-register to spend the owner's pending link.
  It costs the owner one more mail, never access.
- Pending registrations that nobody confirms stay in the database (no expiry job); they hold no data.

## Proof

- `backend/tests/email-takeover.test.js::"the owner of the address cannot activate the stranger password; only the registrant can"` ([before: 9 failed](../evidence/plan80/takeover-before.txt))
- `backend/tests/email-takeover.test.js::"five wrong passwords spend the link: asking for a new one is the way on"`
- `backend/tests/email-takeover.test.js::"an expired link is refused even with the right password, and a resend gives a working one"`
- `backend/tests/email-takeover.test.js::"a resent link needs the password too, and the old link stops working"`
- `backend/tests/email-takeover.test.js::"a new registration replaces the pending one: one account, the first link is dead, the first password does not work"`
- `backend/tests/email-takeover.test.js::"an address that is already confirmed is never replaced: the owner is mailed, nothing is created"`
- `backend/tests/email-takeover.test.js::"unknown address, wrong password, and an unconfirmed address with the right password: one answer, one bcrypt compare, the same counters"`
- `backend/tests/email-takeover.test.js::"a right password for an unconfirmed address does not clear the throttle, as a wrong one does not"`
- `backend/tests/email-takeover.test.js::"resend-verification and forgot-password: same status, body and time, whatever the address"`
- `backend/tests/email-takeover.test.js::"register-org answers a new, an unconfirmed and a confirmed address the same way"`
- `backend/tests/email-takeover.test.js::"an invite for an address with a pending registration is accepted, and the pending one goes"`
- `backend/tests/email-takeover.test.js::"a reset by an unconfirmed account confirms the address: the mailbox is proven and the new password is theirs"`
- `backend/tests/email-takeover.test.js::"registering signs in at once, a second registration says EMAIL_TAKEN, and an unconfirmed flag blocks nothing"`
- `backend/tests/backfill-email-verified.test.js::"--apply confirms the legacy account only, and a second run changes nothing"`
- `frontend/src/features/auth/EmailVerification.test.jsx::"sends nothing on arrival, asks for the password, then sends it with the token once and says the address is confirmed"`
