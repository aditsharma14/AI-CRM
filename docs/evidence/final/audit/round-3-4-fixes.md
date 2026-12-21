# Audit rounds 3 and 4: what was fixed

Reports: [round-3.md](round-3.md) (not fresh-context) and [round-4.md](round-4.md) (independent), both of `30b3a06`. Each fix was
written test first; the "red" file is the new test failing on the old code, the "green" file the same test passing, both in
[docs/evidence/final/fixes/](../fixes/). Commits are cited by subject, never by id.

| Id | Sev | Status | Commit subject | Test (file::title) | Evidence |
|---|---|---|---|---|---|
| R3-01 | S2 | fixed | fix(members): removing or demoting a member takes back their invites and webhooks and refuses their old token at once | `backend/tests/member-power.test.js::"a removed admin's pending invite is refused and gone from the list"` | [red](../fixes/member-power-red.txt), [green](../fixes/member-power-green.txt) |
| N4-01 | S2 | fixed | same commit | `backend/tests/member-power.test.js::"a removed admin's webhook is disabled, keeps its history, and gets no later event"`, `::"a demoted admin is refused at once: webhook, invite and export all fail with the old token"` | same |
| R3-02 | S2 | fixed | fix(cascade): a note or activity create locks its parent, and a convert that lost to a delete is a 404 | `backend/tests/dependents-race.test.js` (50 runs each: a note and an activity racing a lead, contact and company delete; then the backfill dry run) | [red](../fixes/dependents-race-red.txt), [green](../fixes/dependents-race-green.txt) |
| N4-04 | S4 | fixed | same commit | `backend/tests/dependents-race.test.js::"50 runs: two converts and a delete never answer ALREADY_CONVERTED for a lead nobody converted"` | same |
| R3-03 | S3 | fixed | fix(imports): the worker judges the user again in every batch | `backend/tests/csv-import-export.test.js::"a user removed or demoted between two batches stops the job at the next batch (audit R3-03)"` | [red](../fixes/import-batch-red.txt), [green](../fixes/import-batch-green.txt) |
| R3-04 | S3 | fixed | fix(db): a hung MongoDB fails a read in about 11 s and the revocation reload keeps a noted revocation and times out | `backend/tests/revocation-reload.test.js::"is still refused when the read lands without it"` | [red](../fixes/revocation-reload-red.txt) (the old code has no `revocationTuning`, so every case failed at once), [green](../fixes/revocation-reload-green.txt) |
| R3-05 | S3 | fixed | same commit | `backend/tests/revocation-reload.test.js::"a hung read is given up after the timeout and the last set is kept"`, `::"a rejected read keeps the last set too"`, `::"a request is answered while the read hangs, instead of waiting for it"` | same |
| N4-02 | S3 | fixed | same commit | `backend/tests/mongo-hang.test.js::"fails a read within the socket timeout, as a network timeout the error handler turns into a 503"`: a hung read fails after **11,265 ms** (45,722 ms in round 4) | [green](../fixes/mongo-hang-green.txt) |
| R3-06 | S3 | fixed | fix(audit): the admin audit entries are visible only to a role that may manage members | `backend/tests/activity-log-visibility.test.js` (one test per role: owner, admin, manager, member) | [red](../fixes/log-visibility-red.txt), [green](../fixes/log-visibility-green.txt) |
| R3-07 | S3 | fixed | the fail-open, timeout and import-worker tests above, and `service-edges.test.js` | `service-edges.test.js` (demo reset timer, readiness ping, login counter retry, role guard); margin in [ci.md](../../../ci.md#coverage) | [local run](../fixes/backend-coverage-local.txt), [CI row](../fixes/ci-backend-coverage-50820929780.txt) |
| R3-08 | S3 | fixed | fix(supply-chain): the MongoDB tools are the vendor feed's version and hash | `scripts/ci/supply-chain.test.mjs` (unchanged: an unverified download fails) | [sha256](../fixes/mongo-tools-sha256.txt) |
| N4-03 | S3 | fixed, proven by CI | fix(ops): containers drop capabilities and run read-only, and the images ship only runtime files | the CI `docker` job: the stack boots with the hardening and passes the smoke | CI run (see WORKLOG) |
| R3-09 | S4 | fixed | docs: the weekly mutation job is a gate in CLAUDE.md and ADR 0030 too | `npm run docs:check` | none needed |
| R3-10 | S4 | fixed | fix(auth): accepting an invite is on the audit trail | `backend/tests/member-power.test.js::"accepting an invite writes a member_join entry the owner can read, and a member cannot"` | [red](../fixes/member-join-red.txt), [green](../fixes/member-join-green.txt) |
| R3-11 | S4 | fixed | fix(limits): throttleIpKey reads the hex IPv4-mapped form as IPv4, and :: and ::1 keep a key each | `backend/tests/ip-key.test.js::"treats the hex form of an IPv4-mapped address as the IPv4 address it carries (audit R3-11)"`; the old assertion that `::1` is `0:0:0:0::/64` was replaced, as the finding asks | [red](../fixes/ip-key-red.txt), [green](../fixes/ip-key-green.txt) |
| R3-12 | S4 | fixed, proven by CI | fix(ops): containers drop capabilities and run read-only, and the images ship only runtime files | the CI `docker` job's image check lists the dev files | CI run |
| R3-13 | S4 | fixed | docs after.md and progress; the weekly all-target score and the red runs saved | n/a | [weekly table](../../mutation/weekly-50781389075-all-targets.txt), [fixes/](../fixes/) |
| R3-14 | S4 | fixed | fix(ssrf): 100::/64, 2001:2::/48 and 2001:10::/28 are never public | `ssrf.test.js` rows `100::1`, `2001:2::1`, `2001:10::1` and their neighbours | [red](../fixes/ssrf-red.txt), [green](../fixes/ssrf-green.txt) |
| N4-05 | S4 | fixed (api and nginx) | fix(http): an oversized request line or headers get the error envelope | `backend/tests/client-error.test.js::"a 100 kB query string is a 431 in the envelope"` | [red](../fixes/client-error-red.txt), [green](../fixes/client-error-green.txt) |

## Departures from the brief, and why

- **A create against a parent that a delete took is a 400, not a 404** (R3-02): the sequential case was already a 400
  `VALIDATION_ERROR` for any missing reference, and a test pins it; the convert, which had no such contract, answers 404.
- **The 503 for a hung database takes about 11 s, not "a few seconds"**: 5 s socket timeout plus the driver's one retry. See
  [known-issues](../../../known-issues.md).
- **The red run of R3-04/05** failed at once because the old module lacks the new tuning export; the behaviours themselves
  (held read, hung read) were reproduced against the old code in round 3 and round 4.
- **N4-03 and R3-12 are proven by the CI `docker` job**, not locally (no local Docker by rule).
- Items left open are in [known-issues](../../../known-issues.md) with their reasons.
