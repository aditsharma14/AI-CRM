# ADR 0010: Container hardening, a throttle key of its own, and security scans in CI

**Status:** Accepted · **Date:** 2026-12-10 · Phase 1

## Context

The stack runs from one compose file that someone may deploy as is. Four things were wrong by default: containers ran as
root, MongoDB was published on a host port, the login throttle reused the JWT secret as its HMAC key, and nothing scanned
dependencies, images or history. The model that ties each mitigation to a proof is [security.md](../security.md).

## Decision

- **Non-root, with healthchecks.** Every image runs an unprivileged user and has a `HEALTHCHECK`: API uid 1000
  ([backend/Dockerfile](../../backend/Dockerfile)), client `nginx-unprivileged` uid 101 on 8080
  ([frontend/Dockerfile](../../frontend/Dockerfile)), AI uid 10001 ([AI/Dockerfile](../../AI/Dockerfile)). npm and pip are removed
  from runtime images. The worker has no port, so its health is a heartbeat file (`scripts/worker-health.js`): it beats on
  every tick and while a job runs, and is healthy under about three polls old.
- **Mongo's host port only in a dev override.** The base [docker-compose.yml](../../docker-compose.yml) publishes none;
  [docker-compose.override.yml](../../docker-compose.override.yml) (loaded automatically in dev) binds 127.0.0.1.
- **`LOGIN_THROTTLE_KEY`** keys the throttle's account hash (`backend/src/config/index.js::env`). In production it must be
  32+ characters, not a placeholder, and not the JWT secret, or boot fails; in dev it has a default. Rotating it only resets
  15-minute counters ([ADR 0007](0007-login-throttle-in-mongodb.md)).
- **Scans.** [security.yml](../../.github/workflows/security.yml) runs CodeQL, `npm audit`, `pip-audit`, Trivy over the three
  images and gitleaks over the full history, on push, pull request and weekly. Findings are fixed, not suppressed:
  [.trivyignore](../../.trivyignore) is empty and [.gitleaks.toml](../../.gitleaks.toml) lists two reviewed test keys.

## Alternatives rejected

- **Reusing `JWT_ACCESS_SECRET` for the throttle.** One leaked secret would then break both token forging and throttle
  evasion, and rotating one would silently rotate the other.
- **Dropping capabilities and a read-only root filesystem only.** Useful, but a root process can still undo them; a
  non-root user is the base layer.
- **Publishing Mongo with a password.** Smaller risk than none, still an exposed database for no reason in a deployment.
- **Paid scanners.** Free, open-source ones cover the same ground at zero cost.

## Consequences

- The client listens on 8080, not 80. The Pages demo is a static build and is unaffected.
- The security jobs are not required checks yet; they become required after a run of clean weeks.
- Docker is not installed on the author's machine, so the image and compose changes are proven by the CI `docker` job only.

## Proof

- `backend/tests/config-secrets.test.js::"a separate 32-character key starts, and is the one the throttle uses"`
- `backend/tests/config-secrets.test.js::"never puts the key in the error"`
- `scripts/ci/docker-smoke.sh::"no container's main process runs as root"` (CI job `docker`: the real uid of PID 1 in each container, every service healthy, no Mongo host port)
- `.github/workflows/security.yml::trivy` (CI job `Security`)
