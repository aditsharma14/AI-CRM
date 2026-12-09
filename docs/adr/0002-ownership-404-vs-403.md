# ADR 0002: Ownership policy: 404 across orgs, 403 inside one

**Status:** Accepted · **Date:** 2026-12-10

## Context

A role table says whether a member may write CRM data at all. It does not say which records. Members may edit only their
own leads and deals, managers and above anyone's. And the error code must not tell a caller that a record exists in
another tenant.

## Decision

- **Which records** is a pure policy in [ownership.js](../../backend/src/policies/ownership.js), enforced in services, never
  in routes. `backend/src/policies/ownership.js::scopeFor` narrows a member's writes to `{ ownerId: me }`; managers and
  above stay org-wide. `backend/src/policies/ownership.js::sanitizeWrite` forces the owner field to the member on create
  and strips it from a member's update.
- **404 or 403 is decided after the miss.** The write is one query scoped by org and owner;
  `backend/src/policies/ownership.js::missOrForbidden` runs only when it matched nothing: a record in another org (or none)
  is 404, one in the same org owned by someone else is 403. A 404 therefore never reveals another tenant.
- **Unknown resources throw** (`backend/src/policies/ownership.js::ownerField`) so a new owned resource cannot be added
  without deciding its owner field and getting matrix tests.
- **Member management** follows the same pattern in `backend/src/policies/membership.js::memberMissOrForbidden`.
- The permission table itself is a separate layer: `backend/src/middleware/guards.js::requirePermission`.

## Alternatives rejected

- **Check ownership in the route after loading the record.** Load-then-check is a read race and puts policy where it
  cannot be unit-tested without HTTP.
- **Always 404 for "not yours".** Hides a real permission state from users who can see the record in the list; 403 is
  the honest answer inside the org.
- **Always 403.** Confirms that an id exists in another tenant.

## Consequences

- Every write path must query `{ _id, orgId, ...scopeFor(...) }` and call `missOrForbidden` on a miss.
- The UI mirrors the rule only to hide buttons (`canModifyRecord` in [constants.js](../../frontend/src/lib/constants.js));
  the backend decides.

## Proof

- `backend/tests/ownership.matrix.test.js::"$resource: $role $action on $whose record -> $status"`
- `backend/tests/ownership.matrix.test.js::"covers every role x action x ownership combination"`
- `backend/tests/ownership.unit.test.js::"throws on an unknown resource rather than silently scoping nothing"`
- `backend/tests/deal-move-race.test.js::"is still 403 for a member's move of someone else's deal, and 404 across orgs"`
