# The 97-98 plan (phases 2 to 9)

The owner's approved plan, kept in the repository so a run can resume after a restart or a context compaction. The tick list is [progress.md](progress.md); the rules are [CLAUDE.md](../../CLAUDE.md). Phases 0 and 1 are done ([before.md](before.md), [ADR 0031](../adr/0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md)).

**Goal:** from about 92 to a 97-98 panel rating (SDE-1 10, SDE-2 10, SDE-3 9.5+, Senior 8+, AI 9+): deployable on an Oracle Always Free ARM VM, a seeded demo with one-click logins, real AI (Groq, an Ollama fallback, local Hugging Face models), and a fresh-session adversarial audit with no open S0, S1 or S2.

## Hard rules

Follow CLAUDE.md. Free only. Work on `main`, linear history, push at the end of each phase. Before every push: lint, typecheck, format:check, docs:check, backend and frontend tests, e2e, pytest in `AI/`; then check CI and Security with `gh`. Failing test first; never skip, weaken or delete a test; never lower a threshold; never add a gate that fails today; no new suppressions. Every figure in a doc comes from a saved output under `bench/`, `AI/evals/results/` or `docs/evidence/`. Synthetic data only. Secrets are throwaway test values, never committed; evidence is grepped for secrets before it is committed. Owner-only work goes in [OWNER-TASKS](../OWNER-TASKS.md). Every decision gets an ADR (next free number). Never touch the owner's `frontend/e2e/accessibility.spec.js` change or `hiring-evaluation.md`.

## Phases

| Phase | Scope | Done when |
|---|---|---|
| 2 | Demo database (two orgs, synthetic, seeded, idempotent, `--reset` touches only demo orgs), demo accounts per role, `DEMO_MODE` guards (403 `DEMO_READ_ONLY`), stricter demo limits, nightly reset job, login-page "Try as" buttons | seed, guards, isolation and e2e tests pass; the Docker stack is seeded for real and the counts are saved; readme, ADR, CLAUDE.md §6 updated |
| 3 | Groq provider, Ollama fallback, `fastembed` embeddings and reranker, per-embedder Qdrant collections, privacy test, evals per provider, AI coverage at least 95% | provider paths tested with mocked httpx; evals saved under `AI/evals/results/`; prod overlay switched to groq + ollama + hf; images rebuilt, trivy and arm64 re-run |
| 4 | `// @ts-check` on all of `backend/src`; frontend ts-check as far as it goes; split five services to at most 300 lines; a size check; remove suppressions | typecheck clean; no source file over 300 lines; the check is in CI |
| 5 | Mutation break 90 in CI (after raising ssrf, outbox, idempotency, ownership), coverage gates, property tests, fuzz the Docker stack | each gate passes today and is enforced in CI; fuzz shows 0 x 5xx |
| 6 | Token without `orgId`, notification mark-read error, `returnDocument`, alerts and runbooks, drills (Mongo primary down, Qdrant down, hung AI service, Groq down to Ollama), dashboard totals if the bench shows a gain | each closed with a test; postmortems written from real runs |
| 7 | Email port (console, SMTP), verification on register and invite, Mailpit, e2e through Mailpit | register to verify to sign in, and forgot to reset, work end to end |
| 8 | Write [audit-prompt.md](audit-prompt.md), draft [after.md](after.md), **stop** for the owner's fresh-session audit; fix S0 to S2 test-first; at most 3 rounds | no open S0 to S2 |
| 9 | Final report: before vs after for every gate, evals per provider, audit verdicts, CI run ids, owner tasks, an honest self-rating | after.md complete; everything green on main |

## Stop conditions

A required check red after 3 honest fix attempts; only owner-blocked work left; a hard rule would break; Phase 8 reached; everything done.
