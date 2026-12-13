# Secret rotation

Rotate on a schedule (at least yearly), when someone with access leaves, and **immediately** after any leak. Never put a
secret in a command line, a log or a commit: set it in the deployment's environment and restart.

## `JWT_ACCESS_SECRET` (signs the 15-minute access tokens)

One secret, no overlap: **changing it signs everyone out of their access token**. The refresh cookie is not signed with
it, so a signed-in browser refreshes and gets a token under the new secret within one request: users notice nothing.

1. Generate 48+ random characters (`openssl rand -base64 48`).
2. Set the new value on **api and worker** (both verify tokens; the worker does not, but keep one value everywhere), restart.
3. It must differ from `LOGIN_THROTTLE_KEY` (the api refuses to boot otherwise in production).
4. Check: sign in, open a page, `GET /api/v1/health`.

## `LOGIN_THROTTLE_KEY` (keys the throttle's hash of the account)

Changing it makes every existing throttle counter unreachable: the counters restart from zero. That forgives anyone who was
being throttled; it does not break anything. 32+ characters, not the JWT secret. Set on every api replica at the same time
(two keys in one fleet would count separately).

## `WEBHOOK_SECRET_KEY` (seals the stored webhook signing secrets, AES-256-GCM)

This one has an overlap, because stored ciphertexts must stay readable ([ADR 0023](../adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md)):

1. Generate 64 hex characters (`openssl rand -hex 32`) and a new id (`WEBHOOK_SECRET_KEY_ID`, for example `2027a`).
2. Move the **old** key and id to `WEBHOOK_SECRET_KEY_PREVIOUS` and `WEBHOOK_SECRET_KEY_PREVIOUS_ID`; set the new ones.
   Set on api **and** worker, then restart both. Old secrets still open (by key id); new ones seal under the new key.
3. Re-seal what is stored under the old key by rotating each endpoint's secret (`POST …/rotate-secret`), or leave them:
   they keep working while `_PREVIOUS` is set.
4. When no endpoint uses the old id, remove `_PREVIOUS`.
5. **Losing both keys makes every stored secret unreadable:** each endpoint's secret must then be rotated by its owner.

## Also

`AI_INTERNAL_TOKEN` (api, worker and the AI service must agree; change all three together, in one restart, or briefs fail
with `AI_UNAVAILABLE` meanwhile) and `GRAFANA_ADMIN_PASSWORD`. Refresh tokens are random values stored hashed, not a secret
to rotate: to sign everybody out, revoke the tokens (a password reset clears a user's).
