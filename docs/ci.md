# CI

[.github/workflows/ci.yml](../.github/workflows/ci.yml) runs six required jobs (and a seventh, `visual`, which is not required: see below) in parallel on every push and pull request, and
by hand with `gh workflow run ci.yml --ref <branch>`. Every push to `main` gets a full run; runs on other refs
(Dependabot PR branches) still cancel superseded runs.

**CI checks `main` after the push; it doesn't gate it.** Work happens on `main`. Before every push, lint, typecheck,
format:check and every affected test suite must pass locally; CI then runs all six jobs below on every push to `main`,
and a red `main` is fixed forward immediately, before any other work. Force pushes stay blocked and history stays
linear ([CONTRIBUTING.md](../CONTRIBUTING.md#workflow)). The pre-commit hook (lint, typecheck, format, ruff on staged
files) is the fast local check; CI is the full one on a clean machine, including the test suites and the Docker stack.

**The ruleset and Dependabot.** The ruleset on `main` still requires a pull request and all six jobs (`repo`, `ai`,
`backend`, `frontend`, `e2e`, `docker`) for everyone except the repository admin, who has an "always" bypass for
direct pushes; force pushes and deletion stay blocked and history stays linear. Dependabot is the only source of
pull requests: it is exempt from "work happens on `main`" and from the pre-push local checks (CI is its check). The
owner merges its PR with **Rebase and merge** only after all six jobs are green; if it is behind `main`, comment
`@dependabot rebase` (never "Update branch", which makes a merge commit)
([CONTRIBUTING.md](../CONTRIBUTING.md#dependabot)).

## Jobs

| Job | What it runs | Run it locally |
|---|---|---|
| `repo` | `npx prettier --check .` over JS, JSON, YAML and CSS, then `npm run isolation:test` (the `ai` service in the compose files has no `MONGO*` env and no `depends_on` mongo), `npm run docs:test` and `npm run docs:check`: every relative link, `#anchor` (GitHub slug rules), `` `file::symbol` `` and `` `test-file::"title"` `` citation in the Markdown files (readme, CLAUDE, WORKLOG, CONTRIBUTING, `docs/`, `bench/`, `AI/`) must resolve, and each ADR must be complete ([checker](../scripts/ci/check-doc-links.mjs)). The pre-commit hook runs `docs:check` when a `.md` file is staged | `npx prettier --check .`, `npm run docs:test`, `npm run docs:check` (repo root) |
| `ai` | `pip install -r requirements-dev.txt`, then `ruff check .`, `ruff format --check .`, `pytest --cov=app --cov-fail-under=95` (the AI service's line coverage must stay at or above 95%; it is 98% as of the real-AI phase: [docs/evidence/ai/pytest-coverage.txt](evidence/ai/pytest-coverage.txt)) | `node scripts/ruff.mjs check AI`, `node scripts/ruff.mjs format --check AI`, then in `AI/`: `.venv/Scripts/python -m pytest` |
| `backend` | `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test:coverage` (fails below the coverage gate) | in `backend/`: the same four commands |
| `frontend` | `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, then [check-no-demo.mjs](../frontend/scripts/check-no-demo.mjs) (no MSW, worker, `404.html` or demo data in a normal build) and [check-bundle-budget.mjs](../frontend/scripts/check-bundle-budget.mjs) (entry chunk and initial JS within [bundle-budget.json](../frontend/bundle-budget.json); see [bench/frontend.md](../bench/frontend.md)), then `npm run ladle:build` (the component workshop must keep building: [frontend.md](frontend.md#component-workshop-ladle)). `npm ci` also runs in `backend/`: the parity test imports the backend's schemas | in `frontend/`: the same commands |
| `visual` (**not required**) | In the Playwright container: `npm ci`, `VITE_DEMO=true npm run build`, `npm run e2e:visual` (62 screenshots of the demo against Linux baselines); a failure uploads the diffs. [Details](#visual-regression) | `npm run e2e:visual` in `frontend/` on Linux or in Docker; elsewhere it skips |
| `e2e` | `npm ci` in both packages, Python 3.13 with `AI/requirements.txt`, `npx playwright install --with-deps chromium`, `npm run e2e` (starts its own API on in-memory Mongo, the AI service on the fake provider and a Vite server). The run is also written to `e2e-logs/last-run.log` (tests and server output); on failure the trace, screenshot, video and that log are uploaded | in `frontend/`: `npm run e2e` (first time: `npx playwright install chromium`; on Windows, `C:\Windows\System32` must be on `PATH`) |
| `docker` | `docker compose build`, `docker compose up -d`, [docker-smoke.sh](../scripts/ci/docker-smoke.sh), logs on failure, `docker compose down -v` | `docker compose up -d --build`, then `bash scripts/ci/docker-smoke.sh` (needs curl and jq), then `docker compose down -v` |

**The demo** ([pages.yml](../.github/workflows/pages.yml), a separate workflow): on every push to `main` and `ci/**`, build
with `VITE_DEMO=true`, run [demo.spec.js](../frontend/e2e-demo/demo.spec.js) against that exact artifact served the way
Pages serves it ([pages-server.mjs](../frontend/e2e-demo/pages-server.mjs)), and deploy to
https://aditsharma14.github.io/AI-CRM/ only from `main` and only if the smoke passed. Locally:
`VITE_DEMO=true npm run build && npm run e2e:demo` in `frontend/`. On Windows, `taskkill` must be on `PATH` or the
run never exits after the tests pass ([the teardown hang](conventions.md#end-to-end-playwright)). Both Playwright configs
now check this while they load ([windows-path-guard.mjs](../frontend/e2e-support/windows-path-guard.mjs)) and stop with a
clear error, and a global teardown frees the run's ports if anything still listens
([free-ports-teardown.mjs](../frontend/e2e-support/free-ports-teardown.mjs)), logging each pid it killed. Every run
ends with such a log line: the servers are still up when it fires, and it stops them.

**What the docker job proves** ([docker-smoke.sh](../scripts/ci/docker-smoke.sh)):
- the API answers `/health`;
- mongo reports **PRIMARY** (`rs.status()`): it's a real replica set, so transactions work;
- nginx proxies `/api` to the API (the API's own 404 envelope comes back through `:8080`);
- registering an org, creating a lead and converting it returns 201, the deal carries `convertedFromLeadId`, and
  the lead is `converted`;
- [scripts/smoke.mjs](../scripts/smoke.mjs) passes through nginx on `:8080`, the browser's same-origin path:
  `/api/v1/health` reports this commit (`GIT_COMMIT`), a `smoke-<ts>` org registers, a lead is created and converted,
  an AI lead brief is generated (the api calling the ai service with its token) and the second one comes from the cache,
  the session refreshes, and after logout the old refresh token gets 401. Locally: `node scripts/smoke.mjs http://localhost:8080`.

The stack is all four services: `client`, `api`, `mongo` and `ai` (on the fake provider).

**Caching:** npm in every Node job (keyed on the lockfiles) and pip in the `ai` job (keyed on
`AI/requirements-dev.txt`). Docker layers aren't cached; the whole docker job, builds included, takes about 50 s.

## Production overlay and ARM

Two jobs in [ci.yml](../.github/workflows/ci.yml) prove what the live deployment depends on ([ADR 0031](adr/0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md)). Neither is one of the six required checks yet.

| Job | What it proves |
|---|---|
| `prod-overlay` | `scripts/ci/prod-overlay-proof.sh boot` with throwaway secrets: the overlay refuses to render without any one of the ten secrets, publishes only `127.0.0.1:8080`, boots healthy, no PID 1 runs as root, Mongo refuses an unauthenticated client and a wrong password, the app user sees only `nimbus-crm`, and Qdrant answers 401 without its key |
| `arm64` (backend, ai, frontend) | Every image builds for `linux/arm64` under QEMU, and bcrypt and the Python wheels load on it |

`deploy-ssh.yml` (an optional deploy that rolls back on a failed smoke) and `uptime.yml` (a probe every 15 minutes) skip with a notice, and stay green, until the owner sets their secrets and variables ([OWNER-TASKS](OWNER-TASKS.md)).

## Security scans

[security.yml](../.github/workflows/security.yml) is a workflow of its own (CI stays the six required jobs plus `visual`).
It runs on every push to `main`, on pull requests, so Dependabot's are scanned, and weekly (Mondays 04:17 UTC), because
advisories appear without a push. It is **not a required check yet**; it becomes one after a few clean weeks.

| Job | What it runs |
|---|---|
| `codeql` | CodeQL for JavaScript/TypeScript and Python; results in the Security tab |
| `audit` | `npm audit --omit=dev --audit-level=high` in `backend/` and `frontend/`, `pip-audit -r AI/requirements.txt --strict` |
| `trivy` | Builds the three images and scans them (HIGH and CRITICAL, only findings with a fixed version) |
| `gitleaks` | The whole git history, output redacted; reviewed false positives in [.gitleaks.toml](../.gitleaks.toml) |
| `licenses` | `npm run licenses`: backend, frontend and AI licences; GPL, AGPL, SSPL denied |
| `sbom` | CycloneDX SBOMs for the npm and Python dependencies, uploaded as an artifact |

**Fix first, suppress last.** A finding with a fixed version gets the fix (the images run `apk upgrade` or
`apt-get upgrade` at build time; the runtime images carry no npm or pip). One with no fix goes in
[.trivyignore](../.trivyignore) as `CVE-… exp:YYYY-MM-DD` with a reason above it; Trivy stops honoring it on that date,
so the job fails again and someone looks. One finding is suppressed today: `CVE-2026-137940` in pillow 13.0.0 (no fixed version; a fastembed dependency the text-only AI service never uses), in `security.yml` with a review date of 2027-01-22. `npm audit` and `pip-audit` have no expiry
syntax: if one is ever needed it goes in the workflow with a dated comment.

The `docker` job runs with `COMPOSE_FILE=docker-compose.yml` (no dev override), waits for every service to be healthy,
checks the real uid of PID 1 in `client`, `api`, `worker`, `ai` and `mongo` is not 0 (Qdrant runs as root in the base file; the production overlay's proof checks it as non-root), and that Mongo publishes no host port.

[weekly.yml](../.github/workflows/weekly.yml) runs a backup round trip (dump, restore into a scratch database, compare counts) every week; the `docker` job's observability smoke also checks tail sampling (a known error and a known slow trace are kept, 400 quick ones are cut to about 10%). Actions are pinned to SHAs.

## Visual regression

The `visual` job ([ci.yml](../.github/workflows/ci.yml)) screenshots the **demo build** with Playwright
([e2e-visual/visual.spec.js](../frontend/e2e-visual/visual.spec.js), config
[playwright.visual.config.js](../frontend/playwright.visual.config.js)) and compares the PNGs with
`frontend/e2e-visual/__screenshots__`: nine pages (dashboard, leads, contacts, companies, pipeline, tasks, calendar,
settings, a lead's page) at 360, 768 and 1280 px, light and dark, plus the phone's drawer. The clock is frozen
(`page.clock.setFixedTime`: the demo's seed dates are relative to now), the zone is UTC, the locale `en-US`, motion
reduced. Shots are viewport-sized; the dashboard and the lead page are full-page. **It is not a required check.**

- **Linux only.** Fonts and text rendering differ per OS, so the baselines are made in the Playwright container
  (`mcr.microsoft.com/playwright:v1.65.1-noble`; the tag must match `@playwright/test`). On Windows and macOS the spec
  skips itself.
- **Make or refresh baselines:** run the `visual-baselines` workflow by hand (`gh workflow run visual-baselines.yml`),
  download its artifact (`gh run download <run id> -n visual-baselines`), put the PNGs in `frontend/e2e-visual/__screenshots__/`,
  review them (they are images: look), and commit them. The workflow never commits.
- **Locally, with Docker** (from the repo root; the same image as CI):
  `docker run --rm -v "$PWD":/work -w /work/frontend --ipc=host mcr.microsoft.com/playwright:v1.65.1-noble bash -c "npm ci && VITE_DEMO=true npm run build && npm run e2e:visual:update"`.
  Plain `npm run e2e:visual` compares. Without Docker use the workflow.
- **A failure** uploads `frontend/test-results` (expected, actual and diff PNGs) as the `visual-diffs` artifact. If the
  change is intended, refresh the baselines as above in the same commit as the UI change.
- **Dry run on another OS** (checks the spec, proves nothing about CI): `VISUAL_ANY_PLATFORM=1 VISUAL_SNAPSHOT_DIR=<a folder
  outside the repo> npm run e2e:visual`.

**The threshold, and why it is tight.** `threshold: 0.02` (how different one pixel must be to count) and
`maxDiffPixelRatio: 0.001` (the share of pixels allowed to differ: about 900 of a 1280 x 720 page). The ceiling asked for
was 0.01. Measured on the Windows dry run: 14 repeats of all 56 screenshots on one machine gave 0 differing pixels, so
there is no noise to absorb; a `--touch-target` change from 44 to 40 px failed both 360 px tests; a +12 shift of a brand
colour channel failed at `threshold` 0.02 and passed at 0.05 and 0.1 (Playwright's default is 0.2); a +3 shift (invisible,
and `tokens.test.js` guards contrast) passes. If CI shows noise the Windows runs could not, raise `threshold` first, and
write the number here. Two flakes found and fixed while measuring: a helper that chose the drawer or the rail by what was
visible a moment after sign-in (now by width), and not waiting for a page's own spinners.

**Making it required.** It was `continue-on-error: true` only until the Linux baselines were committed (56 PNGs, from the
`visual-baselines` workflow run after "visual regression suite on the demo build"; the commit that added them removed
that line), so a visual failure is red on `main`
and is fixed forward like any other. It is still not a required check. Add it to the ruleset's required checks only after **10 consecutive green runs on `main`**
(`gh run list --workflow CI --branch main --limit 10`, every `visual` job green) with no baseline refresh that was not
intended; until then a red `visual` is read, and fixed forward, like any other.

## Coverage

The backend job fails if **`src/services` line coverage drops below 98.65%** (`coverage.thresholds` in
[backend/vitest.config.js](../backend/vitest.config.js)). That's the 99.65% measured when the gate was set (S1.6),
minus 1. Since the 97-98 plan's Phase 5 it also fails below **95% lines in `src/middleware` and in `src/routes`** (measured 98.99%
and 100%: [docs/evidence/baseline/backend-coverage-phase5.txt](evidence/baseline/backend-coverage-phase5.txt)). The frontend job runs
`npm run test:coverage` and fails below **90% lines or 85% branches** over all of `src` except `src/demo` (measured 94.47% and 87.54%:
[docs/evidence/baseline/frontend-coverage-phase5.txt](evidence/baseline/frontend-coverage-phase5.txt)); the AI job gates at 95%.
When coverage rises, raise the threshold with it; never lower it to make a change pass.

**Margin over the gate (latest).** CI run [51007213284](https://github.com/aditsharma14/AI-CRM/actions/runs/51007213284) (after the round 5 fixes, 118 files, 1936 passed, 1 skipped) measured `src/services` at **99.56% lines and 89.53% branches**, a margin of 0.91 points over the 98.65 gate ([saved table](evidence/final/audit/ci-backend-coverage-51007213284.txt)); the README badges follow that row. The earlier numbers: CI run 50781373243 measured `src/services` at 98.65% lines, exactly on the gate (audit R3-07). After the
round 3 and 4 fixes a local `npm run test:coverage` ([backend-coverage-local.txt](evidence/final/fixes/backend-coverage-local.txt),
1889 passed, 2 skipped) measures **99.56% lines** (branches 89.43%), a margin of 0.91 points over the 98.65 gate, which stays
where it is. CI run [50820929780](https://github.com/aditsharma14/AI-CRM/actions/runs/50820929780) (the commit that made all six jobs green) measured the same `services` row: **99.56% lines, 89.37% branches** ([ci-backend-coverage-50820929780.txt](evidence/final/audit/ci-backend-coverage-50820929780.txt)), a margin of 0.91 points; the README badges follow that row.

The README shows two static shields.io badges for `src/services`: **line** coverage (the gated number) and
**branch** coverage (not gated), so the line number isn't read as the whole story. The badges are the one place the
numbers live; other docs link here instead of repeating them.

**Source of the current badges:** the `backend` job's coverage table (the `services` row) in
[CI run 51007213284](https://github.com/aditsharma14/AI-CRM/actions/runs/51007213284), on `main` at the audit round 5 fixes
(2026-12-22); the table is saved in [ci-backend-coverage-51007213284.txt](evidence/final/audit/ci-backend-coverage-51007213284.txt) (the run before it, 50820929780: [its table](evidence/final/audit/ci-backend-coverage-50820929780.txt)) (the earlier run, 50781373243, measured 98.65% and 88.66%: [its table](evidence/final/audit/ci-backend-coverage-50781373243.txt)).
`npm run badges:test` (the `repo` job) fails when the README's two numbers differ from the services row of the newest
`ci-backend-coverage-<run id>.txt` in that folder, or when this section does not link that run. To update: save the `services` row from the
latest `main` run's backend log as a new file there, change both badges and the run link in one docs commit. They aren't live because a
live badge needs the number published somewhere (a gist and a token secret, or a bot commit back to `main`); the gate already catches a
real drop.

Locally: `npm run test:coverage` in `backend/` prints the table and applies the same threshold.

## Timing

Wall-clock time of the last three runs, all six jobs (jobs run in parallel, so the total is roughly the slowest job
plus queueing):

| Run | Commit | Total | repo | ai | backend | frontend | e2e | docker |
|---|---|---|---|---|---|---|---|---|
| [41231289454](https://github.com/aditsharma14/AI-CRM/actions/runs/41231289454) | `f29a3b4` | 59 s | 9 s | 8 s | 46 s | 26 s | 55 s | 50 s |
| [41230948709](https://github.com/aditsharma14/AI-CRM/actions/runs/41230948709) | `b578538` | 70 s | 10 s | 9 s | 60 s | 31 s | 50 s | 49 s |
| [41230616639](https://github.com/aditsharma14/AI-CRM/actions/runs/41230616639) | `5f3aa3b` | 82 s | 12 s | 9 s | 77 s | 30 s | 59 s | 49 s |

The e2e, docker and backend jobs set the pace (about 50–75 s each). Before S1.6 (four jobs, no docker) a run took
51–58 s.
