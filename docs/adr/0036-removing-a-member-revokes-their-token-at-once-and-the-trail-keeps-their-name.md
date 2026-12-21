# ADR 0036: Removing a member revokes their token at once, and the audit trail keeps their name

**Status:** Accepted · **Date:** 2026-12-21

## Context

Audit round 2 (R2-02) found that `removeMember` hard-deleted the user, but the access token is a stateless JWT, so for up to 15
minutes the removed person could still write records, export every lead with its email (`/exports`), and use the chat. After
that, every audit entry they ever made showed `userId: null`, because the populate no longer found them. Removing a departing
salesperson is the moment their access matters most, and the trail could not say who had done what.

## Decision

- **A revocation record, checked without a lookup per request.** Removal writes one `RevokedUser` row (`backend/src/models/RevokedUser.js`)
  in the removal's transaction (`backend/src/services/revocationService.js::revoke`), expiring after the access-token TTL, when
  no token signed before the removal can still be valid (a TTL index drops it). `backend/src/middleware/auth.js::auth` asks
  `isRevoked(userId)`, which answers from a set this process reloads at most every 5 seconds
  (`REVOCATION_CACHE_MS`): the cost is one small query per process per 5 seconds, not one per request. The process that
  handled the removal knows at once (`noteRevoked`, after the commit). If the database cannot be read the request goes on:
  the token is still signed and valid, and an outage must not lock everyone out.
- **The trail keeps the name by storing it.** In the same transaction, `backend/src/services/orgAdminService.js::removeMember`
  writes `userName` on every audit entry of the removed user. `backend/src/services/notificationsService.js::activityLog`
  shows that name with `removed: true` where the populate finds nobody. The users stay deleted: the email address is free to
  be invited again (it is globally unique), and no deactivated row has to be excluded from every list.
- **What window remains.** On a replica other than the one that handled the removal, up to 5 seconds. Role changes and password
  resets still wait for the token to expire (15 minutes), as documented.

## Alternatives rejected

- **A database lookup on every request.** It would close the window exactly, and cost every request a round trip, which is what the
  JWT design avoids ([ADR 0028](0028-a-shared-api-rate-limiter-counted-in-process-and-flushed-in-batches.md) made the same trade for the limiter).
- **Checking only writes, exports and the chat.** It leaves reads open for 15 minutes, and which routes count is a list that goes
  stale; one check in `auth` covers every route.
- **Keeping removed users as deactivated rows.** Attribution would survive without copying a name, but the email would stay taken
  (a removed person could not be invited again) and every member list, populate and uniqueness check would need to know about it.
- **A shorter access-token TTL.** It shrinks every window but multiplies refresh traffic for all users.

## Consequences

- Every authenticated request costs a set lookup in memory, and each process one query every 5 seconds.
- A name is copied onto old entries at removal time; entries written later by the same person cannot exist (the token is refused).
- The window for another replica is 5 seconds, listed in [security.md](../security.md#gaps) and [known-issues](../known-issues.md).

## Proof

- `backend/tests/member-removal.test.js::"a write, an export, the chat and a plain read all get 401"`: after `DELETE /org/members/:id` the old token is refused.
- `backend/tests/member-removal.test.js::"GET /notifications/activity-log still shows who did it, and that they were removed"`.
- `backend/tests/member-removal.test.js::"a revocation expires with the access token, as the record says"`.
