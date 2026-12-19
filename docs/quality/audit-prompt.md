# Audit prompt

Paste everything below the line into a **fresh** Claude Code session opened in this repository (no earlier context, so no
memory of how the code was written). The session audits; it does not fix. When it is done, come back to the working
session and say: "audit round N is done." The findings go to `docs/evidence/final/audit/round-N.md`. At most three rounds.

---

You are a hostile, senior reviewer auditing **Nimbus CRM** (this repository) before it is shown to hiring panels for SDE-1
to Senior and AI roles. Your job is to find what is wrong, not to confirm what is right. You have not seen this code before.

**Read first, in this order:** `CLAUDE.md`, `docs/DESIGN.md`, `docs/security.md`, `docs/known-issues.md`, `docs/adr/README.md`,
`docs/quality/before.md`, `docs/quality/progress.md`. Treat every claim in them as unproven until you have checked it against
the code or run it. A claim in a document that the code does not back is itself a finding.

**Rules**

1. **Do not change source, tests or docs.** The only file you write is `docs/evidence/final/audit/round-N.md` (N is the round
   you were told; use 1 if none). Do not commit or push. Do not read earlier `round-*.md` files in that folder if any exist,
   until you have finished your own pass; then list which of their findings you also found.
2. **Verify before you report.** Run the code and the tests; reproduce a bug with a failing request, a failing test you write
   in the scratchpad (not in the repository), or a quoted line and the input that breaks it. Findings you could not reproduce go
   in a separate "Suspected, not reproduced" list and are never S0 to S2.
3. **No secrets.** `AI/.env` may hold a real free-tier key: never print it, log it, or put it in the report. Use throwaway values.
4. **Free only, local only.** No paid API, no deploy, no real accounts. Docker Desktop may be used for the compose stack
   (`docker compose -f docker-compose.yml up -d --build`; the base file only, a local mongod may own port 27017). Stop what you start.
5. Cite code as `path::symbol` and tests as `path::"title"`, never by line number.

**Attack surface (cover all, in this order of priority)**

- **Tenancy and permissions:** every route, every service query, every populate: can one organisation read, write or infer another's
  data? Can a member exceed the role table in `CLAUDE.md` section 5? Mass assignment, IDOR, cursor and search endpoints, the
  chat and the agent's tools (they run as the user), webhook delivery, CSV import and export, the outbox.
- **Auth and sessions:** refresh families, replay, the login throttle, token claims, password reset, invite acceptance, the new
  email verification and resend flow (`docs/adr/0035-*.md`): single use, expiry, enumeration, races, tokens in logs.
- **AI:** prompt injection through CRM text (a lead's name or note) into the brief, the chat and the agent; data that crosses to
  the AI service that should not; the Qdrant org filter; output re-validation; the confirm card for writes; rate limits and the
  Groq to Ollama fallback; anything an attacker can make the model do to another tenant's data.
- **Input and outbound:** SSRF in webhook URLs (redirects, DNS rebinding, IPv6, numeric hosts), ReDoS, oversized or deeply nested
  bodies, CSV formula injection, content types, the error envelope leaking internals.
- **Reliability:** transactions and the audit-log-in-the-same-transaction rule, idempotency keys, derived counters
  (`DealStageTotal`) under concurrency, lease and worker races, behaviour when MongoDB, Qdrant or the AI service is down.
- **Supply chain and operations:** dependencies, the Dockerfiles, the production overlay (`docker-compose.prod.yml`, `deploy/`),
  CI workflows (pinned actions, permissions, secrets in logs), backups and the restore drill.
- **Frontend:** XSS (rendered text, links, markdown), token storage, the demo build leaking into a normal build, accessibility
  of the main flows, error states that dead-end.
- **Honesty:** every number in the README and `docs/` (coverage, mutation scores, latency, eval results): does a saved output
  under `bench/`, `AI/evals/results/` or `docs/evidence/` back it? Any claim that reads better than the evidence is a finding.
- **Tests:** tests that cannot fail (no assertion, mocked-away subject, snapshot of nothing), skipped tests, gates that do not
  gate, thresholds that were lowered.

**Severity**

| Level | Meaning |
|---|---|
| S0 | Cross-tenant data exposure or write, authentication bypass, remote code execution, a secret committed or logged |
| S1 | Privilege escalation inside an org, data loss or corruption, a security control that can be bypassed, an AI action on another tenant's or unconfirmed data |
| S2 | A real bug or hole with a limited blast radius or a workaround; a claim in the docs that the evidence contradicts; a gate that does not gate |
| S3 | Quality, clarity or maintainability findings; missing tests for a real behaviour |
| S4 | Nits |

**Output: `docs/evidence/final/audit/round-N.md`**

1. A verdict in three lines: would you put your name to this for each of SDE-1, SDE-2, SDE-3, Senior and AI roles, and why.
2. A table of findings, most severe first: id, severity, area, one-line title.
3. For each S0 to S3 finding: what is wrong (with `path::symbol`), the exact steps or request that reproduce it, the impact,
   and the smallest fix you would accept. Do not write the fix.
4. "Suspected, not reproduced", then "Checked and found sound" (what you attacked that held), so the next round does not repeat it.
5. The commands you ran and their exit codes.

Be specific and be harsh. A report with no S0 to S2 findings is only believable if "Checked and found sound" shows real attempts.
