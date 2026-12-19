#!/usr/bin/env bash
# The restore drill: proves a dump can be restored, without touching production data. Restores an archive into a SCRATCH
# database (nimbus_restore_drill) on the running mongo, compares each collection's document count with the live
# database, then drops the scratch database. Run it after the first backup and then monthly (docs/deploy.md).
#   deploy/restore-drill.sh /path/to/nimbus-….archive.gz
#   deploy/restore-drill.sh oci:nimbus-….archive.gz        (downloads it from the bucket first)
# Exit 0 only when every collection's count matches. A backup nobody has restored is a hope (docs/backup.md).
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE=${ENV_FILE:-deploy/.env.production}
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file "$ENV_FILE")
SRC=${1:?usage: restore-drill.sh <archive.gz | oci:<object name>>}
set -a; . "$ENV_FILE"; set +a
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

case "$SRC" in
  oci:*) oci os object get --bucket-name "${OCI_BACKUP_BUCKET:?set OCI_BACKUP_BUCKET}" --name "${SRC#oci:}" --file "$TMP/dump.archive.gz" >/dev/null ;;
  *) cp "$SRC" "$TMP/dump.archive.gz" ;;
esac

# As root (restore needs to write). The password is passed in the container's environment, never on a host command line;
# mongorestore reads its URI from a 0600 config file that is removed on exit, so no tool echoes it.
CFG='umask 077; cfg=$(mktemp); trap "rm -f $cfg" EXIT; printf "uri: \"mongodb://root:%s@127.0.0.1:27017/?authSource=admin&directConnection=true\"\n" "$MONGODB_PW" > "$cfg"'
MONGOSH='mongosh --quiet -u root -p "$MONGODB_PW" --authenticationDatabase admin'
drop() { "${COMPOSE[@]}" exec -T -e MONGODB_PW="$MONGO_ROOT_PASSWORD" mongo bash -c "$MONGOSH --eval 'db.getSiblingDB(\"nimbus_restore_drill\").dropDatabase()'" >/dev/null; }

echo "== restoring into nimbus_restore_drill"
drop
"${COMPOSE[@]}" exec -T -e MONGODB_PW="$MONGO_ROOT_PASSWORD" mongo bash -c \
  "$CFG; mongorestore --quiet --archive --gzip --nsFrom='nimbus-crm.*' --nsTo='nimbus_restore_drill.*' --config=\"\$cfg\"" < "$TMP/dump.archive.gz"

echo "== comparing collection counts with the live database"
# The live database may have taken writes since the dump, so by default a restored count may be LOWER than live, never
# higher, and something must have been restored. DRILL_STRICT=1 (right after a backup, app idle) demands equal counts.
CHECK='
const live = db.getSiblingDB("nimbus-crm"), drill = db.getSiblingDB("nimbus_restore_drill");
const strict = process.env.DRILL_STRICT === "1";
let restored = 0, problems = 0;
for (const { name } of live.getCollectionInfos({ type: "collection" }, { nameOnly: true })) {
  if (name.startsWith("system.")) continue;
  const a = live.getCollection(name).countDocuments({}), b = drill.getCollection(name).countDocuments({});
  restored += b;
  const bad = b > a || (strict && b !== a);
  if (bad) problems++;
  print(name.padEnd(30), "live", String(a).padStart(7), "restored", String(b).padStart(7), bad ? "  <-- MISMATCH" : "");
}
print(restored === 0 ? "RESULT: nothing was restored" : problems ? "RESULT: " + problems + " mismatch(es)" : "RESULT: ok, " + restored + " documents restored");
'
out=$("${COMPOSE[@]}" exec -T -e MONGODB_PW="$MONGO_ROOT_PASSWORD" -e DRILL_STRICT="${DRILL_STRICT:-0}" -e CHECK="$CHECK" mongo bash -c \
  "$MONGOSH --eval \"\$CHECK\"")
echo "$out"
drop
echo "$out" | grep -q "^RESULT: ok" || { echo "FAIL: the restore drill did not pass"; exit 1; }
echo "restore drill passed: the scratch database was dropped"
