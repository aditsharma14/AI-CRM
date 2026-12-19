# Quality baseline (before the 97-98 plan)

Measured on 2026-12-19 at commit 842ed9f plus the working tree (no source changes; only `AI/requirements-dev.txt` gained `pytest-cov`). Every number links to the saved output it came from. Gates were run one at a time (backend coverage, mutation and e2e must not overlap: the Windows Vitest "failed to find the runner" flake, and Mongo start-up timeouts, appeared when they did).

## Gates

| Gate | Result | Evidence |
|---|---|---|
| `npm run lint` (ESLint zero warnings, ruff) | pass | [lint.txt](../evidence/baseline/lint.txt) |
| `npm run typecheck` | pass | [typecheck.txt](../evidence/baseline/typecheck.txt) |
| `npm run format:check` | pass | [format-check.txt](../evidence/baseline/format-check.txt) |
| `npm run docs:check` | pass | [docs-check.txt](../evidence/baseline/docs-check.txt) |
| Backend tests | 86 files, 1560 passed, 2 skipped | [backend-coverage.txt](../evidence/baseline/backend-coverage.txt) |
| Frontend tests | 75 files, 1017 passed | [frontend-coverage.txt](../evidence/baseline/frontend-coverage.txt) |
| AI pytest | 235 passed | [ai-pytest-cov.txt](../evidence/baseline/ai-pytest-cov.txt) |
| e2e (Playwright) | 49 passed | [e2e.txt](../evidence/baseline/e2e.txt) |

## Coverage

| Area | Statements | Branches | Functions | Lines | Evidence |
|---|---|---|---|---|---|
| Backend, all of `src` | 97.15% | 89.8% | 98.51% | 99.28% | [backend-coverage.txt](../evidence/baseline/backend-coverage.txt) |
| Backend `src/services` (CI gate: 98.65% lines) | 97.1% | 88.23% | 98.81% | 99.41% | same file |
| AI `app/` (line-and-statement total) | 94% | not measured | n/a | n/a | [ai-pytest-cov.txt](../evidence/baseline/ai-pytest-cov.txt) |

**Read this before the frontend number.** The frontend report (100% statements, 97.05% branches, 100% lines) measures **only `src/api` and `src/context`** (142 statements). It does not cover the pages, components, hooks or features, and it is not gated. It must not be read as the coverage of the whole frontend. A coverage figure for all of `src` is a Phase 5 deliverable. Source: [frontend-coverage.txt](../evidence/baseline/frontend-coverage.txt).

AI files below 95%: `providers/ollama.py` 66%, `rag/embeddings.py` 70%, `rag/rerank.py` 76%, `telemetry.py` 91% (the same file lists the rest). These are the real-provider paths that Phase 3 rewrites, so the 95% gate is added only after those tests exist.

## Mutation (Stryker, sandboxed copy, `npm run mutation`)

Overall score 86.42% (788 killed, 1 timeout, 117 survived, 7 no coverage); target for the CI break is 90. Source: [mutation.txt](../evidence/baseline/mutation.txt).

| File | Score |
|---|---|
| `middleware/idempotency.js` | 84.75% |
| `middleware/rateLimit.js` | 98.47% |
| `policies/membership.js` | 89.74% |
| `policies/ownership.js` | 86.36% |
| `policies/references.js` | 97.96% |
| `services/outboxService.js` | 76.67% |
| `utils/ssrf.js` | 80.79% |
| `utils/webhookCrypto.js` | 96.34% |

Run note: the first mutation and e2e runs needed a PATH workaround because `C:\Windows\System32` (`taskkill`) was missing from the session PATH. After the PATH was repaired both were re-run with no workaround: mutation exits 0 with the same scores (an incremental run, so it reused the saved results and finished in 57 s), and e2e passes 49 of 49 ([e2e.txt](../evidence/baseline/e2e.txt)). The first re-run of mutation failed its dry run on one test in `backend/tests/rate-limit-shared.test.js`, because limiter instances from earlier tests kept real sweep timers alive and flushed into the later test's command capture on a slow run. The test's teardown now flushes every instance it made; the limiter itself was not at fault.

## Not yet measured (named so they are not mistaken for passes)

- Fuzz of the running stack, property tests, ARM image build, ts-check coverage of `backend/src`, and the count of files over 300 lines: later phases will record their own before-and-after.
