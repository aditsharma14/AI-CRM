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
# With the collector the services send EVERYTHING (head sampler 1) and the collector's tail sampler decides: every error, every
# trace over 500 ms and 10% of the rest (observability/otel-collector.yml). Without the collector the default is 0.1.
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

echo "== API requests become traces in Jaeger, without their query string"
# The tail sampler keeps 10% of ordinary traces, so send enough that one is kept (0.9^150 is about 1 in 7 million).
for _ in $(seq 1 150); do curl -fsS "$API/api/v1/health?q=leak.check@example.com" >/dev/null; done
jaeger() { docker compose exec -T jaeger wget -qO- "http://localhost:16686/api/traces?service=nimbus-api&limit=20"; }
has_trace() { jaeger | jq -e '.data | length > 0' >/dev/null; }
retry 90 "a nimbus-api trace is queryable in Jaeger" has_trace
traces=$(jaeger)
echo "$traces" | jq -e '[.data[].spans[].tags[] | select(.key == "http.route")] | length > 0' >/dev/null \
  || { echo "no span carries http.route"; exit 1; }
if echo "$traces" | grep -q 'leak.check'; then echo "the query string reached Jaeger"; exit 1; fi
echo "ok: http.route present, query string absent"

echo "== tail sampling keeps every error and every slow trace, and about 10% of the rest"
net=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$(docker compose ps -q otel-collector)")
probe=$(docker run --rm --network "$net" -v "$PWD/scripts/ci/tail-sampling-probe.mjs:/probe.mjs:ro" \
  --entrypoint node "$(docker compose images -q api | head -1)" /probe.mjs http://otel-collector:4318/v1/traces 400)
echo "probe: $probe"
error_id=$(echo "$probe" | jq -r .errorTraceId)
slow_id=$(echo "$probe" | jq -r .slowTraceId)
tail_traces() { docker compose exec -T jaeger wget -qO- "http://localhost:16686/api/traces?service=tail-smoke&limit=1000"; }
has_kept() { tail_traces | jq -e --arg e "$error_id" --arg s "$slow_id" '[.data[].traceID] | (index($e) != null and index($s) != null)' >/dev/null; }
retry 60 "the error trace and the slow trace were both kept" has_kept
# The error and slow traces can be kept before the ordinary ones have all been flushed (a CI run counted 5 of 400 that way),
# so count again until the number has stopped changing for three reads in a row. The bounds below are unchanged.
count_kept() { tail_traces | jq '[.data[] | select(.spans[0].operationName == "probe quick")] | length'; }
kept=$(count_kept)
same=0
for _ in $(seq 1 40); do
  sleep 1
  now=$(count_kept)
  if [ "$now" = "$kept" ]; then same=$((same + 1)); else same=0; kept=$now; fi
  [ "$same" -ge 3 ] && break
done
echo "quick traces kept: $kept of 400 (expected about 40)"
# Binomial(400, 0.1): mean 40, sd 6. The bounds are 4 sd away, so a healthy sampler fails this about 1 run in 50,000.
[ "$kept" -ge 15 ] && [ "$kept" -le 70 ] || { echo "the 10% policy kept $kept of 400"; exit 1; }
echo "ok: errors and slow traces always kept; ordinary ones sampled at about 10%"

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
