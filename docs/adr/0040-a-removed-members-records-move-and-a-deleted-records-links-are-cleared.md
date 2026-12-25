# ADR 0040: A removed member's records move, and a deleted record's links are cleared

**Status:** Accepted · **Date:** 2026-12-25

## Context

Removing a member left their leads, deals, contacts, companies and tasks naming a user who no longer existed. Converting such a lead
answered 400 `INVALID_OWNER`, even for the owner, and no screen could set the owner. Deleting a company left its leads, contacts and
deals holding the dead id, and converting such a lead answered "no such company". A deleted contact stayed in its deals, and a removed
member stayed in the teams. The dashboard showed "Someone" for a removed member.

## Decision

- **A removal chooses who takes the records.** `DELETE /org/members/:id?reassignTo=<member>` (default: the person removing). In the
  removal's own transaction `ownerId` moves on leads, deals, contacts and companies, `assigneeId` on tasks, and the member leaves
  every team (`backend/src/services/ownedRecordsService.js::reassignOwned`, `backend/src/services/memberRemovalService.js::removeMember`).
  The new owner must be another member of the org, else 400 `INVALID_OWNER` and nothing changes.
- **One audit entry, no event per record.** The `member_remove` entry counts what moved ("moved 3 leads, 1 deal to Ana"). Records
  moved this way write no entry of their own, queue no outbox event and so send no webhook: 10,000 events from one removal would
  bury the receiver, and the removal's entry already says it. `updatedAt` changes, so an open edit dialog gets its stale-save conflict.
- **A note's author is a fact.** `authorId` stays; the author's name is stored on the note at removal, and the API shows
  `{ name, removed: true }` in its place (`backend/src/services/notesService.js`), as the audit trail does. The dashboard does the same.
- **The new owner is locked, not only read** (D11): `lockNewOwner` and `crudService`'s `assertOwnerInOrg` write the user's row, so
  assigning a record to someone while they are removed conflicts with the removal and one of them retries and sees the other.
- **A delete clears what pointed at it** in its own transaction (`backend/src/services/referenceCleanupService.js::unlinkReferences`,
  called by `dependentsService.removeDependents`): a company's leads, contacts and deals lose `companyId`; a contact leaves its deals'
  `contactIds`; a deleted deal clears the lead's `convertedToDealId`, a deleted lead clears the deal's `convertedFromLeadId`.
- **The screens say what will happen.** The removal dialog shows the member's counts (`GET /org/members/:id/records`) and a choice of
  who gets them; the company and contact delete dialogs say how many records they will unlink (`GET /companies/:id/links`).
- **Existing data** is repaired by `backend/scripts/backfill-dangling-references.js` (dry run by default, `--apply`, idempotent).

## The table: every stored reference against what removes its target

Each cell is a test (`backend/tests/reference-table.test.js`); a reference added to `backend/scripts/audit-references.js` without a row
fails its completeness test.

| Reference | Target | When it goes | What happens |
|---|---|---|---|
| `leads.ownerId`, `deals.ownerId`, `contacts.ownerId`, `companies.ownerId`, `activities.assigneeId` | user | member removed | **moved** to the chosen member |
| `organizations.teams.memberIds` | user | member removed | **pulled** |
| `notes.authorId` | user | member removed | **kept**; the name is stored on the note |
| `logs.userId` | user | member removed | **kept**; the name is stored on the entries (ADR 0036) |
| `leads.companyId`, `contacts.companyId`, `deals.companyId` | company | company deleted | **cleared** |
| `deals.contactIds` | contact | contact deleted | **pulled** |
| `leads.convertedToDealId` | deal | deal deleted | **cleared** |
| `deals.convertedFromLeadId` | lead | lead deleted | **cleared** |
| `notes.entityId`, `activities.linkedTo.entityId` | any parent | parent deleted | **removed** with it (audit R2-01) |
| `logs.entityId` | any record | record deleted | **kept**: history |
| `organizations.ownerId` | user | (the owner cannot be removed) | nothing can break it |

## The overlap column: a save that runs while the delete or the removal commits

A read in a Mongo transaction does not conflict with a write elsewhere, so a save that only *reads* its references or its owner can
commit after the delete that should have stopped it. Every save below therefore *writes* the row it depends on (`lock: true` in
`backend/src/policies/references.js::assertReferencesInOrg`, the user row in `backend/src/services/crudService.js`), so one of the two
retries and sees the other. Each row has a test that holds the save inside its transaction (at its audit-entry write), runs the delete
or the removal to completion pressure, then lets the save go on, so the order is the same on every run
(`backend/tests/overlap.test.js`). The last test runs the same pairs 45 rounds in a random order.

