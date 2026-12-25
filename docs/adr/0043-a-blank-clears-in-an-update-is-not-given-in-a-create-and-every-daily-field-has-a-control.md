# ADR 0043: A blank clears in an update and is "not given" in a create, and every field of the daily work has a control

**Status:** Accepted · **Date:** 2026-12-26

## Context

The forms sent `''` for an empty input and the API read `''` as "omitted" everywhere (CLAUDE.md §7.1). So a user who cleared a phone
number and saved saw the old number come back (D16). The same forms had no owner, assignee, company or contacts control, though the API
takes them (D17, D18), and an event could end before it started (D19). Email templates were editable and used by nothing (D20).

## Decision

- **A create and an update read a blank differently.** In a create schema `''` is "not given" (imports and forms rely on it:
  `backend/src/utils/validators.js::optionalOf`). In an update schema `''`, whitespace and `null` all mean "clear" for an optional field
  (`backend/src/utils/validators.js::clearable`, used by the lead, contact, company, deal and activity update schemas), and
  `backend/src/services/crudService.js::createCrudService` turns a clear into `$unset`, except for a field that has a model default: it goes back to
  that default (a deal's probability is 50 again, contact tags and deal contacts are `[]`), so a hydrated read, a lean read and a list say the same
  thing. The first version unset it, and a PATCH and a GET said 50 while the list said nothing. A required field (name, title, value, stage) and an
  owner field refuse a blank and a null: 400. The frontend `optional()` fragment keeps `''` so the form sends the clear.
- **An event cannot end before it starts**, ending at the same moment is allowed. A PATCH that sends one of the two is checked against the
  stored record in a transaction (`backend/src/services/activitiesService.js::update`, `backend/src/schemas/activities.js::endsAfterStart`), and
  the form says so in words on the end field.
- **One owner picker and one record picker** (`frontend/src/components/pickers.jsx`): a manager or above chooses the owner (or assignee) on
  leads, deals, contacts, companies, tasks and events; a member sees the name as text, as the API keeps a member's records theirs. A company
  or a contact is searched on the server as the user types, never picked from the first page. Lists show the owner. The deal form has
  company, contacts and currency, the lead form a company.
- **D20: "Email this lead"** on the lead page fills an org template with the lead's name, company, email and phone and opens the user's
  own mail app (`frontend/src/lib/mailto.js::mailtoFor`). It needs no email provider and sends nothing from the server.

## Alternatives rejected

- **A separate `PATCH` verb for clearing** (`{ clear: ['phone'] }`). Two ways to say one thing, and every client has to learn the second.
- **Reading `''` as a clear in a create too.** An import with blank cells would then write blanks over defaults (`deals.probability` has a default of 50).
- **Storing `null`.** Every reader would have to tell "never set" from "cleared"; `$unset` keeps one shape.
- **Loading the first page of companies into a `<select>`** (the old contact form). Past 100 companies the others cannot be chosen.
- **Removing the email templates.** Possible, and listed in [OWNER-TASKS](../OWNER-TASKS.md#open) as the owner's choice; the `mailto:` link was the recommended option and costs no provider.

## Consequences

- An integration that sent `''` in a PATCH to mean "leave it" now clears the field. The shape of every other request is unchanged.
- The owner and company pickers add one request each when a form opens (members, a first page of companies); both are cached.
- `mailto:` has no sent-mail record in the CRM: the user's own mail app owns that.

## Proof

- `backend/tests/clear-fields.test.js::"every read agrees on a cleared field (ADR 0043)"` (a `describe`, one test per clearable field, `deals.probability` among them) ([before: 2 failed](../evidence/plan80/clear-default-before.txt), [after](../evidence/plan80/clear-default-after.txt)); the same test runs for every clearable field
- `backend/tests/clear-fields.test.js::"a cleared field is a write like any other (D16)"` is a `describe`; its test is `backend/tests/clear-fields.test.js::"leaves its audit entry and its outbox event, and queues the search-index and score jobs"`
- `backend/tests/clear-fields.test.js::"a member who sends ownerId is still not reassigned; a manager can, but only to someone in the org"`
- `backend/tests/clear-fields.test.js::"a create with endAt before startAt is 400 and saves nothing"`
- `backend/tests/clear-fields.test.js::"a PATCH that sends only endAt is checked against the stored startAt, and only startAt against the stored endAt"` ([before: 31 of 56 failed](../evidence/plan80/d16-d19-before.txt), [after](../evidence/plan80/d16-d19-after.txt))
- `frontend/src/features/forms-d16-d19.test.jsx::"sends a cleared phone as a clear, and nothing else it did not change"`
- `frontend/src/features/forms-d16-d19.test.jsx::"creates a deal with its company, contacts and currency"`
- `frontend/src/features/leads/LeadDetailPage.test.jsx::"offers the org templates and links to a mailto: filled with the lead"`
