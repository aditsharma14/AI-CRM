# After the 97-98 plan

**Status: draft.** Written at the start of Phase 8 and completed in Phase 9 ([plan.md](plan.md)); every empty cell below is
filled from a saved output, never from memory. The baseline is [before.md](before.md).

## Before and after

| Gate or measure | Before (Phase 0) | After | Evidence |
|---|---|---|---|
| Backend tests | see before.md | 1651 passed, 2 skipped (Phase 7) | `docs/evidence/baseline/` |
| Frontend tests | see before.md | 1027 passed | `docs/evidence/baseline/frontend-coverage-phase5.txt` |
| End-to-end tests | see before.md | 52 passed | Phase 7 run |
| Mutation score (all targets) | not gated | ssrf 90.93, membership 100, leads 84.11 in the round 2 runs (the weekly job runs every target), break at 90, per-file floors, weekly job | `docs/evidence/mutation/round2-scores.txt` |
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
