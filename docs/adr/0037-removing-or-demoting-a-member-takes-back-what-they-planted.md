# ADR 0037: Removing or demoting a member removes their power at once, and what they planted

**Status:** Accepted · **Date:** 2026-12-21

## Context

[ADR 0036](0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md) refused a removed member's access
token at once. Audit rounds 3 and 4 (R3-01, N4-01) showed the person's power outlived the token in two ways. What they had
created kept working: an invite they issued still made a manager account after the removal, and a webhook they created kept
receiving every event. And a demotion still waited for the 15-minute token to expire, so a demoted admin could create webhooks,
invite and export for a quarter of an hour.

## Decision

- **Record who made it.** An invite stores `invitedBy` (`backend/src/models/Organization.js::inviteTokenSchema`) and a webhook
  endpoint `createdBy` (`backend/src/models/WebhookEndpoint.js`). `GET /org/invites` and the webhook list show them
  (`backend/src/services/inviteAdminService.js::listInvites`, `backend/src/services/webhookService.js::list`); a removed person's
  name is null. Records from before the field have none and are left as they were.
- **Take it back in the same transaction.** `backend/src/services/memberPowerService.js::takeBackPower` runs inside the removal
  or the role change: it pulls the pending invites the person issued, disables the webhooks they created (`active: false`, the
  delivery history stays), and, on removal, fails their uploaded or queued imports and rejects their pending agent proposals. A
  demotion takes back only what the new role may no longer own (`members:manage` for invites, `integrations:manage` for webhooks).
  The audit entry of the removal or role change says how many of each (`describeTaken`).
- **A demotion is as immediate as a removal.** `backend/src/services/revocationService.js::revoke` stores the new role on the
  revocation row; `isRevoked(userId, role)` refuses a token whose role claim differs from it (a removed member has no role, so
  every token). The client refreshes on the 401 and gets a token with the new role.
- **Accepting an invite re-checks the issuer.** `backend/src/services/inviteGuard.js::assertInviterStillMayInvite` refuses an
  invite whose issuer is no longer a member who may grant that role, which covers a race with the pull and any invite the pull
  missed.
- **A request already in flight is stopped too (audit N5-01).** `auth` judges the token once, from a cache, so a create
  that passed it before the removal committed could land after `takeBackPower` and stay active (56 of 60 runs in round 5,
  the URL check's DNS lookup being the window). `backend/src/services/actorStanding.js::assertActorStillMay` is now the first
  write of `backend/src/services/webhookService.js::create`, `::update` and `backend/src/services/orgAdminService.js::inviteMember`: it
  touches the actor's own user row, only while their role may do the thing (`rolesThatMay`), in the same transaction, and
  answers 401 on a miss. A removal or a role change writes the same row, so the two transactions conflict on one document, one
  retries, and sees the other. The same touch covers a stale `PATCH {active: true}` that would have switched back on an endpoint
  `takeBackPower` had just disabled.

## Alternatives rejected

- **A shorter access-token TTL for admins.** It narrows the window and never closes it, and costs refresh traffic.
- **Comparing the token's `iat` with a revocation time.** It has a one-second ambiguity around the change; comparing the role has none.
- **Checking the user with a plain read in the transaction.** A snapshot read does not conflict with a concurrent delete, so it
  would see the same stale row the request started with; only a write makes the two transactions meet.
- **Deleting a removed member's webhooks.** The owner would lose the delivery history that shows what was sent.

## Consequences

- A demoted member's open tabs get one 401 and a refresh before they continue.
- A member who is promoted again re-enables their own webhooks by hand; nothing is switched on automatically.
- Invites and webhooks from before the fields existed cannot be attributed; the invites expire within 7 days, webhooks stay until the owner reviews them ([known-issues](../known-issues.md)).

## Proof

- `backend/tests/member-power.test.js::"a removed admin's pending invite is refused and gone from the list"`.
- `backend/tests/member-power.test.js::"a removed admin's webhook is disabled, keeps its history, and gets no later event"`.
- `backend/tests/member-power.test.js::"a demoted admin is refused at once: webhook, invite and export all fail with the old token"`.
- `backend/tests/member-power.test.js::"a demoted admin's invites and webhooks are taken back, and the entry counts them"`.
- `backend/tests/member-power.test.js::"a removed member's queued import and pending proposal are cancelled"`.
- `backend/tests/member-power-race.test.js::"50 runs: nothing a removed admin sends in flight stays active or pending"`.
- `backend/tests/member-power-race.test.js::"50 runs: nothing a demoted admin sends in flight stays active or pending"` (red before the fix: [member-power-race-red.txt](../evidence/final/fixes/member-power-race-red.txt), green: [member-power-race-green.txt](../evidence/final/fixes/member-power-race-green.txt)).
