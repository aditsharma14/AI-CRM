# Deploying to an Oracle Cloud Always Free VM

The whole stack (client, api, worker, ai, mongo, qdrant) runs in Docker Compose on one ARM VM, with Caddy in front for
HTTPS. Nothing here needs a paid service or a card for anything but Oracle's own sign-up identity check. Why this shape:
[ADR 0031](adr/0031-production-on-one-arm-vm-compose-overlay-caddy-and-secured-datastores.md). What is already proven
without the VM: [the evidence](evidence/docker/) (the overlay boots, only `127.0.0.1:8080` is published, every image builds
for arm64).

```
 internet ─443─▶ Caddy (host) ─▶ 127.0.0.1:8080 nginx (client) ─▶ api ─▶ mongo (auth + keyfile) / ai ─▶ qdrant (api key)
                  TLS, HSTS        the only published port        no port    no port: compose network only
```

## 1. The VM

- **Shape:** `VM.Standard.A1.Flex`, 4 OCPU and 24 GB (the Always Free allowance), Ubuntu 24.04 (aarch64), a 100 GB boot
  volume. Memory limits in [docker-compose.prod.yml](../docker-compose.prod.yml) add up to 17.25 GB of the 24: the
  `ollama` service (6 GB, the fallback model) and the `ai` service (4 GB, with the two Hugging Face models baked in) are
  the big ones.
- **Firewall, two layers, ports 80 and 443 only to the world.**
  1. The subnet's security list (or a network security group): ingress TCP 80 and 443 from `0.0.0.0/0`, and TCP 22
     **only from your own address**. Nothing else.
  2. Ubuntu images on Oracle also ship iptables rules that reject everything but SSH: insert accepts for 80 and 443 before
     the final reject (`sudo iptables -I INPUT 6 -p tcp --dport 80 -j ACCEPT`, the same for 443, then
     `sudo netfilter-persistent save`).
- **DNS:** an `A` record for your domain pointing at the VM's public IP, before you start Caddy (it asks Let's Encrypt for
  the certificate on first start).

## 2. Docker and Caddy

```bash
# Docker Engine + the compose plugin (Docker's own apt repository: https://docs.docker.com/engine/install/ubuntu/)
sudo usermod -aG docker "$USER"            # log out and in again
# Caddy (https://caddyserver.com/docs/install#debian-ubuntu-raspbian): the official apt repository
```

## 3. The code and the secrets

```bash
sudo mkdir -p /opt/nimbus-crm && sudo chown "$USER" /opt/nimbus-crm
git clone https://github.com/<you>/AI-CRM.git /opt/nimbus-crm && cd /opt/nimbus-crm
cp deploy/.env.production.example deploy/.env.production && chmod 600 deploy/.env.production
```

Fill every name in `deploy/.env.production` with the command in its comment (`openssl rand -hex 32` and friends). The file
is git-ignored and stays on the VM; **copy it to your password manager too**, because `WEBHOOK_SECRET_KEY` and the Mongo
passwords cannot be recovered from the running stack. `PUBLIC_ORIGIN` must be the `https://` address visitors use.

`GROQ_API_KEY` is a free key from console.groq.com (no card). Without it compose refuses to render, because the AI
service answers with Groq and falls back to Ollama on this VM when Groq is rate limited, slow or down
([ADR 0033](adr/0033-real-ai-groq-with-an-ollama-fallback-and-local-hugging-face-models.md)). The first `up` also
pulls the fallback model once (`ollama-pull`, about 2 GB), so it needs the network for that download and takes longer.
The Hugging Face models are already inside the `ai` image.

## 4. First boot

```bash
C="docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file deploy/.env.production"
$C config >/dev/null && echo "secrets ok"       # refuses, naming the variable, if any is missing
$C up -d --build --wait --wait-timeout 300      # the first build on arm64 takes a few minutes
curl -fsS http://127.0.0.1:8080/api/v1/health
```

Then Caddy: put your domain in [deploy/Caddyfile](../deploy/Caddyfile) in place of `crm.example.com`, and
`sudo cp deploy/Caddyfile /etc/caddy/Caddyfile && sudo systemctl reload caddy`.

### Indexes and backfills, in order

A **fresh database** needs only the indexes:

```bash
$C exec api node scripts/sync-indexes.js --apply
```

A database that **predates** a later change runs the scripts in the order [CLAUDE.md §6](../CLAUDE.md#6-running-locally) gives
(each is a dry run until you add `--apply`): `backfill-deal-currency` → `sync-indexes` → `backfill-orphan-deals` →
`reconcile-stage-totals` (last) → `backfill-closing-stages`, all as `$C exec api node scripts/<name>.js`.

## 5. Smoke check

```bash
node scripts/smoke.mjs https://your-domain      # or: docker run --rm --network host -v "$PWD/scripts:/s:ro" node:24-alpine node /s/smoke.mjs http://127.0.0.1:8080
```

It registers a throwaway organisation, makes a lead, converts it, runs an AI brief, refreshes and logs out. A real browser
check after that: sign in, open the dashboard, open the chat.

## 6. Backups, off the VM

The VM's disk is not a backup. [deploy/backup.sh](../deploy/backup.sh) dumps the database as the least-privilege
`nimbus_backup` user and streams it to an OCI Object Storage bucket (Always Free: 20 GB), never writing it unencrypted to
the VM. Setup is yours ([OWNER-TASKS](OWNER-TASKS.md)): create a private bucket, install the OCI CLI, and let the VM write
to it with an instance principal (a dynamic group for the instance and a policy that allows it to manage objects in that
bucket) or an API key. Put `OCI_BACKUP_BUCKET=<name>` and `OCI_CLI_AUTH=instance_principal` in `deploy/.env.production`.

```bash
deploy/backup.sh                                  # one dump now
sudo cp deploy/nimbus-backup.service deploy/nimbus-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now nimbus-backup.timer     # weekly, Sunday 02:30 UTC
```

**Restore drill: do it once now, then monthly.** It restores the newest dump into a scratch database next to the live one,
compares every collection's count, and drops the scratch database:

```bash
deploy/restore-drill.sh oci:nimbus-<timestamp>.archive.gz      # or a local file path
```

To restore for real after a loss, use the same `mongorestore` command without `--nsTo` on a fresh volume, then run
`reconcile-stage-totals.js --apply` and `sync-indexes.js --apply` ([backup.md](backup.md)). `WEBHOOK_SECRET_KEY` is not in the
dump; it comes from your password manager.

## 7. Updating, rolling back

```bash
git fetch && git checkout <commit> && $C up -d --build --wait && node scripts/smoke.mjs http://127.0.0.1:8080
git checkout <previous commit> && $C up -d --build --wait      # rollback: images rebuild from that commit
```

[deploy-ssh.yml](../.github/workflows/deploy-ssh.yml) does the same from GitHub when you add its secrets, and rolls back by
itself when the smoke fails. Data is never part of a rollback: schema changes in this project are additive, and the
backfill scripts are idempotent.

## 8. Checks that keep it honest

- `bash scripts/ci/prod-overlay-proof.sh config` (no containers) and `boot` (a throwaway stack): the CI jobs
  `prod-overlay` and `arm64` run them on every push.
- [uptime.yml](../.github/workflows/uptime.yml) probes `/api/v1/health` every 15 minutes once the repository variable
  `DEPLOY_URL` is set.
