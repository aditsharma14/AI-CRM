# Audit round 5: what was fixed

Report: [round-5.md](round-5.md) (independent, of `0d7a637`). There is no round 6. Each fix was written test first where a test can
fail; the "red" file is the new test failing on the old code, the "green" file the same test passing, both in
[docs/evidence/final/fixes/](../fixes/). Commits are cited by subject, never by id.

| Id | Sev | Status | Commit subject | Test (file::title) | Evidence |
|---|---|---|---|---|---|
| N5-01 | S1 | fixed | fix(members): a webhook or invite already in flight when its author is removed or demoted loses the race | `backend/tests/member-power-race.test.js::"50 runs: nothing a removed admin sends in flight stays active or pending"` and `::"50 runs: nothing a demoted admin sends in flight stays active or pending"` (each run: 4 creates, 2 stale `PATCH {active: true}`, 1 invite, against the removal or the demotion) | [red](../fixes/member-power-race-red.txt) (17 of 50 runs left an active endpoint on the old code), [green](../fixes/member-power-race-green.txt); [ADR 0037](../../../adr/0037-removing-or-demoting-a-member-takes-back-what-they-planted.md) |
| N5-08 | S2 | fixed | fix(errors): the driver's pool errors are a 503 with Retry-After like the other database errors | `backend/tests/error-contract.test.js::"the driver pool error %s -> 503 SERVICE_UNAVAILABLE with Retry-After (audit N5-08)"` (run for each of the four pool errors, and a test for any `MongoNetworkError` subclass) | [red](../fixes/db-pool-errors-red.txt), [green](../fixes/db-pool-errors-green.txt) |
| N5-09 | S2 | fixed, proven by CI | fix(nginx): its own refusals are the error envelope, /ready reaches the API, the shell is not sniffed | `scripts/ci/supply-chain.test.mjs::"nginx.conf: error pages are the JSON envelope, /ready is proxied, the shell has nosniff and a Referrer-Policy"` (static), and the `docker` job's smoke (`scripts/ci/docker-smoke.sh`: a 12 kB header gets `BAD_REQUEST` in the envelope) | [red](../fixes/nginx-envelope-red.txt), [green](../fixes/nginx-envelope-green.txt), CI run (see WORKLOG) |
| N5-06 | S3 | recorded, not changed | docs: Qdrant is root in the base file, non-root in the production overlay, in every place that said otherwise | `npm run docs:check` | [known-issues](../../../known-issues.md): reason (cannot be proven without running Docker here), risk and workaround |
| N5-04 | S3 | fixed | test: the six tests that missed their budgets under load carry a longer one, and testing.md says the suites assume an idle machine | the six tests themselves | [round-5.md](round-5.md#n5-04-s3-the-suites-are-load-sensitive) |
| N5-05 | S4 | fixed, proven by CI | same commit as N5-09 | the nginx test above, and the smoke's `/ready` check | as N5-09 |
| N5-10 | S4 | fixed, proven by CI | same commit as N5-09 | the nginx test above, and the smoke's header check | as N5-09 |
| N5-11 | S4 | fixed | docs: known-issues states both measured times of a hung MongoDB | `npm run docs:check` | [known-issues](../../../known-issues.md) |
| N5-12 | S4 | fixed | docs: one backend test count, with its source, in after.md and ci.md | `npm run docs:check` | [after.md](../../../quality/after.md) |
| N5-02 | S4 | known issue | docs | none | [known-issues](../../../known-issues.md): harmless to receivers that order by version |
| N5-03 | S4 | known issue | docs | none | [known-issues](../../../known-issues.md): a port allowlist would break real receivers |
| N5-07 | S4 | known issue | docs | none | [known-issues](../../../known-issues.md): matches the role table, exports are logged |

## Notes

- **The race test needs a window.** In the test the URL check does not resolve a name (private addresses are allowed), so
  the file wraps `assertPublicUrl` with a random delay of up to 25 ms, which stands for the real DNS lookup that gave round 5 its
  window. Without the delay the old code also passed; with it, the old code failed 17 of 50 removal runs.
- **The nginx change was not run against a real nginx here** (no local Docker, by rule): the static test checks the file, the
  CI `docker` job checks the behaviour.
