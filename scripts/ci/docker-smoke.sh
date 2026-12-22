#!/usr/bin/env bash
# Smoke test for the running compose stack (CI docker job; also runnable locally after `docker compose up -d`).
# Proves: the API is healthy, mongo is a PRIMARY replica-set member, the lead-brief workers are running, nginx
# proxies /api, and a lead conversion (which runs in a transaction) works end to end.
set -euo pipefail

API=${API:-http://localhost:5000}
CLIENT=${CLIENT:-http://localhost:8080}

echo "== every service reports healthy (each image or compose service has a HEALTHCHECK)"
for _ in $(seq 1 60); do
  unhealthy=0
  for id in $(docker compose ps -q); do
    [ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id")" = "healthy" ] || unhealthy=1
  done
  [ "$unhealthy" -eq 0 ] && break
  sleep 3
done
docker compose ps
for id in $(docker compose ps -q); do
  name=$(docker inspect -f '{{.Name}}' "$id")
  status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id")
  [ "$status" = "healthy" ] || { echo "$name is $status, expected healthy"; exit 1; }
done

echo "== no container's main process runs as root (the real uid of PID 1, not the image's USER line)"
for svc in client api worker ai mongo; do
  for id in $(docker compose ps -q "$svc"); do
    uid=$(docker exec "$id" sh -c "grep '^Uid:' /proc/1/status | cut -f2")
    echo "$svc: uid $uid"
    [ -n "$uid" ] && [ "$uid" != "0" ] || { echo "$svc runs as root (uid '$uid')"; exit 1; }
  done
done

echo "== mongo publishes no host port (docker-compose.override.yml is dev-only)"
# `docker compose port` prints "invalid IP:0" for an unpublished port, so read the bindings themselves.
published=$(docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostPort}} {{end}}{{end}}' "$(docker compose ps -q mongo)")
[ -z "${published// /}" ] || { echo "mongo is published on host port(s): $published"; exit 1; }

echo "== waiting for $API/health"
for _ in $(seq 1 60); do
  if curl -fsS "$API/health" >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS "$API/health"
echo

echo "== replica set"
state=$(docker compose exec -T mongo mongosh --quiet --eval 'rs.status().members[0].stateStr')
echo "member 0: $state"
[ "$state" = "PRIMARY" ] || { echo "expected PRIMARY"; exit 1; }

echo "== lead-brief workers (WORKERS, default 1; CI scales to 2)"
running=$(docker compose ps --status running -q worker | wc -l)
echo "running: $running"
[ "$running" -eq "${WORKERS:-1}" ] || { echo "expected ${WORKERS:-1} running worker(s)"; exit 1; }

echo "== the client sends a Content-Security-Policy, and the client and api are published on 127.0.0.1 only"
csp=$(curl -sSI "$CLIENT/" | tr -d '\r' | grep -i '^content-security-policy:' || true)
echo "$csp"
case "$csp" in *"script-src 'self';"*) ;; *) echo "the client sent no CSP with script-src 'self'"; exit 1;; esac
case "$csp" in *unsafe-eval*) echo "the CSP allows eval"; exit 1;; esac
csp_api=$(curl -sSI "$CLIENT/api/v1/nope" | tr -d '\r' | grep -ic '^content-security-policy:' || true)
[ "$csp_api" -ge 1 ] || { echo "the CSP is missing on an /api answer through nginx"; exit 1; }
for svc in client api; do
  hosts=$(docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}} {{end}}{{end}}' "$(docker compose ps -q "$svc")")
  echo "$svc is published on: $hosts"
  for h in $hosts; do [ "$h" = "127.0.0.1" ] || { echo "$svc is published on $h, not 127.0.0.1"; exit 1; }; done
done

echo "== nginx proxies /api to the API"
proxied=$(curl -sS "$CLIENT/api/v1/nope" | jq -r '.error.code')
echo "GET $CLIENT/api/v1/nope -> $proxied"
[ "$proxied" = "NOT_FOUND" ] || { echo "expected the API's NOT_FOUND envelope through nginx"; exit 1; }

