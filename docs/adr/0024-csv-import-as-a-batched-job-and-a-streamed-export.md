# ADR 0024: CSV import as a batched job, and a streamed export that escapes formulas

**Status:** Accepted · **Date:** 2026-12-12

## Context

Customers arrive with a spreadsheet. An import has to survive bad rows, a dead worker and a double click, must not let a
file choose who owns a record or which org it lands in, and must go through the same audit, event and search-index paths
as a record typed by hand. An export is a spreadsheet's input, so a cell that starts with `=` is a formula in the
customer's hands, and a big export must not be held in memory.

## Decision

- **Upload, preview, apply.** `backend/src/services/importService.js::createUpload` parses the raw `text/csv` body (UTF-8
  only, byte order mark stripped, limits: 5 MB, 10 000 rows, 50 columns) with `backend/src/utils/csv.js::parseCsv`
  (RFC 4180) and suggests a column mapping. `preview` validates every row and reports per-row errors and duplicates
  (in the file and in the database: email for leads and contacts, company name without case); `apply` with `dryRun`
  reports the same and writes nothing, without it queues a job.
- **A job in batches.** `backend/src/services/importService.js::runJob` takes the job by lease (one active import per organization, a
  partial unique index) and writes 100 rows per transaction through the ordinary CRUD services, so audit entries,
  outbox events and index jobs come for free. The batch's transaction also advances the job's cursor, so a worker that
  dies is replaced and resumes after the last committed batch, and a failed batch keeps the earlier ones.
- **Importer-owned.** `ownerId` and `orgId` are not mappable (the mapping schema is strict), and every record is owned by
  the uploader, whatever the role. A job is visible only to its uploader.
- **Export is streamed.** `backend/src/services/importService.js::streamExport` writes a byte order mark and the header, then one line per
  record from a cursor, scoped to the org, optionally `ownerId=me|<id>`, and refuses over 50 000 rows with 413
  `EXPORT_TOO_LARGE` before it starts. It is audit-logged as one bulk entry.
- **Formula escape.** `backend/src/utils/csv.js::escapeCell` prefixes a text cell that starts with `=`, `+`, `-`, `@`,
  tab or carriage return with an apostrophe. Numbers are not touched.
- The permissions are the CRM's: importing needs `crm:write`, exporting `crm:read`.

## Alternatives rejected

- **Import inside the request.** A 10 000-row file holds a request open for minutes and dies with the process.
- **One transaction for the file.** One bad row, or one slow file, loses or blocks everything; Mongo also caps a
  transaction's size and time.
- **Let the file carry an owner column.** A member could create records owned by someone else; the CRM's ownership rule
  forbids it for typed records ([CLAUDE.md](../../CLAUDE.md#ownership-policy-own-records-only)).
- **Build the export in memory.** 50 000 rows is fine, 500 000 is not.
- **Strip the leading character instead of escaping.** It changes the data; the apostrophe is the OWASP-recommended form.

## Consequences

- A partly failed import leaves the earlier batches in place; the report says how many were created, skipped and
  refused. A rerun skips what exists (dedupe).
- Escaped cells round-trip with a visible apostrophe when exported and re-imported by a spreadsheet; the importer reads
  the file as text, so the apostrophe stays in the data. Accepted: safe over pretty.
- The export holds no secrets: only fields the lead, contact and company lists already show.

## Proof

- `backend/tests/csv-import-export.test.js::"shows the first rows with per-row errors, and counts bad rows and duplicates (in the file and in the database)"`
- `backend/tests/csv-import-export.test.js::"a dry run reports everything and writes nothing"`
- `backend/tests/csv-import-export.test.js::"queues a job that a worker runs: records created, logged, announced and indexed"`
- `backend/tests/csv-import-export.test.js::"runs in batches, each one a transaction: a failure keeps earlier batches, and a rerun finishes the rest"`
- `backend/tests/csv-import-export.test.js::"a worker that dies mid-import is replaced: the next one resumes from the last committed batch"`
- `backend/tests/csv-import-export.test.js::"a file cannot set the owner or the organization: those columns are not mappable"`
- `backend/tests/csv-import-export.test.js::"defuses spreadsheet formulas in every cell"`
- `backend/tests/csv.test.js::"strips a UTF-8 byte order mark"`
