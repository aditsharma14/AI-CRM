# ADR 0031: Production on one ARM VM: a compose overlay, Caddy, and secured datastores

**Status:** Accepted · **Date:** 2026-12-19

## Context

The stack ran in Docker Compose for development and as a static demo on GitHub Pages, with no hosted backend. The next
step is a live demo that stays up and is free: Oracle Cloud's Always Free tier gives one ARM VM (4 OCPU, 24 GB). A dev
compose file is not a deployment. It publishes the api on :5000, runs Mongo and Qdrant with no credentials, falls back to
dev-only secrets (the backend refuses those in production, but only once it has crashed), and trusts one proxy hop, which is
wrong the moment a TLS proxy sits in front of nginx: every visitor would share the proxy's rate-limit bucket and login
throttle (`backend/tests/trust-proxy.test.js` shows it). An ARM VM also raises a build question the amd64 laptop never
asks: do bcrypt's native module and the Python wheels build there?

## Decision

- **One overlay, [docker-compose.prod.yml](../../docker-compose.prod.yml)**, layered on the base file. The dev override is not
  loaded, so Mongo has no host port. `NODE_ENV=production`; every secret is `${VAR:?}`, so compose refuses to render without
  any one of the ten (and names it) instead of starting with a default. `api` publishes nothing (`!reset []`), `client`
  publishes only `127.0.0.1:8080` (`!override`), every long-running service gets `restart: unless-stopped`, a json-file log cap
  and a memory limit.
- **Caddy on the host, not in compose**, proxies to `127.0.0.1:8080` and terminates TLS ([deploy/Caddyfile](../../deploy/Caddyfile)):
  automatic certificates, HSTS and security headers, and `flush_interval -1` on `/api/v1/ai/chat` so server-sent events are
  not buffered. The chain is Caddy → nginx → api, so `TRUST_PROXY=2`: Caddy overwrites any `X-Forwarded-For` a visitor sent,
  nginx appends Caddy's address, and Express takes the address two hops in. The Caddyfile never sets `trusted_proxies`,
  which would let a visitor keep their own header.
- **MongoDB with authentication and a keyfile** (a replica set with auth needs one). The key arrives in the environment, is
  written to a mode-400 file the `mongodb` user owns, and never enters an image or the repo. [deploy/mongo-init.js](../../deploy/mongo-init.js)
  runs once on an empty volume and creates `nimbus_app` (readWrite on `nimbus-crm` only: it lists one database, cannot read
  users, create users or write elsewhere) and `nimbus_backup` (the `backup` role). The api and worker connect as `nimbus_app`.
- **Qdrant behind an API key**, and not as root. `QDRANT_API_KEY` is sent as the `api-key` header on every call
  (`AI/app/rag/store.py::Store`), and `AI/app/config.py::Settings` refuses `APP_ENV=production` without a Qdrant URL and key. The
  upstream image runs as root; a one-shot `qdrant-init` chowns the volume, then Qdrant runs as uid 10002 with its marker file
  and snapshots inside the volume.
- **Backups leave the VM.** [deploy/backup.sh](../../deploy/backup.sh) streams a gzipped archive, taken as `nimbus_backup`, to an OCI
  Object Storage bucket (Always Free), and [deploy/restore-drill.sh](../../deploy/restore-drill.sh) restores it into a scratch
  database and compares collection counts. The credential comes from the VM's instance principal or the owner's CLI
  configuration, never the repo.
- **Proofs run in CI**, not only by hand: `scripts/ci/prod-overlay-proof.sh` (`config` and `boot`) and an `arm64` job that builds
  every image under QEMU and loads bcrypt and the Python wheels. An optional deploy workflow and an uptime probe skip
  cleanly while their secrets are unset.

## Alternatives rejected

- **Caddy as a compose service.** It would need to publish 80 and 443 from a container and reach nginx by name; the host
  install keeps the published surface to one loopback port that a test can assert.
- **Docker secrets or a vault.** Compose file-based secrets add files to manage on one VM for no gain over a `chmod 600` env
  file the owner already keeps in a password manager; the `${VAR:?}` form gives the fail-fast behaviour that matters.
- **Atlas M0 or a managed Mongo.** No backups, no keyfile choices, and the free tier's limits shape the data model; a VM we
  control also hosts Qdrant and Ollama in the same compose network.
- **Mongo root for the app.** One compromised api process would then own every database and could create users.
- **Trusting `TRUST_PROXY=1` behind Caddy.** The api would see Caddy's address for everyone: the first visitor to hit the
  limit locks out all of them.
- **Qdrant as root "because it is upstream's default".** Every other container runs unprivileged and the CI check
  asserts it; one root exception is exactly what such a check exists to prevent.

## Consequences

- The VM is a single point of failure and a single region. The RPO is the backup interval (weekly by default) and the RTO is
  a rebuild plus a restore ([backup.md](../backup.md)); this is a demo, not an SLA ([slo.md](../slo.md)).
- Secrets live in one file on the VM (and the owner's password manager). Losing `WEBHOOK_SECRET_KEY` invalidates every
  sealed webhook secret; it is not in the dump.
- The overlay's memory limits add up to 11.25 GB, leaving room for the real-AI services of the next phase.
- `qdrant-init` is the one root container, for seconds, and exits.
- Three CI jobs gain minutes (`prod-overlay`, two arm64 builds under QEMU). They are not required checks until they have
  been green for a while ([OWNER-TASKS](../OWNER-TASKS.md)).
- Measured here ([docs/evidence/docker/](../evidence/docker/)): arm64 builds took 100 s (backend), 249 s (ai) and 154 s
  (frontend) under QEMU on the author's machine; arm64 images are within 6% of the amd64 size.

## Proof

- Overlay renders only with every secret, publishes only `127.0.0.1:8080`, and boots with Mongo and Qdrant refusing
  unauthenticated clients: `scripts/ci/prod-overlay-proof.sh` (CI job `prod-overlay`; output in
  [prod-overlay-boot-proof.txt](../evidence/docker/prod-overlay-boot-proof.txt)).
- Two proxy hops give each visitor their own bucket: `backend/tests/trust-proxy.test.js::"each visitor gets their own rate-limit bucket, not Caddy’s"`;
  `backend/tests/trust-proxy.test.js::"the login throttle counts per visitor too: one visitor locked out leaves another able to try"`;
  one hop would share Caddy's: `backend/tests/trust-proxy.test.js::"with one hop trusted behind these two, every visitor would share Caddy’s bucket (why the value is 2)"`.
- The overlay and Caddyfile carry the settings the tests rely on: `backend/tests/trust-proxy.test.js::"the prod overlay sets TRUST_PROXY to exactly two hops, and the api has no published port"`;
  `backend/tests/trust-proxy.test.js::"Caddy proxies to the one loopback port and does not trust a visitor-supplied forwarding header"`.
- Production refuses an unsecured Qdrant: `AI/tests/test_qdrant_key.py::"test_production_refuses_a_qdrant_url_without_a_key"`;
  `AI/tests/test_qdrant_key.py::"test_production_refuses_the_in_process_store"`; the key travels on every call:
  `AI/tests/test_qdrant_key.py::"test_the_store_sends_the_key_on_every_call"`.
- The backup restores: [backup-restore-drill.txt](../evidence/docker/backup-restore-drill.txt) (a real dump restored into a scratch database with equal counts, and the strict mode failing once live data had grown).