| Save | Against | Result when they overlap | Proof (`backend/tests/overlap.test.js`) |
|---|---|---|---|
| lead create, lead `companyId` edit, lead convert | company delete | the save is refused (400) or its link is cleared; never a dead link | `"a lead is created"`, `"a lead is moved to the company"`, `"a lead is converted"` |
| deal create, deal `companyId` / `contactIds` edit | company or contact delete | the same | `"a deal is created for a company"`, `"a deal is created with a contact"`, `"a deal is given a contact"`, `"a deal is given a company"` |
| contact create, contact `companyId` edit | company delete | the same | `"a contact is created at a company"`, `"a contact is moved to a company"` |
| create of a lead, deal, contact, company or task by the member | that member's removal | refused (401); nothing is owned by the removed member | `"creates a leads"`, `"creates a deals"`, `"creates a contacts"`, `"creates a companies"`, `"creates a activities"` |
| a note by the member | that member's removal | refused, or kept with the author's name | `"writes a note"` |
| the member converts their lead | their removal | refused, or the deal moves with the rest | `"converts a lead of their own"` |
| a team edit that names a member | that member's removal | the team does not keep them | `"an admin is added to a team"` |
| an import batch run for the member | their removal | the job stops at the batch that overlaps; finished batches belong to the new owner | `"stops at the batch that overlaps"` |
| an admin assigns a record to a member | that member's removal | one retries (D11) | `backend/tests/member-records.test.js::"never ends with a record owned by someone who is gone"` |

What this proves, and what it does not: the `"a lead is created"` row passes with the lock removed too (the save is refused with 400 either way, from a conflict on another row it writes), so only the random rounds guard that one. the deterministic rows prove the order *save held, delete second*. The other order (the delete
commits first) is the sequential case the earlier tests cover. The 45 random rounds mix three saves with the company delete, the contact
delete and the removal at once; they found nothing, which is evidence and not a proof for other interleavings. An agent's confirmed write
goes through the same services (`create_note`, `create_activity`, `move_deal_stage`), so it takes the same locks, and `backend/tests/agent-overlap.test.js` holds a confirm against a delete of its record and against the removal of its confirmer: no orphan, no removed owner. Those rows also pass with the note's own lock switched off (the delete conflicts with the confirm through another write), so they prove the outcome, and the lock itself is proven by `overlap.test.js`.

The locks serialise writes on one user row and one company row. Measured (`backend/tests/lock-cost.test.js`,
[evidence](../evidence/plan80/lock-cost-after.txt)): 20 parallel lead creates by one owner went from p95 413 ms to 1,017 ms, by one member from
163 ms to 569 ms, and 20 leads on one company from 132 ms to 437 ms; none failed or was lost. At 100 parallel (no "before" measured) p95 is
about 3 s, all saved. One user does not save 100 records in the same instant by hand; an import writes one batch in one transaction, not in
parallel. If a bulk API client ever does, the design to look at is a per-user "standing" counter bumped only by removal and demotion and
read with a lock mode that Mongo does not offer today; until then the cost is accepted.

## Alternatives rejected

- **Leaving the records with no owner.** Every ownership rule, the conversion and the matrix tests assume an owner who exists.
- **Soft-deleting users.** It keeps the id valid but leaves a login-capable row and every query needing a filter; ADR 0036 chose to delete.
- **One event per moved record.** See above.
- **Refusing to delete a company that has links.** The user would have to unlink by hand on screens that cannot do it.

## Consequences

- A removal is one transaction over every owned record of the member: measured at 1.1 s for 10,000 records
  (`backend/tests/member-removal-scale.test.js`, [evidence](../evidence/plan80/member-removal-scale-time.txt)); the test fails above 10 s.
- A webhook receiver sees the member removal's audit entry but not the per-record owner changes.
- The records of a removed member go to the person who removed them unless the admin chooses otherwise.

## Proof

- `backend/tests/member-records.test.js::"to the person removing them, by default: the lead converts, nothing is left owned by a removed user"`
- `backend/tests/member-records.test.js::"never ends with a record owned by someone who is gone"`
- `backend/tests/delete-links.test.js::"unlinks its leads, contacts and deals, and the lead then converts"`
- `backend/tests/reference-table.test.js::"every reference the audit script checks has a cell, or is one nothing can break"`
- `backend/tests/backfill-dangling-references.test.js::"run again it changes nothing"`
- `backend/tests/overlap.test.js::"leave no reference to a deleted record and no record owned by a removed member"`
