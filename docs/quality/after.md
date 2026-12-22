# After the 97-98 plan

Measured on 2026-12-21 (Phase 9). The baseline is [before.md](before.md), taken on 2026-12-19 at commit 842ed9f. Every number
below comes from a saved output under `docs/evidence/` or from a CI run linked here; nothing is from memory. A cell that is a
local run says so, and so does a cell the next weekly run must still confirm.

The local runs of this table were made on commit f1d23fe (the last one before Phase 9 began) plus the mutation tests added in
Phase 9 for the backend counts, all saved in [docs/evidence/final/phase9/](../evidence/final/phase9/metrics.txt).

## Headline: before and after

| Measure | Before (2026-12-19) | After (2026-12-21) | Evidence |
|---|---|---|---|
| Backend tests | 86 files, 1560 passed, 2 skipped | 118 files, **1936 passed**, 1 skipped (CI run [51007213284](https://github.com/aditsharma14/AI-CRM/actions/runs/51007213284), after the round 5 fixes; a local run on the same code counts 1935 and 2 skipped) | [ci-backend-coverage-51007213284.txt](../evidence/final/audit/ci-backend-coverage-51007213284.txt) |
| Frontend tests | 75 files, 1017 passed | 80 files, **1091 passed** | [frontend-coverage.txt](../evidence/final/phase9/frontend-coverage.txt) |
| AI tests (pytest) | 235 passed | **321 passed**, 1 skipped | [ai-pytest.txt](../evidence/final/phase9/ai-pytest.txt) |
| End-to-end (Playwright) | 49 passed | **52 passed** | [e2e.txt](../evidence/final/phase9/e2e.txt) |
| Backend coverage, all of `src` (statements / branches / functions / lines) | 97.15 / 89.8 / 98.51 / 99.28 | 97.66 / 90.56 / 98.64 / 99.45 (local) | [backend-coverage.txt](../evidence/final/phase9/backend-coverage.txt) |
| Backend `src/services` coverage (CI gate: 98.65% lines) | 97.1 / 88.23 / 98.81 / 99.41 | **97.44 / 89.53 / 98.68 / 99.56** in CI run [51007213284](https://github.com/aditsharma14/AI-CRM/actions/runs/51007213284) (local: 97.47 / 89.5 / 98.49 / 99.56) | [ci-backend-coverage-50820929780.txt](../evidence/final/audit/ci-backend-coverage-50820929780.txt) |
| Frontend coverage | 100% of 142 statements, but only `src/api` and `src/context` were measured | the whole of `src` except `src/demo`: 93.42 / 88.38 / 90.08 / 94.94 (statements / branches / functions / lines; gate 90 lines, 85 branches) | [frontend-coverage.txt](../evidence/final/phase9/frontend-coverage.txt) |
| AI `app/` coverage | 94% | **98%** (1749 statements, 35 missed; gate 95%) | [ai-pytest.txt](../evidence/final/phase9/ai-pytest.txt) |
| Mutation score, all targets | 86.42% (8 files, not gated) | **92.82%** (12 files, weekly gate at 90, per-file floors) | [weekly-50846932965-all-targets.txt](../evidence/mutation/weekly-50846932965-all-targets.txt) |
| Largest source file in `backend/src` and `AI/app` | not counted (a few services of 350 to 630 lines, [ADR 0034](../adr/0034-every-source-file-is-type-checked-and-under-300-lines.md)) | **300 lines** (`config/index.js`; then `webhookService.js` 297); `npm run size:check` enforces the limit | [metrics.txt](../evidence/final/phase9/metrics.txt) |
| `// @ts-check` files in `backend/src` | not measured | **158 of 158** (frontend: 24 files, 13 before) | [metrics.txt](../evidence/final/phase9/metrics.txt) |
| `any` in backend JSDoc types | not counted | **32 in 19 files**, a ratchet that may fall and never rise | [metrics.txt](../evidence/final/phase9/metrics.txt) |
| `eslint-disable` / `@ts-ignore` in JS source | not counted | **0** (12 `type: ignore` / `noqa` in `AI/app`) | [metrics.txt](../evidence/final/phase9/metrics.txt) |
| Property-test files | none | **7** (fast-check and Hypothesis) | [metrics.txt](../evidence/final/phase9/metrics.txt) |
| Schemathesis fuzz of the Docker stack | not run | **5,556 cases, 0 failures, 92 of 92 operations** (v4.36.4, 2026-12-20) | [docker-stack-schemathesis.txt](../evidence/fuzz/docker-stack-schemathesis.txt) |
| CI jobs per push | 6 required checks | **10 job definitions** (`repo`, `ai`, `backend`, `frontend`, `e2e`, `visual`, `observability`, `docker`, `prod-overlay`, `arm64`); run [50827848140](https://github.com/aditsharma14/AI-CRM/actions/runs/50827848140) ran 12 (the ARM build is a 3-way matrix), all success | [metrics.txt](../evidence/final/phase9/metrics.txt), [ci.md](../ci.md) |
| Architecture decisions | see [adr/](../adr/README.md) | **37 ADRs** (0001 to 0037) | [metrics.txt](../evidence/final/phase9/metrics.txt) |
| Drills on real processes or the compose stack | 3, on processes | **7** write-ups | [runbooks/drills/](../runbooks/drills/README.md) |
| Email | none | verification, reset and invite by mail, proven on Mailpit | [smoke-mail-mailpit.txt](../evidence/mail/smoke-mail-mailpit.txt) |

Caveats on the table. There is one backend count, 1936 passed and 1 skipped, from the CI run named in its row; a local run on the
same code counts 1935 passed and 2 skipped (the saved outputs do not say which test differs). Earlier counts in this file's
history (1889, 1890, 1928) belong to earlier commits. The coverage row and the README badges are the same CI row.

## Mutation

Stryker, per-file floors in [mutation-floors.json](../../scripts/ci/mutation-floors.json), checked by the weekly `mutation` job
(the weekly run is a gate: it fails below a total of 90 or under any floor; [testing.md](../testing.md#mutation-testing),
[ADR 0030](../adr/0030-testing-strategy-property-mutation-fuzz-and-chaos.md)).

Weekly run [50846932965](https://github.com/aditsharma14/AI-CRM/actions/runs/50846932965) on commit b55820b (2026-12-21; the job passed, floors step included): **92.82 over all targets** (1189 killed, 1 timeout, 84 survived, 8 without coverage), against 86.42 before. Saved as [weekly-50846932965-all-targets.txt](../evidence/mutation/weekly-50846932965-all-targets.txt).

| File | Before (2026-12-19) | After (weekly 50846932965) | Floor |
|---|---|---|---|
| `middleware/idempotency.js` | 84.75 | 93.85 | none |
| `middleware/rateLimit.js` | 98.47 | 90.21 | none |
| `policies/membership.js` | 89.74 | 100 | 100 |
| `policies/ownership.js` | 86.36 | 100 | none |
| `policies/references.js` | 97.96 | 92.86 | none |
| `services/outboxService.js` | 76.67 | 93.55 | none |
| `utils/ssrf.js` | 80.79 | 93.42 | 90.9 |
| `utils/ssrfHost.js` | (split out of `ssrf.js`) | 90.77 | 88 |
| `utils/webhookCrypto.js` | 96.34 | 96.34 | none |
| `services/agentProposalView.js` | (not a target) | 100 | 100 |
| `services/authRecoveryService.js` | (not a target) | 90.11 | 89.5 |
| `services/leadsService.js` | (not a target) | 85.32 | 85 |

Two files went down: `rateLimit.js` (98.47 to 90.21) and `references.js` (97.96 to 92.86). The drop has not been investigated (both files changed since Phase 5). They are above the total gate of 90 but have no floor
of their own; setting one, or killing the new survivors, is the next step. **What the next weekly run must still confirm:** the floors of `leadsService.js` (0.32 of margin) and
`ssrfHost.js` (new; 2.77 of margin) were set from the first run that passed them, so each has had one CI confirmation only.
The weekly run that followed audit rounds 3 and 4 (50832281777, commit f1d23fe) **failed** the floors step (`leadsService.js` 84.40,
`authRecoveryService.js` 89.01, `ssrf.js` 89.56); Phase 9 added tests rather than lowering a floor
([phase9-scores.txt](../evidence/mutation/phase9-scores.txt) is the local run that preceded the fix).

## Evals

Free providers only, small sets, dated. Reports in [AI/evals/results/](../../AI/evals/results/README.md).

| Eval | Provider and model | Date | Result | Limit |
|---|---|---|---|---|
| Lead brief (20 cases) | Groq `openai/gpt-oss-20b` | 2026-12-19 | 19 of 20 briefs valid, p50 20,250 ms, injection resisted 5 of 7 | [report](../../AI/evals/results/2026-12-19-groq-openai-gpt-oss-20b.md); free tier, rate limited |
| Lead brief (20 cases) | Ollama `llama3.2:3b` (local CPU) | 2026-12-19 | 16 of 20 valid, p50 36,796 ms, p95 194,221 ms, injection resisted 5 of 7 | [report](../../AI/evals/results/2026-12-19-ollama-llama3.2-3b.md); a 3B model on a laptop |
| Agent tool choice (29 cases) | Groq `openai/gpt-oss-120b` | 2026-12-19 | tool choice **0.655**, argument exactness 0.8, groundedness 1.0, writes refused without a confirm 1.0 | [report](../../AI/evals/results/2026-12-19-agent-groq-openai-gpt-oss-120b.md); the weak number is tool choice |
| Agent tool choice | Ollama `llama3.1:8b`, `llama3.2:3b` | 2026-12-12 | 0.414 and 0.379 | [8b](../../AI/evals/results/2026-12-12-agent-ollama-llama3.1-8b.md), [3b](../../AI/evals/results/2026-12-12-agent-ollama-llama3.2-3b.md) |
| Chat retrieval (22 cases) | fake provider, lexical hash embedder | 2026-12-19 | recall@5 1.0, MRR 0.943, answered 19 of 22, near-miss questions refused 0 of 4, cross-org hits 0 | [json](../../AI/evals/results/2026-12-19-rag-fake-hash-lexical.json) |
| Chat retrieval (22 cases) | local `bge-small` embedder and MiniLM cross-encoder | 2026-12-19 | recall@5 1.0, MRR 1.0, answered 20 of 22, near-miss refused 3 of 4, cross-org hits 0 | [json](../../AI/evals/results/2026-12-19-rag-hf-bge-small-minilm.json) |
| Lead score | JSON model on a synthetic generator | see [ai.md](../ai.md#lead-scoring) (no run date recorded) | AUC 0.724, Brier 0.202, against the rule baseline's 0.646 and 0.229 | synthetic data only; no real outcomes |

The eval gate in CI runs on the fake provider, so it proves plumbing, not model quality ([ADR 0026](../adr/0026-evals-and-a-ci-gate-that-proves-plumbing-not-quality.md)).
The Groq evals run weekly when a key is configured and skip cleanly without one.

## Audit history

Five rounds, each by an auditor that tried to break the project and wrote every finding with a reproduction
([audit-prompt.md](audit-prompt.md)). Severity S0 is the worst. Reports and fix records are in [docs/evidence/final/audit/](../evidence/final/audit/round-1.md).

| Round | Context | Findings | S0 | S1 | S2 | S3 | S4 | State |
|---|---|---|---|---|---|---|---|---|
| 1 | fresh | 21 | 0 | 1 | 6 | 10 | 4 | all fixed or recorded as a limit ([round-1-fixes.md](../evidence/final/audit/round-1-fixes.md)) |
| 2 | fresh | 9 new, 1 reopened (R1-07), 3 suspected | 0 | 0 | 3 | 4 | 2 | all fixed ([round-2-fixes.md](../evidence/final/audit/round-2-fixes.md)) |
| 3 | **not fresh**: run by the session that had built the code | 14 | 0 | 0 | 2 | 6 | 6 | all fixed ([round-3-4-fixes.md](../evidence/final/audit/round-3-4-fixes.md)) |
| 4 | fresh, independent | 5 new | 0 | 0 | 1 | 2 | 2 | all fixed (same file) |
| 5 | fresh, independent (the last) | 12 new | 0 | 1 | 2 | 2 | 7 | S1, S2, S3 (tests) and the S4 doc items fixed; Qdrant's root user, the port, export and version-gap items recorded as known issues ([round-5-fixes.md](../evidence/final/audit/round-5-fixes.md)) |

Counts are from the round reports; round 2's severity counts cover its nine new findings only. Round 5's verdicts, taken before its
fixes: SDE-1 yes; SDE-2 yes; SDE-3 and senior not yet, by one finding (a webhook created while its author was being removed); AI roles yes,
with the limit below; founding engineer yes after the S1 and the 500-for-503 bug. Those two are fixed, with a race test that failed on the old code,
but **there is no round 6: the final fixes were checked by their own tests and CI, not by a new audit.** The earlier verdicts are in the round reports.
What each round changed, in one line: round 1 closed the agent contract, lead conversion and HTTP edge cases; round 2 closed
orphaned notes, a removed member's live token and unlogged admin actions; rounds 3 and 4 closed the removed member's invites and
webhooks, the hung MongoDB, container hardening and the convert-versus-delete race. What stays open as a limit is in [known-issues.md](../known-issues.md).

The weekly mutation run after the round 5 fixes ([51010212514](https://github.com/aditsharma14/AI-CRM/actions/runs/51010212514), commit b06bf85) passed its floors step (`every mutation floor is met`): **92.90** overall, `leadsService.js` 86.24 (floor 85), `authRecoveryService.js` 90.11, `ssrf.js` 93.42, `ssrfHost.js` 90.77, `membership.js` 100 ([table](../evidence/mutation/weekly-51010212514-all-targets.txt)). No floor was lowered. `webhookService.js` and `actorStanding.js` are not mutation targets.

## What is still not proven

- **Real users.** Nobody but the author has used it. There is no traffic, no real data, and no feedback on whether the screens suit a sales team.
- **Real model quality.** The agent picks the right tool in 0.655 of 29 cases on Groq's free model, and 0.414 or lower on small local ones.
  The lead score is trained on a synthetic generator, not on real sales outcomes. The CI eval gate runs on the fake provider.
- **A production deploy.** The overlay, Caddy file, backup timer and restore drill are written and checked in CI, but the stack has
  never run on a server; the capacity numbers come from one machine that also ran the load generator ([capacity.md](../capacity.md)). The hosted demo has no URL yet ([OWNER-TASKS](../OWNER-TASKS.md)).
- **Revocation across replicas.** A removed member's token is refused at once on the replica that removed them and within 5 seconds on
  the others (the revoked set is cached in process and reloaded every 5 s, [ADR 0036](../adr/0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md)).
- **Limits recorded in [known-issues.md](../known-issues.md):** invites and webhooks made before ADR 0037 have no recorded creator; a hung
  MongoDB holds the first request about 11 s; Caddy's own header limits are untested; a create against a parent deleted at that moment is a
  400, not a 404; account pre-registration with email on is not fixed, by decision; the container hardening is proven by CI only.
- **The fuzz is local.** The Schemathesis run is not in CI and was not repeated after the round 1 to 4 fixes (no local Docker).
- **Round 3 was not a fresh context,** so its "no S0, S1" is weaker evidence than round 4's. Round 5 audited `0d7a637`, not the code after its own fixes.
- **Multi-replica behaviour.** Every live probe ran against one `api` process; the 5-second revocation window and the shared limiter on several replicas are reasoned and unit-tested, not observed.
- **The nginx change** (error pages in the envelope, `/ready`, security headers) and the hardened containers are proven by the CI `docker` job, not by me locally.
- **Qdrant runs as root in the base compose file;** only the production overlay fixes it ([known-issues](../known-issues.md)).
- **Email through a real provider** and **an SMTP deliverability check** are owner tasks ([OWNER-TASKS](../OWNER-TASKS.md)).

## Owner tasks still open

See [OWNER-TASKS](../OWNER-TASKS.md): deploying the stack, connecting an SMTP provider, setting the demo passwords and publishing the hosted demo URL.
