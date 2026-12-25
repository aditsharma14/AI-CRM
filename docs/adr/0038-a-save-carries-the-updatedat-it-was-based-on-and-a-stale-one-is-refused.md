# ADR 0038: A save carries the `updatedAt` it was based on, and a stale one is refused

**Status:** Accepted · **Date:** 2026-12-25

## Context

Two people open one lead. One changes the phone, the other changes only the status, and the second save used to erase the phone:
the edit dialogs sent every field of the form, and the write was one atomic update with no question about what the editor had
been looking at. Both got 200. The same happened on deals (a stale form renamed a deal and put its old value back).

## Decision

- **The dialog sends only what the user changed**, with the `updatedAt` it opened the record with (`frontend/src/lib/editConflict.js::changedFields`).
  A save with nothing changed sends nothing. Two edits of different fields now both survive, token or not.
- **The API takes an optional `ifUpdatedAt` on every PATCH** of a lead, contact, company, deal, activity and note
  (`backend/src/utils/validators.js::ifUpdatedAt`). `backend/src/services/crudService.js` adds it to the write's filter, so check and
  write are one atomic step; on a miss the record still exists in the caller's scope, the answer is 409 `STALE_SAVE`
  (`backend/src/utils/http.js::staleSave`) and nothing is written. For a deal's `move-stage` with `fields`, the token guards the move
  itself (`backend/src/services/dealsService.js::moveStage`); the field update that follows is of the deal the move just produced.
- **The token is `updatedAt`, not `version`.** Adding a note raises the parent's `version` (a lock, `assertReferencesInOrg`), and the
  notes panel sits inside the edit dialog, so `version` would give conflicts nobody caused. A score write leaves `updatedAt` alone.
- **The screen keeps the typed text** and shows both versions (`frontend/src/components/EditConflict.jsx`): "Keep my changes" moves
  the token to the latest `updatedAt` and the user saves again; "Use their version" loads the colleague's.
- **The token stays optional.** An API client that does not send it behaves as before.

## Alternatives rejected

- **`version` as the token.** False conflicts from notes, as above.
- **Locking a record while it is open.** Locks get stuck when a tab is closed.
- **Always requiring the token.** It would break every existing API client and the public demo's contracts for no gain to the dialogs, which always send it.

## Consequences

- A client that omits the token can still overwrite a colleague's change to the same field. The browser app never does.
- A deal save that moves the stage and a colleague's concurrent field edit report one 409 and the user chooses.
- `updatedAt` has millisecond precision, the same as the stored date, so a token compared as the exact value is safe.

## Proof

- `backend/tests/stale-save.test.js::"a note added in between gives no conflict"`
- `backend/tests/stale-save.test.js::"a score update gives no conflict"`
- `backend/tests/stale-save.test.js::"two edits of different fields without the token both survive: only the changed field is sent"`
- `frontend/src/features/leads/LeadsPage.conflict.test.jsx::"sends only the changed field and the updatedAt it saw"`