echo "== nginx's own refusals are the API's envelope, /ready is the API's, the shell is not sniffed (audit N5-05, N5-09, N5-10)"
big=$(head -c 12000 /dev/zero | tr '\0' a)
refused=$(curl -sS -H "X-Big: $big" "$CLIENT/api/v1/health" | jq -r '.error.code')
[ "$refused" = "BAD_REQUEST" ] || { echo "expected the BAD_REQUEST envelope for an oversized header, got '$refused'"; exit 1; }
ready=$(curl -sS "$CLIENT/ready" | jq -r '.data.status')
[ "$ready" = "ready" ] || { echo "expected the API's readiness through nginx, got '$ready'"; exit 1; }
nosniff=$(curl -sSI "$CLIENT/" | tr -d '\r' | grep -ic '^x-content-type-options: nosniff' || true)
refpol=$(curl -sSI "$CLIENT/" | tr -d '\r' | grep -ic '^referrer-policy: no-referrer' || true)
[ "$nosniff" -ge 1 ] && [ "$refpol" -ge 1 ] || { echo "the SPA shell lacks nosniff or Referrer-Policy"; exit 1; }

json() { curl -fsS -H 'content-type: application/json' "$@"; }

echo "== register an org"
email="ci.$(date +%s).$RANDOM@smoke.test"
token=$(json -X POST "$API/api/v1/auth/register-org" \
  -d "{\"orgName\":\"Smoke Org\",\"name\":\"Smoke\",\"email\":\"$email\",\"password\":\"password123\"}" |
  jq -r '.data.accessToken')
[ -n "$token" ] && [ "$token" != "null" ] || { echo "no access token"; exit 1; }
auth=(-H "authorization: Bearer $token")

echo "== create a lead"
lead=$(json "${auth[@]}" -X POST "$API/api/v1/leads" -d '{"name":"Smoke lead"}' | jq -r '.data._id')
echo "lead $lead"

echo "== convert it (a transaction)"
response=$(curl -sS -w '\n%{http_code}' -H 'content-type: application/json' "${auth[@]}" \
  -X POST "$API/api/v1/leads/$lead/convert" -d '{}')
status=$(echo "$response" | tail -n1)
body=$(echo "$response" | sed '$d')
echo "POST /leads/$lead/convert -> $status"
[ "$status" = "201" ] || { echo "$body"; exit 1; }
deal=$(echo "$body" | jq -r '.data._id')

fromLead=$(json "${auth[@]}" "$API/api/v1/deals/$deal" | jq -r '.data.convertedFromLeadId')
leadStatus=$(json "${auth[@]}" "$API/api/v1/leads/$lead" | jq -r '.data.status')
echo "deal $deal convertedFromLeadId=$fromLead; lead status=$leadStatus"
[ "$fromLead" = "$lead" ] && [ "$leadStatus" = "converted" ] || { echo "conversion not recorded"; exit 1; }

echo "== /metrics is not reachable from outside: not through nginx, not on the api port, the internal ports are not published"
for url in "$CLIENT/metrics" "$CLIENT/api/metrics" "$API/metrics" "$API/api/v1/metrics"; do
  code=$(curl -s -o /tmp/metrics-body -w '%{http_code}' "$url")
  echo "GET $url -> $code"
  [ "$code" = "404" ] && ! grep -q http_requests_total /tmp/metrics-body || { echo "$url served something"; exit 1; }
done
for port in 9464 9465 9466; do
  if curl -s --max-time 3 -o /dev/null "http://127.0.0.1:$port/metrics"; then echo "metrics port $port is published"; exit 1; fi
done
echo "== the api's own metrics saw the smoke traffic (read inside the network)"
docker compose exec -T api node -e "fetch('http://127.0.0.1:9464/metrics').then(r=>r.text()).then(t=>{if(!/http_requests_total\{[^}]*route=\"\/api\/v1\/leads\"/.test(t)){console.error('no leads route in metrics');process.exit(1)}})"

echo "== scripts/smoke.mjs, through nginx (same origin, as a browser)"
node scripts/smoke.mjs "$CLIENT"

echo "== smoke test passed"
