# Progress

## Plan 80 (current, see [PLAN-80.md](PLAN-80.md))

| Item | Status | Commit | Run ids | Next |
|---|---|---|---|---|
| D1 deal value bound | done | 8e86be2 | local only | |
| D3, D4 agent confirm in one transaction | done | f9e6b61 | local only | |
| D5 stale save (API b47e28d; screens, ADR 0038) | in progress | b47e28d | full backend run in progress | commit screens, then D2 |

## Earlier plan

One box per task of the [plan](plan.md); ticked with the commit subject when finished. After a restart, continue from the first unticked box and never redo a ticked one.

## Step 0

- [x] plan.md and progress.md written and committed (docs(plan): resumable plan and progress)
- [x] chaos step-down flake recorded in known-issues (docs(plan): resumable plan and progress)

## Phase 2

- [x] Failing tests first: seed idempotent, --reset isolation, guards, cross-org
- [x] Organization demo flag; DEMO_MODE config and refusal rules
- [x] seed-demo.js (two orgs, data volumes, accounts from env, 12-month spread, totals reconciled, scores, index, webhooks to a local sink)
- [x] DEMO_MODE guards (password, email, role, invites, removal, org delete, webhooks, import over 500 rows, org settings)
- [x] Stricter API and AI limits for demo orgs
- [x] Nightly worker job at 03:00 IST
- [x] Login page Try-as buttons (frontend tests)
- [x] e2e: each demo role
- [x] Docker stack really seeded; counts saved under docs/evidence/
- [x] readme Live demo, ADR 0032, CLAUDE.md section 6, deploy env names, OWNER-TASKS
- [x] Phase 2 gates green, pushed, CI and Security green (e3dd890; CI 50494724988, Security 50494724998)

## Phase 3

- [x] Groq provider (complete, agent_step, stream_chat), errors, token bucket; models pinned from /models
- [x] Fallback chain with metric and log; production refuses fake
- [x] fastembed embedder and reranker; models baked at build; image sizes before and after
- [x] Per-embedder Qdrant collections and switch-over test
- [x] Privacy test on the Groq bundle; security.md and ai.md
- [x] Evals on fake and ollama saved; groq if key present
- [x] Weekly eval workflow
- [x] AI coverage at least 95%, then add the gate
- [x] Prod overlay: groq, ollama service, hf; images, trivy, arm64 re-run
- [x] ADR 0033, CLAUDE.md section 1 and 6, docs, WORKLOG
- [x] Phase 3 gates green, pushed, CI and Security green

## Phase 4

- [x] ts-check backend routes, middleware, config (all of backend/src)
- [x] Frontend ts-check by folder: 13 files before, 24 after (api, lib, context, hooks); components, layouts (115 errors) and features remain, listed in known-issues
- [x] Split importService, chatService, webhookRelayService, authService, agentToolsService and the seven other services over 300 lines
- [x] 300-line check in CI (`npm run size:check`)
- [x] Remove react-refresh disables (3); no eslint/ts suppressions left in JS (Python `type: ignore`/`noqa` in AI/app remain, each with a reason)
- [x] Phase 4 gates green locally (backend 1607, frontend 1019, e2e 52, pytest 319); push pending CI check

## Phase 5

- [x] Raise ssrf, outbox, idempotency, ownership mutation scores to 90+ (90.61, 93.55, 93.85, 100; total 92.70)
- [x] Mutation in CI (weekly job, break 90 on the total; no per-push or changed-file job, a pass is too long); survivors classified in testing.md
- [x] Coverage gates: frontend 90/85 (measured 94.47/87.54), AI 95 (already), backend middleware and routes 95 (measured 98.99 and 100)
- [x] Property tests (cursor, ownership model, stage counters, idempotency, token bucket)
- [x] Fuzz the Docker stack; 0 x 5xx; output saved (5,556 cases, docs/evidence/fuzz/)
- [x] Phase 5 gates green, pushed, CI and Security green

## Phase 6

- [x] Token without orgId guard
- [x] Notification mark-read error and retry
- [x] returnDocument everywhere plus a check (no `new: true` existed; `static-rules.test.js` forbids it)
- [x] Alerts and runbooks: dead webhook deliveries, Groq fallback rate (`WebhookDeadDeliveries`, `AiProviderFallbacks`, promtool cases)
- [x] Drills: Mongo down (fixed and re-run), Qdrant down, hung AI, Groq down to Ollama (write-ups in docs/runbooks/drills/; open: AI chat deadline, readiness, Groq re-run)
- [x] Dashboard running totals: not done, no bench shows a gain (nothing measured, nothing changed)
- [x] Phase 6 gates green, pushed, CI and Security green (CI, Security, Pages green on the push)

## Phase 7

- [x] Email port (console, SMTP) and Mailpit (`emailService.js`, `docker-compose.mail.yml`, ADR 0035)
- [x] Verification on register; invite acceptance and demo accounts verified at creation; resend limiter (one a minute per account)
- [x] Reset and invite links by email; production token-log guard kept (tests)
- [x] Mail smoke through Mailpit (`scripts/smoke-mail.mjs`, docs/evidence/mail/, CI docker job); CLAUDE.md section 9 gaps rewritten
- [x] Phase 7 gates green, pushed; CI, Security and Pages green (CI run 50537328782, includes the mail smoke on Mailpit)

## Phase 8

- [x] audit-prompt.md written
- [x] after.md drafted
- [x] STOP: the fresh audit ran (rounds 1 to 5)
- [x] Round 1 findings fixed (S0 to S2, test first; R1-16 left as a known issue, see round-1-fixes.md)
- [x] Round 2 fixed (fix(data): deleting a record deletes its notes and linked activities ... (R2-01) through test(mutation): leads back above its R1-16 floor, and the round 2 fixes record (R2-06); see round-2-fixes.md)
- [x] Rounds 3 and 4 run (owner); every finding fixed, test first, see [round-3-4-fixes.md](../evidence/final/audit/round-3-4-fixes.md)
- [x] Round 5 run, fresh and independent; every finding fixed or recorded, see [round-5-fixes.md](../evidence/final/audit/round-5-fixes.md) (there is no round 6)

## Phase 9

- [x] after.md complete
- [x] CLAUDE.md, known-issues, readme, WORKLOG final
- [x] Everything green on main (CI 50853211237, Security 50853211134, Pages 50853211204 on 2d151d5)

