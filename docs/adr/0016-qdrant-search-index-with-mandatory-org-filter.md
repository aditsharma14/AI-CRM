# ADR 0016: The search index is Qdrant, and no search can run without an org filter

**Status:** Accepted · **Date:** 2026-12-10

## Context

The chat answers from the CRM's own records, so their text has to be searchable by meaning and by exact term. That makes a
second copy of tenant data, in a store that knows nothing about tenants. One search without a tenant filter would return
another organization's notes to the model, and from there to a user.

## Decision

- **Qdrant in the AI service, not MongoDB.** `AI/app/rag/store.py::Store` is the only module that talks to it. The service
  still has no Mongo driver ([ADR 0014](0014-ai-service-never-touches-mongodb.md)); Express sends the record's text.
- **The org filter is built in one place.** `AI/app/rag/store.py::Store.search` has `org_id` as a required keyword-only
  argument and builds the filter itself; an empty or missing id raises `AI/app/rag/store.py::TenantError`. Deletes and
  the version check build their filters the same way. Every hit's payload is checked against the org once more before it
  is returned. `org_id` is a payload index with `is_tenant=true`, so Qdrant groups an org's vectors together.
- **One collection per embedder.** `AI/app/rag/store.py::collection_name` puts the embedder id and its dimension in the
  name, so a model change never mixes vector spaces; the old collection is simply unused.
- **Indexing is a job, never inline.** A CRM write queues one `RagIndexJob` in the write's transaction
  (`backend/src/services/ragIndexService.js::enqueueIndex`); a worker runs it later
  (`backend/src/services/ragIndexService.js::runIndexJob`). The job carries only `{ kind, recordType, recordId }`: the worker
  loads the record as it is then (`backend/src/services/ragIndexService.js::loadRecordDoc`, org-scoped and minimised: no
  email, phone or owner), and a missing record means its vectors are deleted. One queued job per record is the single-flight.
- **An older job cannot overwrite a newer one.** The text travels with a version (the record's `updatedAt`) and
  `AI/app/rag/store.py::Store.upsert_record` refuses a version older than the stored one, under a lock per record.
- **One job per record at a time, and a delete stays deleted.** A partial unique index allows one running job per record
  (`backend/src/models/RagIndexJob.js::RAG_TYPES` lists the types; the index is `one_running_index_job_per_record`), and
  `backend/src/services/ragIndexService.js::claimNextIndex` skips a record whose job runs, so a delete queued behind an index
  call runs after it. For a call that outlives its lease anyway, `AI/app/rag/store.py::Store.delete_record` leaves a
  tombstone at the delete's time: an index call at or before it stores nothing, and searches never return a tombstone.
- **A company rename reindexes what mentions it.** The company factory's `onChange`
  (`backend/src/services/ragIndexService.js::reindexCompanyDependents`) queues its leads, deals and contacts in the rename's
  transaction, in bulk writes of `backend/src/services/ragIndexService.js::INDEX_BATCH`.
- **Existing data:** `backend/scripts/reindex-search.js` (dry run, then `--apply`) queues every record.

## Alternatives rejected

- **MongoDB Atlas Vector Search.** Not in the free local stack, and it would give the AI service the database credentials
  ADR 0014 keeps from it.
- **One collection per tenant.** Isolation by construction, but thousands of collections cost memory and file handles; a
  tenant-indexed payload filter in one function is cheaper and is tested.
- **Indexing inside the write.** Holds the user's request and the transaction for an embedding call, and ties a CRM write
  to the AI service being up.
- **Putting the text in the job.** A job that runs late would send old text; loading the current record makes that
  impossible, and the version guard covers the one window left (a record changing between the load and the call).

## Consequences

- The index is derived data: losing it is repaired by the reindex script. A job that fails four times leaves a record stale
  until its next write or a reindex ([known-issues](../known-issues.md)).
- A tombstone stays in the index (one small point per deleted record); nothing expires it.
- A new searchable resource needs an `indexAs` option on its CRUD factory and an entry in `loadRecordDoc`.

## Proof

- `AI/tests/test_rag.py::"test_a_search_never_returns_another_orgs_chunks"`
- `AI/tests/test_rag.py::"test_a_search_without_an_org_is_refused"`
- `AI/tests/test_rag.py::"test_search_has_no_way_to_omit_the_org"`
- `AI/tests/test_rag.py::"test_only_store_search_queries_the_vector_database"`
- `AI/tests/test_rag.py::"test_an_older_version_never_replaces_a_newer_one"`
- `backend/tests/rag-index.test.js::"an older job running after a newer one never indexes stale text"`
- `backend/tests/rag-index.test.js::"ten writes to one record while its job waits are one job (single-flight)"`
- `AI/tests/test_rag.py::"test_a_delete_leaves_a_tombstone_so_a_slower_index_call_cannot_bring_the_record_back"`
- `backend/tests/rag-index.test.js::"while a job for a record runs, another job for it is not claimed; other records are"`
- `backend/tests/rag-index.test.js::"an index job in flight, then the record deleted: the delete waits for the index and the record ends unindexed"`
- `backend/tests/rag-index.test.js::"a stale index call that lands after the delete finds a tombstone and stores nothing"`
- `backend/tests/rag-index.test.js::"queues the company, its leads, deals and contacts, and no one else"`
- `backend/tests/rag-index.test.js::"works in batches: 1001 leads are three bulk writes, not 1001 round trips"`
- `backend/tests/rag-index.test.js::"a job carries only kind, type and id: no record text"`
- `backend/tests/rag-index.test.js::"sends the current record, minimised: no email, phone or owner"`
