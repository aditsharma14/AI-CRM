#!/usr/bin/env bash
# Starts the compose profile `observability` and proves it works end to end (CI job `observability`; needs Docker, jq, curl):
# the collector runs, one API request becomes a trace in Jaeger (and its query string never arrives), Prometheus scrapes the
# api, the worker and the ai service, the rules load, and Grafana is healthy, provisioned and behind its login.
# Expects OTEL_ENABLED=true and GRAFANA_ADMIN_PASSWORD in the environment.
set -euo pipefail

API=${API:-http://localhost:5000}
GRAFANA=${GRAFANA:-http://127.0.0.1:3000}
: "${GRAFANA_ADMIN_PASSWORD:?set GRAFANA_ADMIN_PASSWORD}"
[ "${OTEL_ENABLED:-}" = "true" ] || { echo "set OTEL_ENABLED=true"; exit 1; }
# The smoke sends one request and expects its trace: sample everything (the default is 0.1, bench/tracing.md).
export OTEL_TRACES_SAMPLER_ARG=1

# retry <seconds> <description> <command...>: runs the command until it succeeds.
retry() {
  local secs=$1 what=$2
  shift 2
  for _ in $(seq 1 "$secs"); do
    if "$@" >/dev/null 2>&1; then echo "ok: $what"; return 0; fi
    sleep 1
  done
  echo "FAILED after ${secs}s: $what"
  return 1
}

echo "== start the stack (default services plus the profile)"
docker compose --profile observability up -d --build --wait --wait-timeout 300

echo "== the collector is running"
cid=$(docker compose ps -q otel-collector)
[ -n "$cid" ] && [ "$(docker inspect -f '{{.State.Running}}' "$cid")" = "true" ] || { echo "collector not running"; exit 1; }
echo "ok: otel-collector running"

echo "== one API request becomes a trace in Jaeger, without its query string"
curl -fsS "$API/api/v1/health?q=leak.check@example.com" >/dev/null
jaeger() { docker compose exec -T jaeger wget -qO- "http://localhost:16686/api/traces?service=nimbus-api&limit=20"; }
has_trace() { jaeger | jq -e '.data | length > 0' >/dev/null; }
retry 90 "a nimbus-api trace is queryable in Jaeger" has_trace
traces=$(jaeger)
echo "$traces" | jq -e '[.data[].spans[].tags[] | select(.key == "http.route")] | length > 0' >/dev/null \
  || { echo "no span carries http.route"; exit 1; }
if echo "$traces" | grep -q 'leak.check'; then echo "the query string reached Jaeger"; exit 1; fi
echo "ok: http.route present, query string absent"

echo "== Prometheus scrapes api, worker and ai"
targets() { docker compose exec -T prometheus wget -qO- http://localhost:9090/api/v1/targets; }
all_up() {
  targets | jq -e '[.data.activeTargets[] | select(.health == "up") | .labels.job] | unique | (index("api") != null and index("worker") != null and index("ai") != null)' >/dev/null
}
retry 90 "targets api, worker and ai are up" all_up

echo "== promtool check rules, inside the prometheus container"
docker compose exec -T prometheus promtool check rules /etc/prometheus/rules.yml

echo "== Grafana is healthy, provisioned, and behind its login"
retry 60 "Grafana /api/health" bash -c "curl -fsS $GRAFANA/api/health | jq -e '.database == \"ok\"'"
code=$(curl -s -o /dev/null -w '%{http_code}' "$GRAFANA/api/dashboards/uid/nimbus-api")
echo "unauthenticated dashboard request -> $code"
[ "$code" = "401" ] || { echo "expected 401"; exit 1; }
curl -fsS -u "admin:$GRAFANA_ADMIN_PASSWORD" "$GRAFANA/api/dashboards/uid/nimbus-api" | jq -e '.dashboard.title' >/dev/null
echo "ok: provisioned dashboard readable with the login"

echo "== observability smoke passed"
