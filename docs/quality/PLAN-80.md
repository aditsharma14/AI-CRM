# Plan 80: from 64 to 80

Source: the owner's autopilot message of 2026-12-25, with the defects D1 to D20 of `interview/transformation/REPORT.md` (private folder, not committed).
Loop for every item: reproduce, failing test, smallest fix for the whole class, affected tests, full suites once, push, read CI, next. A red `main` comes first.
Rules that stay: orgId scoping, ownership policy, audit entry in the same transaction, Zod at every boundary, docs check, WORKLOG.
Never staged or committed: hiring-evaluation.md, supplychainx-*.md, anything in interview/, the owner's changes to frontend/e2e/accessibility.spec.js.
Three failed attempts on an item: record it, park it, move on (never a data, tenant or security bug).

| Stage | Content | Defects |
|---|---|---|
| 1 | Data that lies: bound and minor-unit money, agent confirm in one transaction, stale-save check, random deal histories | D1 to D5 |
| 2 | People who leave, records that go: one removal rule, a reference table with a test per cell | D6 to D11 |
| 3 | Accounts: `credentialVersion`, one function that ends sessions and links | D12 to D15 |
| 4 | Work a sales team does: clearing fields, owner and company pickers, event dates, email templates, form behaviour | D16 to D20 |
| 5 | Walk it as users (four roles, three screen modes), rank, fix High and Medium | |
| 6 | Code: split long frontend files, shorter functions, `any` ratchet, fewer front-door docs | |
| 7 | Tests: mutation floor on stages 1 to 3, plant 40 then 20 bugs, 10 random full runs with 0 flaky | |
| 8 | AI honestly: baselines, hide what loses, say the score is synthetic, agent and injection tests | |
| 9 | Ready to go live: owner steps, smoke, rollback, alert | |
| 10 | Attack own work from a clean clone, fix, write `docs/OWN-IT.md` | |

Budget: no usage meter is available in this session, so a report follows each stage.
Status, commits and run ids live in [progress.md](progress.md).
