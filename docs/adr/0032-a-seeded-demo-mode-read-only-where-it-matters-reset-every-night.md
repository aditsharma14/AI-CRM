# ADR 0032: A seeded demo mode: read-only where it matters, reset every night

**Status:** Accepted · **Date:** 2026-12-19

## Context

A live demo needs data and one-click sign-ins, and the public will use it. The GitHub Pages demo answers the API in the
browser, so it shows nothing of the real server: the seeded data, the limits, the worker. A demo server open to anyone has
three risks a private one does not: a visitor changes the password or removes the members everyone else uses, a visitor
uses the AI or imports to burn the host's free quota, and the data drifts into whatever the last visitor left. Publishing
the credentials is the point, so they must be limited to what is harmless.

## Decision

- **`DEMO_MODE` (default off) is the only switch.** It turns on the guards, the stricter limits, the nightly reset and the
  public account list below. With it off, nothing in this ADR changes the behaviour of an ordinary deployment.
- **Two flagged organisations**, `Organization.isDemo`: "Nimbus Demo Co" (INR; owner, admin, manager, member) and
  "Northwind Demo" (USD; owner, manager, member), each with 250 leads, 60 companies, 150 contacts, 80 deals, 300 activities,
  200 notes and two webhooks, dated over the last 12 months from a seeded generator (`backend/src/demo/`). All names are
  invented and every address is on `example.com`. The seed writes through the models in one transaction per organisation, so
  the stage counters, the audit trail and the ownership fields are the ones the app itself keeps. Webhooks are seeded
  inactive: the SSRF guard refuses local targets in production, so a live one would fail every delivery.
- **Passwords come from the environment** (`DEMO_PASSWORD_*`), are bcrypt-hashed, and are never in a file. The seed refuses
  without `DEMO_MODE=true`, and in production without `DEMO_SEED_ALLOWED=true`, and names a missing variable, never a value.
  `--reset` deletes only organisations with `isDemo: true`, found through every model that has an `orgId` path, so a collection
  added later is wiped too.
- **A demo actor is marked in the token**: the access token gets `demo: true` at login and refresh when the user's organisation
  is a demo one (one lookup, only when `DEMO_MODE` is on). `req.user.demo` then drives the guards without a query per request.
- **Guards answer 403 `DEMO_READ_ONLY`** ([http.js](../../backend/src/utils/http.js)`::demoReadOnly`) for: changing a password, role
  changes, invites and removals, the organisation profile, teams, pipeline stages, email templates, every webhook write, and
  imports over 500 rows. Forgot-password for a demo account is a silent no-op with the same answer. Editing leads, deals and
  the rest of the CRM, the chat and the lead brief stay on: that is what the demo is for. An organisation has no deletion route
  and the profile does not accept an email, so nothing else can lock the accounts out.
- **Stricter limits for demo organisations**: the shared `/api` limiter uses `DEMO_RATE_LIMIT_MAX` (40) and the chat and brief
  hourly counts are lower (10 per user and 40 per organisation; 8 briefs per organisation).
- **Nightly reset at 03:00 India time (21:30 UTC)**, run by the worker ([demoResetService.js](../../backend/src/services/demoResetService.js)).
  A `SystemJob` document holds the slot and a lease, so with any number of workers exactly one runs it. The first call on a
  database only records the slot, so starting a worker never wipes anything. A failed reset leaves the slot undone and is retried.
- **`GET /api/v1/auth/demo` is public and publishes the three "Try as" accounts** (owner, manager, member of Nimbus Demo
  Co) with their passwords, and only while `DEMO_MODE` is on; otherwise it answers `enabled: false` and nothing else. This
  is a deliberate publication: the data is synthetic, resets every night, and the guards above make those accounts harmless.
  The login page shows a button per account; it fills the form and the ordinary login endpoint and throttle run on Sign in.
  The admin account and the second organisation are not offered (their passwords are not published).

## Alternatives rejected

- **A separate demo database or deployment.** Doubles the operations for one flag's worth of difference, and the demo would
  stop exercising the code that ships.
- **A read-only mode for everything.** The demo would show a CRM nobody can use. Only what can lock others out or spend a
  quota is blocked.
- **Putting the credentials in the readme or the bundle.** They would be in the repository's history and a build, and could
  not be rotated without a release; the endpoint reads them from the server's environment.
- **Checking the organisation on every request.** A query per request for a rule the token can carry.
- **Resetting on every worker start.** A restart loop would erase a visitor's session, and a crash would erase data.

## Consequences

- The published passwords mean anyone can sign in. That is the design; the guards, the limits and the reset bound what they can do.
- After a reset the demo organisations get new ids. Search vectors for the old ids stay in Qdrant, unreachable (every search
  carries the organisation filter) but not deleted. A reindex of the new organisations is queued by the seed.
- A demo role change takes effect when the token expires, like any other (CLAUDE.md §5).
- Production with `DEMO_MODE=true` is allowed only on a server meant for it; a real deployment leaves the variable empty.

