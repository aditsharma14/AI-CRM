#!/bin/sh
# Grafana has no default login here: it refuses to start without GRAFANA_ADMIN_PASSWORD of 12 or more characters
# (and never the well-known "admin"), so the dashboards are never behind a guessable password.
if [ "${#GF_SECURITY_ADMIN_PASSWORD}" -lt 12 ] || [ "$GF_SECURITY_ADMIN_PASSWORD" = "admin" ]; then
  echo "Set GRAFANA_ADMIN_PASSWORD to 12 or more characters." >&2
  exit 1
fi
exec /run.sh
