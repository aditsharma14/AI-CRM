# After the 97-98 plan

**Status: draft** (numbers refreshed after audit rounds 3 and 4; Phase 9 completes it). Written at the start of Phase 8 and completed in Phase 9 ([plan.md](plan.md)); every empty cell below is
filled from a saved output, never from memory. The baseline is [before.md](before.md).

## Before and after

| Gate or measure | Before (Phase 0) | After | Evidence |
|---|---|---|---|
| Backend tests | see before.md | 1889 passed, 2 skipped (local coverage run after audit rounds 3 and 4) | `docs/evidence/final/fixes/backend-coverage-local.txt` |
| Frontend tests | see before.md | 1091 passed | `docs/evidence/final/fixes/frontend-test.txt` |
| End-to-end tests | see before.md | 52 passed | `docs/evidence/final/fixes/e2e.txt` |
| Mutation score (all targets) | not gated | 92.02 over all targets in the weekly run 50781389075 (break at 90, per-file floors, weekly job; ssrf 90.93, membership 100, leads 85.05) | `docs/evidence/mutation/weekly-50781389075-all-targets.txt` |
| Fuzz of the Docker stack | not run | 5,556 cases, 0 failures, 92 of 92 operations | `docs/evidence/fuzz/docker-stack-schemathesis.txt` |
| Real Docker drills | 3, on processes | 7 (4 on the compose stack) | `docs/runbooks/drills/` |
| Email | none | verification, reset and invite by mail, proven on Mailpit | `docs/evidence/mail/smoke-mail-mailpit.txt` |
| Fresh-session audit | none | pending | `docs/evidence/final/audit/` |

## Still to fill in Phase 9

- Evals per provider (fake, Groq, Ollama), from `AI/evals/results/`.
- Audit verdicts per round and what each round changed.
- CI run ids for the final commit.
- Owner tasks still open ([OWNER-TASKS](../OWNER-TASKS.md)).
- An honest self-rating, with what would move it.
