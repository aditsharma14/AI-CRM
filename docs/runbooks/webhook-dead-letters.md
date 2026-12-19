# Webhook dead letters

A delivery is *dead* when it failed `WEBHOOK_MAX_ATTEMPTS` times (default 6, with exponential backoff from
`WEBHOOK_BACKOFF_BASE_MS`) or its worker died. An endpoint that fails `WEBHOOK_DISABLE_AFTER` deliveries in a row (default
10) is **switched off** and the organization gets a notification ("Webhook endpoint … was switched off"). There is no
alert on the endpoint switch-off itself: it is found from that notification, a customer, or the deliveries list. The
`WebhookDeadDeliveries` ticket alert fires when the gauge `webhook_dead_deliveries` stays above zero for 30 minutes.

## When the alert fires

1. **Find them.** Settings → Integrations → the endpoint → deliveries (`GET /api/v1/integrations/webhooks/:id/deliveries`),
   filtered to state `dead`; each row has the last status or error (`lastStatus`, `lastError`).
2. **Why.** A 4xx from the receiver: its URL, auth or signature check (it must verify `X-Nimbus-Signature` over
   `timestamp.body` and accept a timestamp within 300 s: see [ADR 0023](../adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md)).
   A timeout or connection error: the receiver is down or slow (the sender waits `WEBHOOK_TIMEOUT_MS`, 10 s). A refusal
   by the address guard ("unsafe URL"): the host resolves to a private address.
3. **Fix the receiver first,** then re-enable the endpoint (PATCH it active) and **redeliver**:
   `POST …/deliveries/:deliveryId/redeliver` (attempts start over; per-endpoint order still applies). A receiver must treat
   `id` as an idempotency key: a redelivery sends the same event.
4. **Give up on some.** `POST …/deliveries/purge-dead` deletes the dead ones for that endpoint. Otherwise they expire by themselves after 30 days.
5. **A lost secret.** Rotate it (`POST …/rotate-secret`): both signatures are sent during the overlap, so the receiver can
   switch without losing deliveries.

**Over when:** the endpoint is active, its newest deliveries are `delivered`, and no dead ones are left that anyone wants.
