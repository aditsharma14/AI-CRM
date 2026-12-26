# Architecture decision records

One file per decision already in the code, in the form [template](template.md): context, decision, alternatives rejected,
consequences, proof. They were written on 2026-12-10 from the code and its tests: the alternatives are the ones the
code's constraints rule out, not a transcript of the original discussions. A new decision gets the next number in the
commit that makes it; a reversed one is marked **Superseded by** and kept.

Every ADR cites code as `` `file::symbol` `` and its proof as `` `test-file::"title"` ``. `npm run docs:check` fails when
a cited file, symbol or test title no longer exists, when an ADR lacks a section, and when an ADR is missing from the
table below ([checker](../../scripts/ci/check-doc-links.mjs)). The system as a whole: [DESIGN.md](../DESIGN.md).

| # | Decision | Area |
|---|---|---|
| [0001](0001-tenancy-by-orgid.md) | Tenancy by `orgId` on every query | Security |
| [0002](0002-ownership-404-vs-403.md) | Ownership policy: 404 across orgs, 403 inside one | Security |
| [0003](0003-response-envelope-and-error-codes.md) | One response envelope and typed error codes | API |
| [0004](0004-idempotency-keys.md) | `Idempotency-Key` on the writes whose repeat does harm | API |
| [0005](0005-write-and-audit-in-one-transaction.md) | A CRM write and its audit entry commit in one transaction | Data |
| [0006](0006-ai-job-queue-with-lease.md) | The AI brief is a MongoDB job with a lease | AI |
| [0007](0007-login-throttle-in-mongodb.md) | Login throttle with three counters in MongoDB | Security |
| [0008](0008-refresh-token-families.md) | Refresh tokens are rotated in families, with a short grace window | Security |
| [0009](0009-per-currency-totals-without-conversion.md) | Money is grouped by currency and never converted | Data |
| [0010](0010-hardening-and-security-scans.md) | Container hardening, a throttle key of its own, and security scans in CI (phase 1) | Security |
| [0011](0011-deals-board-endpoint.md) | A dedicated board endpoint, and an optimistic board on the atomic move (phase 2) | API, UI |
| [0012](0012-refuse-stage-removal-with-pipelinerev.md) | A stage that still has deals cannot be removed, enforced with `pipelineRev` (phase 2) | Data |
| [0013](0013-per-stage-counters-with-stagetotalsready.md) | Per-stage deal counters kept in each write's transaction, read once `stageTotalsReady` (phase 2) | Data |
| [0014](0014-ai-service-never-touches-mongodb.md) | The AI service never touches MongoDB; the worker is its only caller | AI, Security |
| [0015](0015-pages-demo-via-msw-and-contracts.md) | A public demo that answers the API in the browser, pinned by contracts | Frontend |
| [0016](0016-qdrant-search-index-with-mandatory-org-filter.md) | The search index is Qdrant, and no search can run without an org filter (phase 4) | AI, Security |
| [0017](0017-hybrid-retrieval-with-rerank-and-a-pinned-threshold.md) | Hybrid retrieval, a rerank, and an "I don't know" threshold from a golden set (phase 4) | AI |
| [0018](0018-chat-streams-from-express-to-the-ai-service.md) | The chat streams from Express to the AI service; the worker stays the only caller for jobs (phase 4) | AI, API |
| [0019](0019-chat-ui-reads-the-stream-with-fetch.md) | The chat UI reads the stream with fetch, not EventSource (phase 5) | Frontend, AI |
| [0020](0020-chat-feedback-is-an-eval-case-that-dies-with-its-thread.md) | Chat feedback is stored as an eval case, and goes with its thread (phase 5) | AI, Data |
| [0021](0021-telemetry-is-opt-in-allowlisted-and-internal.md) | Telemetry is opt-in, allowlisted at the exporter, and internal; SLO burn-rate alerts (phase 6) | Ops, Security |
| [0022](0022-transactional-outbox-and-the-webhook-relay.md) | A transactional outbox and an ordered, leased webhook relay (phase 7) | Data, API |
| [0023](0023-webhook-signing-secrets-and-the-ssrf-guard.md) | Signed webhooks, sealed secrets, an SSRF guard at save and at connect (phase 7) | Security, API |
| [0024](0024-csv-import-as-a-batched-job-and-a-streamed-export.md) | CSV import as a batched, importer-owned job; a streamed export with formula escaping (phase 7) | API, Data |
| [0025](0025-agent-plans-in-ai-executes-in-express-and-writes-need-a-confirm.md) | The agent plans in the AI service, executes in Express as the user, and every write waits for a confirm (phase 8) | AI, Security |
| [0026](0026-evals-and-a-ci-gate-that-proves-plumbing-not-quality.md) | Evals, and a CI gate on the fake provider that proves plumbing, not model quality (phase 8) | AI, CI |
| [0027](0027-lead-scoring-a-json-model-a-derived-field-and-no-per-org-serving-yet.md) | Lead scoring: a JSON model, a derived field, no per-org serving yet (phase 8) | AI, Data |
| [0028](0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md) | A shared `/api` rate limiter counted in process and flushed in batches (phase 9) | API, Operations |
| [0029](0029-a-capacity-model-measured-per-tier-with-the-machine-recorded.md) | A capacity model: measured per tier, the machine recorded with every number (phase 9) | Operations |
| [0030](0030-testing-strategy-property-mutation-fuzz-and-chaos.md) | Testing beyond examples: property tests, mutation runs, API fuzzing and chaos (phase 10) | Operations |
| [0031](0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md) | Production on one ARM VM: a compose overlay, Caddy, and secured datastores (97-98 plan, phase 1) | Operations, Security |
| [0032](0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md) | A seeded demo mode: read-only where it matters, reset every night (97-98 plan, phase 2) | Operations, Security |
| [0033](0033-real-ai-groq-with-an-ollama-fallback-and-local-hugging-face-models.md) | Real AI: Groq with an Ollama fallback, and local Hugging Face models (97-98 plan, phase 3) | AI, Operations |
| [0034](0034-every-source-file-is-type-checked-and-under-300-lines.md) | Every backend source file is type-checked and every source file is under 300 lines (97-98 plan, phase 4) | Quality |
| [0035](0035-email-through-a-port-with-verification-reset-and-invite-links.md) | Email through one port, with verification, reset and invite links (97-98 plan, phase 7) | Security, Operations |
| [0036](0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md) | Removing a member revokes their token at once, and the audit trail keeps their name (audit round 2) | Security |
| [0037](0037-removing-or-demoting-a-member-takes-back-what-they-planted.md) | Removing or demoting a member removes their power at once, and what they planted (audit rounds 3 and 4) | Security |
| [0038](0038-a-save-carries-the-updatedat-it-was-based-on-and-a-stale-one-is-refused.md) | A save carries the `updatedAt` it was based on, and a stale one is refused (plan 80, D5) | Data |
| [0039](0039-deal-amounts-are-stored-and-summed-as-whole-minor-units.md) | Deal amounts are stored and summed as whole minor units (plan 80, D2) | Data |
| [0040](0040-a-removed-members-records-move-and-a-deleted-records-links-are-cleared.md) | A removed member's records move, and a deleted record's links are cleared (plan 80, D6-D11) | Data |
| [0041](0041-a-password-change-or-reset-ends-every-older-session-and-link.md) | A password change or reset ends every older session and link (plan 80, D12-D15) | Security |
| [0042](0042-a-successful-reset-clears-that-accounts-login-counters-and-nobody-elses.md) | A successful reset clears that account's login counters, and nobody else's (plan 80 review of stage 3) | Security |
| [0043](0043-a-blank-clears-in-an-update-is-not-given-in-a-create-and-every-daily-field-has-a-control.md) | A blank clears in an update and is "not given" in a create; owner, company, contacts and currency have controls (plan 80, D16-D20) | API |
| [0044](0044-a-link-alone-does-not-confirm-an-address-and-every-sign-in-refusal-looks-the-same.md) | A link alone does not confirm an address, and every sign-in refusal looks the same (plan 80, review of stage 6) | Security |
