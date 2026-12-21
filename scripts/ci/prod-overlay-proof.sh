#!/usr/bin/env bash
# Proofs for docker-compose.prod.yml (ADR 0031), with throwaway secrets generated here (never real ones, never written
# into the repo). `config`: render only, no containers. `boot`: also start the stack and check what a visitor, a
# compromised app and an unauthenticated client can reach. Needs docker compose, jq, openssl, node.
set -euo pipefail
cd "$(dirname "$0")/../.."
MODE=${1:-config}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"; if [ "$MODE" = boot ]; then docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file "$TMP.env" down -v >/dev/null 2>&1 || true; fi; rm -f "$TMP.env"' EXIT
ENVF="$TMP.env"
VARS="PUBLIC_ORIGIN JWT_ACCESS_SECRET LOGIN_THROTTLE_KEY AI_INTERNAL_TOKEN WEBHOOK_SECRET_KEY MONGO_ROOT_PASSWORD MONGO_APP_PASSWORD MONGO_BACKUP_PASSWORD MONGO_KEYFILE QDRANT_API_KEY GROQ_API_KEY"
{
  echo "PUBLIC_ORIGIN=http://localhost:8080"
  for v in JWT_ACCESS_SECRET LOGIN_THROTTLE_KEY AI_INTERNAL_TOKEN WEBHOOK_SECRET_KEY QDRANT_API_KEY GROQ_API_KEY; do echo "$v=$(openssl rand -hex 32)"; done
  for v in MONGO_ROOT_PASSWORD MONGO_APP_PASSWORD MONGO_BACKUP_PASSWORD; do echo "$v=$(openssl rand -hex 24)"; done
  echo "MONGO_KEYFILE=$(openssl rand -base64 756 | tr -d '\n')"
  # The boot proof runs the fake provider: the smoke test sends a brief and a throwaway key would be refused by Groq.
  echo "AI_PROVIDER=fake"; echo "AI_FALLBACK_PROVIDER=none"; echo "AI_EMBEDDER=fake"; echo "RAG_RERANKER=lexical"
} > "$ENVF"
P() { docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file "$ENVF" "$@"; }
ok() { echo "ok   $*"; }
fail() { echo "FAIL $*"; exit 1; }

echo "== it refuses to render without its secrets"
if docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file /dev/null config >/dev/null 2>"$TMP/err"; then fail "rendered with no secrets at all"; fi
ok "no secrets: refused"
for v in $VARS; do
  grep -v "^$v=" "$ENVF" > "$TMP/partial.env"
  if docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file "$TMP/partial.env" config >/dev/null 2>"$TMP/err"; then fail "rendered without $v"; fi
  grep -q "$v" "$TMP/err" || fail "the refusal for a missing $v does not name it"
  ok "$v missing: refused, and named"
done

echo "== what the overlay publishes and how it runs"
P config --format json > "$TMP/rendered.json"
published=$(jq -r '[.services | to_entries[] | .key as $s | (.value.ports // [])[] | "\($s) \(.host_ip // "*"):\(.published)->\(.target)"] | join("\n")' "$TMP/rendered.json")
echo "$published"
[ "$published" = "client 127.0.0.1:8080->8080" ] || fail "expected exactly client 127.0.0.1:8080->8080 to be published"
ok "only 127.0.0.1:8080 is published"
for s in api worker; do
  [ "$(jq -r ".services.$s.environment.NODE_ENV" "$TMP/rendered.json")" = production ] || fail "$s is not NODE_ENV=production"
  [ "$(jq -r ".services.$s.environment.TRUST_PROXY" "$TMP/rendered.json")" = 2 ] || fail "$s is not TRUST_PROXY=2"
