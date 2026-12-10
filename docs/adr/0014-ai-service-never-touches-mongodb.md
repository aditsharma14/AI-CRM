# ADR 0014: The AI service never touches MongoDB; the worker is its only caller

**Status:** Accepted · **Date:** 2026-12-10 · Amended by [0018](0018-chat-streams-from-express-to-the-ai-service.md): the worker is the only caller for jobs; the chat is called by the API

## Context

The AI service runs a model on text from CRM records: untrusted input that may carry a prompt injection, to a component
whose output we do not control. If it could read the database, an injected note could try to read other tenants' data,
and a compromised service would hold database credentials.

## Decision

- **No database access.** The FastAPI service ([AI/app/](../../AI/app/)) has no Mongo driver in
  [AI/requirements.txt](../../AI/requirements.txt), and a test fails if one appears and the `ai` service in [docker-compose.yml](../../docker-compose.yml) has
  no `MONGO_URI` and no host port.
- **Express loads and minimizes the data.** The org-scoped read happens in the backend and `backend/src/services/aiBriefService.js::requestLeadBrief`
  sends a bundle with no emails, phones, user names or ids beyond history ids, capped at
  `backend/src/services/aiBriefService.js::HISTORY_LIMIT` items and `backend/src/services/aiBriefService.js::BUNDLE_CHARS` characters.
- **The worker is the only caller for jobs** (the chat's streamed call is the exception, [ADR 0018](0018-chat-streams-from-express-to-the-ai-service.md)). `backend/src/services/aiProxyService.js::leadBrief` posts to the service with
  `X-Internal-Token`, and a deadline header so a retry that cannot finish is skipped. The browser never talks to FastAPI
  ([CLAUDE.md §1](../../CLAUDE.md#1-architecture)); the job runs there ([ADR 0006](0006-ai-job-queue-with-lease.md)).
- **The answer is untrusted too.** The service validates it with Pydantic and rejects injected links, contact details and
  invented citations; Express validates it again against `backend/src/schemas/ai.js` and drops citations that point
  outside the bundle before saving anything.
- The provider is free and local: the fake one, or Ollama ([docs/ai.md](../ai.md)).

## Alternatives rejected

- **Give the AI service read access and let it fetch the lead.** Moves tenancy enforcement into a second codebase and
  gives injected text a path to other records.
- **Browser calls the AI service directly.** Exposes the internal token or needs a second auth system.
- **Send whole records.** Ships emails, phones and users to a model for no benefit to the brief.

## Consequences

- Every new AI feature needs its bundle built and minimized in Express first.
- Express and the service each validate the same shape (a small duplication, on purpose).
- The service holds no state; metrics counters are per instance.

## Proof

- `backend/tests/ai-brief.test.js::"the bundle carries no email, phone, user names or internal ids beyond history ids"`
- `backend/tests/ai-brief.test.js::"drops citations that point outside the bundle"`
- `backend/tests/ai-brief.test.js::"an answer that fails our own schema is AI_BAD_OUTPUT"`
- `AI/tests/test_lead_brief.py::"test_lead_brief_and_metrics_need_the_internal_token"`
- `AI/tests/test_no_database.py::"test_no_mongo_driver_is_in_any_requirements_file"` (pymongo, motor, mongoengine, beanie and kin)
- `AI/tests/test_no_database.py::"test_no_mongo_driver_is_imported_under_app"`
- `scripts/ci/ai-isolation.test.mjs::"the ai service has no MONGO env and no depends_on mongo"` (every docker-compose file; CI job `repo`)
