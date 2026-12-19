#!/usr/bin/env bash
# Weekly (or any) dump of the production database to a place OFF the VM. Runs on the VM, from the repo directory:
#   deploy/backup.sh                 target from BACKUP_TARGET (default: oci)
#   BACKUP_TARGET=file:/some/dir deploy/backup.sh      a local folder (tests, or a mounted volume)
# oci: an OCI Object Storage bucket (Always Free: 20 GB). Needs the OCI CLI on the VM and OCI_BACKUP_BUCKET; set
#   OCI_CLI_AUTH=instance_principal to use the VM's own identity (a dynamic group + policy: docs/deploy.md), or
#   configure the CLI with an API key. No credential is ever written into this repo.
# The dump runs INSIDE the mongo container as the least-privilege nimbus_backup user (the `backup` role), streams as a
# gzipped archive and is never written unencrypted to the VM's disk when the target is oci. It holds every tenant's
# data and the sealed webhook secrets: keep the bucket private. WEBHOOK_SECRET_KEY is not in it (docs/backup.md).
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE=${ENV_FILE:-deploy/.env.production}
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file "$ENV_FILE")
TARGET=${BACKUP_TARGET:-oci}
NAME="nimbus-$(date -u +%Y%m%dT%H%M%SZ).archive.gz"

set -a; . "$ENV_FILE"; set +a
: "${MONGO_BACKUP_PASSWORD:?MONGO_BACKUP_PASSWORD is not set in $ENV_FILE}"

dump() {
  # The password reaches the container through its environment and mongodump through a 0600 config file that is removed
  # when it exits: never a command-line argument or a log line (docs/backup.md).
  "${COMPOSE[@]}" exec -T -e MONGODB_PW="$MONGO_BACKUP_PASSWORD" mongo bash -c '
    umask 077; cfg=$(mktemp); trap "rm -f $cfg" EXIT
    printf "uri: \"mongodb://nimbus_backup:%s@127.0.0.1:27017/nimbus-crm?authSource=admin&directConnection=true\"\n" "$MONGODB_PW" > "$cfg"
    mongodump --quiet --archive --gzip --config="$cfg"'
}

case "$TARGET" in
  oci)
    : "${OCI_BACKUP_BUCKET:?set OCI_BACKUP_BUCKET (the Object Storage bucket name) in $ENV_FILE}"
    command -v oci >/dev/null || { echo "the OCI CLI is not installed (docs/deploy.md)"; exit 1; }
    dump | oci os object put --bucket-name "$OCI_BACKUP_BUCKET" --name "$NAME" --file - --force >/dev/null
    echo "uploaded $NAME to bucket $OCI_BACKUP_BUCKET"
    ;;
  file:*)
    dir=${TARGET#file:}; mkdir -p "$dir"
    dump > "$dir/$NAME"
    [ -s "$dir/$NAME" ] || { echo "the dump is empty"; rm -f "$dir/$NAME"; exit 1; }
    echo "wrote $dir/$NAME ($(wc -c < "$dir/$NAME") bytes)"
    ;;
  *) echo "BACKUP_TARGET must be oci or file:<dir>"; exit 2 ;;
esac
