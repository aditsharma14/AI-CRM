# ADR 0023: Signed webhooks, sealed secrets, and an SSRF guard at save and at connect

**Status:** Accepted · **Date:** 2026-12-12

## Context

A webhook makes our server send an HTTP request to an address a customer typed. That is a server-side request forgery
primitive (the cloud metadata address, the database, an internal admin page), and the receiver has to be able to tell a
real delivery from a forged or replayed one. The signing secret must be stored so a database leak does not hand out the
means to forge deliveries.

## Decision

- **Signature.** Each delivery carries `X-Nimbus-Signature: t=<unix>,v1=<hex>`, an HMAC-SHA256 of `<t>.<body>`
  (`backend/src/utils/webhookCrypto.js::signatureHeader`). The timestamp is inside the signed text, so a receiver that
  follows `verifySignature` refuses anything older than 300 s: that is the replay window. During a rotation overlap the
  header holds one `v1` per live secret, and either verifies.
- **Secrets are sealed at rest.** `backend/src/utils/webhookCrypto.js::seal` encrypts with AES-256-GCM under `WEBHOOK_SECRET_KEY`, with the
  key id as authenticated data, so a ciphertext does not open under another id and a rotated key (`_PREVIOUS`) keeps
  old secrets readable. The secret is shown once, on create or rotate; afterwards only its last four characters.
  `WEBHOOK_SECRET_KEY` (64 hex characters) is **required in production** and a malformed one is refused in every
  environment (`backend/src/config/index.js::env`); development gets a fixed default so a fresh checkout runs.
- **The guard runs twice.** At save, `backend/src/utils/ssrf.js::assertPublicUrl` requires https in production, refuses
  credentials in the URL and the metadata names, resolves the host and refuses it if any address is not public. At
  connect, `backend/src/utils/ssrf.js::guardedLookup` resolves again and hands the socket only a public address (so a name that was
  public at save and private now, DNS rebinding, is refused), and `backend/src/utils/ssrf.js::assertNotPrivateLiteral` refuses a URL whose
  host is already an address, because Node does not call `lookup` for those. `classifyAddress` parses addresses with
  `node:net` and arithmetic, not regular expressions, and covers IPv4-mapped, NAT64, 6to4, unique-local, link-local,
  carrier-grade NAT, the metadata address, and the decimal, octal and hex spellings of IPv4.
- **The client is `node:https` with that lookup**, `agent: false`, a total deadline, a 64 KiB cap on the answer and no
  redirects (a 3xx is a failure, its `Location` is never followed): `backend/src/utils/webhookHttp.js::postBody`.
- `WEBHOOK_ALLOW_PRIVATE` lets a loopback receiver through in development and is refused at boot in production.
- Managing endpoints needs `integrations:manage`, which only owner and admin have.

## Alternatives rejected

- **undici with a custom dispatcher.** Would work, but adds a dependency surface and a second HTTP stack to keep honest;
  `node:https` takes the same `lookup` hook and is already in the runtime.
- **Check at save only.** DNS can change between save and send.
- **Regular expressions over address text.** Cannot be shown complete; a parser can.
- **Store the secret hashed.** The server has to sign, so it needs the secret, not a hash of it.
- **A fixed default key in production.** A leaked database would then be a leaked signing key.

## Consequences

- A receiver on a private network is not reachable from production, by design; `WEBHOOK_ALLOW_PRIVATE` is development only.
- Losing `WEBHOOK_SECRET_KEY` (and `_PREVIOUS`) makes every stored secret unreadable; rotating each endpoint's secret
  fixes it.
- A resolver that returns different addresses per query could pass the save check and fail at connect: the connect
  check is the one that counts.

## Proof

- `backend/tests/ssrf.test.js::"rejects a name that resolves to a private address, and one that resolves to a mix"`
- `backend/tests/ssrf.test.js::"refuses a name that now resolves to a private address, even if it did not when the URL was saved"`
- `backend/tests/ssrf.test.js::"refuses a literal IP host before any resolution, and the metadata name"`
- `backend/tests/webhook-relay.test.js::"a saved endpoint that points at a private address is refused when the connection is made, and nothing is sent"`
- `backend/tests/webhook-relay.test.js::"DNS rebinding: a name that was public when saved and is private now is refused"`
- `backend/tests/webhook-relay.test.js::"a 3xx is a failure and its Location is never followed"`
- `backend/tests/webhook-relay.test.js::"replay: the same signed request, replayed after the window, is refused by a receiver following the docs"`
- `backend/tests/webhook-crypto.test.js::"a ciphertext sealed for one key id does not open under another key id"`
- `backend/tests/webhooks-api.test.js::"is returned once, on create, and never again"`
- `backend/tests/config-secrets.test.js::"WEBHOOK_ALLOW_PRIVATE is refused in production and allowed in development"`