done
ok "api and worker: NODE_ENV=production, TRUST_PROXY=2"
for s in client api worker ai qdrant mongo ollama; do
  [ "$(jq -r ".services.$s.restart" "$TMP/rendered.json")" = unless-stopped ] || fail "$s has no restart: unless-stopped"
  [ "$(jq -r ".services.$s.deploy.resources.limits.memory // empty" "$TMP/rendered.json")" != "" ] || fail "$s has no memory limit"
  [ "$(jq -r ".services.$s.logging.options.\"max-size\" // empty" "$TMP/rendered.json")" != "" ] || fail "$s has no log cap"
done
ok "every long-running service: restart, memory limit, log cap"
[ "$(jq -r '.services.mongo.command | index("--keyFile") != null' "$TMP/rendered.json")" = true ] || fail "mongo has no --keyFile"
ok "mongo runs with a keyfile and auth"
for s in client api worker ai; do
  [ "$(jq -r ".services.$s.cap_drop | join(\",\")" "$TMP/rendered.json")" = ALL ] || fail "$s does not drop all capabilities"
  [ "$(jq -r ".services.$s.security_opt | join(\",\")" "$TMP/rendered.json")" = "no-new-privileges:true" ] || fail "$s lacks no-new-privileges"
  [ "$(jq -r ".services.$s.read_only" "$TMP/rendered.json")" = true ] || fail "$s root filesystem is not read-only"
done
ok "client, api, worker, ai: cap_drop ALL, no-new-privileges, read-only root"
# The defaults, as a real deployment gets them (the boot proof's fake-provider lines left out).
grep -vE '^(AI_PROVIDER|AI_FALLBACK_PROVIDER|AI_EMBEDDER|RAG_RERANKER)=' "$ENVF" > "$TMP/real.env"
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file "$TMP/real.env" config --format json > "$TMP/real.json"
for pair in AI_PROVIDER=groq AI_FALLBACK_PROVIDER=ollama AI_EMBEDDER=hf RAG_RERANKER=hf-cross-encoder; do
  [ "$(jq -r ".services.ai.environment.${pair%%=*}" "$TMP/real.json")" = "${pair#*=}" ] || fail "ai is not ${pair}"
done
ok "ai: groq, falling back to ollama, with the hf embedder and reranker"
[ "$MODE" = boot ] || { echo "config proofs passed"; exit 0; }

echo "== boot the stack"
# The services named here, plus what they depend on (ollama). `ollama-pull` (a 2 GB model download) is left out: nothing
# depends on it, and a proof of the overlay should not need that download.
P up -d --build --wait --wait-timeout 300 client api worker ai mongo qdrant >"$TMP/up.log" 2>&1 || { cat "$TMP/up.log"; fail "the stack did not come up"; }
P ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'
node scripts/smoke.mjs http://127.0.0.1:8080 | tail -3

echo "== no process runs as root (PID 1), and nothing but the client is bound on the host"
for s in client api worker ai mongo qdrant ollama; do
  uid=$(docker exec "$(P ps -q $s)" sh -c "grep '^Uid:' /proc/1/status | cut -f2")
  echo "$s: uid $uid"; [ "$uid" != 0 ] || fail "$s runs as root"
  bound=$(docker inspect -f '{{range $p,$b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}}:{{.HostPort}} {{end}}{{end}}' "$(P ps -q $s)")
  if [ "$s" = client ]; then [ "${bound% }" = "127.0.0.1:8080" ] || fail "client is bound as [$bound]"; else [ -z "${bound// /}" ] || fail "$s is bound on the host: $bound"; fi
done
ok "uids and host bindings"

echo "== mongo: auth is on, and the app user is least-privilege"
set -a; . "$ENVF"; set +a
M=$(P ps -q mongo)
out=$(docker exec "$M" mongosh --quiet --eval 'try { db.getSiblingDB("nimbus-crm").getCollectionNames(); print("READ") } catch (e) { print("REFUSED " + e.codeName) }')
[ "$out" = "REFUSED Unauthorized" ] || fail "an unauthenticated client got: $out"; ok "no credentials: Unauthorized"
out=$(docker exec "$M" mongosh --quiet -u nimbus_app -p wrong --authenticationDatabase admin --eval 'db.runCommand({ping:1})' 2>&1 || true)
case "$out" in *"uthentication failed"*) ;; *) fail "a wrong password was not refused: $out" ;; esac; ok "wrong password: refused"
out=$(docker exec "$M" mongosh --quiet -u nimbus_app -p "$MONGO_APP_PASSWORD" --authenticationDatabase admin --eval '
const r = [];
r.push(JSON.stringify(db.adminCommand({ listDatabases: 1 }).databases.map((d) => d.name)));
for (const f of [() => db.getSiblingDB("admin").system.users.find().toArray(), () => db.getSiblingDB("admin").createUser({ user: "x", pwd: "y", roles: [] }), () => db.getSiblingDB("other").t.insertOne({ a: 1 })]) { try { f(); r.push("ALLOWED") } catch (e) { r.push("refused") } }
print(r.join(" "))')
[ "$out" = '["nimbus-crm"] refused refused refused' ] || fail "the app user's reach is wrong: $out"; ok "app user: sees only nimbus-crm; cannot read users, create users or write elsewhere"

echo "== qdrant: every request needs the key"
A=$(P ps -q ai)
out=$(docker exec "$A" python -c "
import urllib.request, urllib.error, os
codes = []
for key in (None, 'wrong', os.environ['QDRANT_API_KEY']):
    r = urllib.request.Request('http://qdrant:6333/collections', headers={'api-key': key} if key else {})
    try: codes.append(urllib.request.urlopen(r).status)
    except urllib.error.HTTPError as e: codes.append(e.code)
print(*codes)")
[ "$out" = "401 401 200" ] || fail "qdrant answered [$out] for no key, a wrong key, the right key"; ok "no key 401, wrong key 401, right key 200"
echo "boot proofs passed"
