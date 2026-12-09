# ADR 0001: Tenancy by `orgId` on every query

**Status:** Accepted · **Date:** 2026-12-10

## Context

Nimbus is multi-tenant: many organizations share one MongoDB database. The worst bug a CRM can have is showing one
customer another customer's records, and a filter that one query forgets is enough to cause it.

## Decision

- **The tenant comes from the verified JWT only.** `backend/src/middleware/auth.js::auth` sets `req.user.orgId`. Body,
  query and params never supply it ([CLAUDE.md §4](../../CLAUDE.md#4-tenancy)).
- **Services take the actor and add `orgId` themselves.** `backend/src/services/crudService.js::createCrudService` adds
  `actor.orgId` to every list, get, update and delete, and sets it last on create so a body cannot override it.
  `backend/src/policies/ownership.js::sanitizeWrite` strips `orgId` from every write body as a second layer.
- **References stay in the org.** `backend/src/policies/references.js::assertReferencesInOrg` checks every stored
  reference (a lead's company, a team's members) and `backend/src/policies/references.js::scopedPopulate` scopes every
  populate.
- **Aggregations `$match` the org first** (`backend/src/services/insightsService.js::dashboardOverview`).
- **The only global lookups** are in `backend/src/services/authService.js::login` (by email) and the token lookups for
  refresh, reset and invite, where there is no org yet. Email is globally unique for that reason.
- **Every tenant model has a required, indexed `orgId`** ([CLAUDE.md §7](../../CLAUDE.md#7-coding-rules), rule 4).

## Alternatives rejected

- **A database per tenant.** Strongest isolation, but connection pools, index builds and migrations multiply by the
  number of tenants, and the zero-cost target (one small Mongo) rules it out.
- **`orgId` from a header, subdomain or body.** The client would choose its own tenant; one missing check is a breach.
  Only a signed token is trusted.
- **A Mongoose plugin that scopes every query implicitly.** Hides the filter, breaks on aggregation and raw driver calls,
  and makes the intentional global lookups awkward. Explicit scoping is greppable and each miss is testable.

## Consequences

- Every new service must take `actor` and pass `actor.orgId`; there is no safety net if a developer forgets, which is
  why the cross-org tests run against every `:id` route.
- A token without an `orgId` has no explicit guard ([known-issues](../known-issues.md)).
- Role changes take effect when the 15-minute access token expires, since the role travels in the token.

## Proof

- `backend/tests/cross-org.test.js::"org A owner: $method /$resource/:id$suffix on org B's record -> 404"`
- `backend/tests/cross-org.test.js::"org A's list never contains org B's records"`
- `backend/tests/cross-org-refs.test.js::"POST /$resource with $field from org B -> 400"`
- `backend/tests/mass-assignment.test.js::"ignores orgId on any update"`