## Proof

- The seed refuses without a switch, in production without a second one, and names a missing password without printing it:
  `backend/tests/demo-seed.test.js::"refuses without DEMO_MODE=true"`;
  `backend/tests/demo-seed.test.js::"refuses in production unless DEMO_SEED_ALLOWED=true too"`;
  `backend/tests/demo-seed.test.js::"names the password variable that is missing, and never a value"`;
  `backend/tests/demo-seed.test.js::"does not write anything when it refuses"`.
- The volumes, statuses, stages, currencies and the 12-month spread:
  `backend/tests/demo-seed.test.js::"the volumes the plan names, per organisation"`;
  `backend/tests/demo-seed.test.js::"leads cover every status; deals cover every stage, won and lost included"`;
  `backend/tests/demo-seed.test.js::"dates spread over the last 12 months, and none in the future"`;
  `backend/tests/demo-seed.test.js::"per-stage deal totals equal the deals themselves, and the org is marked ready"`.
- The two organisations never mix: `backend/tests/demo-seed.test.js::"every record belongs to its own org: nothing points at the other demo org"`;
  `backend/tests/demo-guards.test.js::"Nimbus’s owner gets 404, never data or 403, for a Northwind record on every :id route"`;
  `backend/tests/demo-guards.test.js::"and the lists only ever hold the caller’s own org"`.
- Synthetic data only: `backend/tests/demo-seed.test.js::"every email in the data is on example.com, and webhooks point at a local sink only"`.
- Idempotent, and `--reset` leaves a real organisation identical and ignores a lookalike name:
  `backend/tests/demo-seed.test.js::"running twice leaves the same counts and does not duplicate anything"`;
  `backend/tests/demo-seed.test.js::"--reset rebuilds the demo orgs and leaves a real org byte-for-byte identical"`;
  `backend/tests/demo-seed.test.js::"--reset never matches an org that merely has a demo-like name"`.
- The claim and every guard: `backend/tests/demo-guards.test.js::"login signs it into the access token for a demo org, and refresh keeps it"`;
  `backend/tests/demo-guards.test.js::"a normal organisation gets no demo claim"`;
  `backend/tests/demo-guards.test.js::"with DEMO_MODE off, even a demo org’s token is not restricted"`;
  `backend/tests/demo-guards.test.js::"password change"`; `backend/tests/demo-guards.test.js::"role changes, invites and removing members"`;
  `backend/tests/demo-guards.test.js::"org profile, teams, pipeline stages and email templates"`;
  `backend/tests/demo-guards.test.js::"webhooks: create, edit, delete, rotate, purge, redeliver (reading them stays on)"`;
  `backend/tests/demo-guards.test.js::"imports over 500 rows (500 and under still work)"`;
  `backend/tests/demo-guards.test.js::"forgot-password for a demo account sends nothing and sets no token (the answer looks the same)"`.
- What stays on, and that ordinary organisations are untouched: `backend/tests/demo-guards.test.js::"create, edit and move a deal; create a lead; the chat is not blocked by the demo guard"`;
  `backend/tests/demo-guards.test.js::"every route above works for its owner"`.
- The stricter limit: `backend/tests/demo-guards.test.js::"the demo limit is what the limiter reports, and a normal user keeps the ordinary one"`.
- The nightly reset, once per slot and never on start: `backend/tests/demo-reset.test.js::"03:00 India time is 21:30 UTC the evening before"`;
  `backend/tests/demo-reset.test.js::"the first call only records the slot (a worker restart must not wipe the data), then waits for the next one"`;
  `backend/tests/demo-reset.test.js::"runs once when the next 21:30 UTC passes, and not again the same day"`;
  `backend/tests/demo-reset.test.js::"several workers due at the same moment: exactly one runs it"`;
  `backend/tests/demo-reset.test.js::"a failed reset is tried again on the next call (the slot is not marked done)"`.
- The public account list: `backend/tests/demo-guards.test.js::"offers owner, manager and member of the first org, and each really signs in"`;
  `backend/tests/demo-guards.test.js::"never lists the admin or the other organisation, and says nothing when DEMO_MODE is off"`;
  `frontend/src/features/auth/DemoLogin.test.jsx::"fill the form for the chosen role and sign in through the normal endpoint"`;
  `frontend/src/features/auth/DemoLogin.test.jsx::"are absent on a server that is not a demo"`;
  end to end for each role: [demo-login.spec.js](../../frontend/e2e/demo-login.spec.js) (one test per role).
- Run on the Docker stack: [seed-docker.txt](../evidence/demo/seed-docker.txt), [counts-docker.txt](../evidence/demo/counts-docker.txt),
  [auth-demo-endpoint.txt](../evidence/demo/auth-demo-endpoint.txt) (passwords redacted) and [login-status.txt](../evidence/demo/login-status.txt).
