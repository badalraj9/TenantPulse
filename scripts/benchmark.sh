#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8080}"
EMAIL="owner@a.test"
PASSWORD="password123"
TENANT_ID="11111111-1111-1111-1111-111111111111"
API_KEY="${API_KEY:-tp_live_ABCD1234_abcdefghijklmnopqrstuvwxyz012345}"
DURATION_SECONDS="${DURATION_SECONDS:-5}"
CONCURRENCY="${CONCURRENCY:-8}"

log() { printf '[bench] %s\n' "$*"; }
fail() { printf '[bench] FAIL: %s\n' "$*" >&2; exit 1; }

compose_has() {
  command -v docker >/dev/null 2>&1 \
    && docker compose version >/dev/null 2>&1 \
    && docker compose ps --status=running -q "$1" 2>/dev/null | grep -q .
}

flush_redis() {
  if compose_has redis; then
    docker compose exec -T redis redis-cli FLUSHDB >/dev/null
  else
    redis-cli -h localhost -p 6379 FLUSHDB >/dev/null
  fi
}

TOKEN="$(curl -fsS -X POST "$BASE_URL/admin/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"tenant_id\":\"$TENANT_ID\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
  | sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
[ -n "$TOKEN" ] || fail "admin login did not return a token"

curl -fsS -X PUT "$BASE_URL/admin/settings/limits" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"burstCapacity":100000,"refillPerSec":100000,"monthlyQuota":100000000}' >/dev/null
flush_redis
log "benchmark limits applied; Redis flushed"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
DEADLINE=$(( $(date +%s) + DURATION_SECONDS ))

worker() {
  local n=0
  while [ "$(date +%s)" -lt "$DEADLINE" ]; do
    n=$((n + 1))
    printf '{"events":[{"idempotency_key":"bench-%s-%s-%s","metric_name":"api.calls","quantity":1,"timestamp_utc":"%s"}]}' \
      "$$" "$1" "$n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      | curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' \
          -X POST "$BASE_URL/v1/events" \
          -H "Authorization: Bearer $API_KEY" \
          -H 'Content-Type: application/json' \
          --data-binary @- >> "$TMP/samples"
  done
}

for i in $(seq 1 "$CONCURRENCY"); do
  worker "$i" &
done
wait

TOTAL="$(wc -l < "$TMP/samples" | tr -d ' ')"
[ "$TOTAL" -gt 0 ] || fail "no samples collected"
RPS="$(awk -v n="$TOTAL" -v d="$DURATION_SECONDS" 'BEGIN { printf "%.2f", n / d }')"
REJECTED="$(awk '$1 == 429 { n++ } END { print n + 0 }' "$TMP/samples")"

percentile() {
  awk '{ print $2 }' "$TMP/samples" | sort -n \
    | awk -v p="$1" '{ a[NR] = $1 } END {
        if (NR == 0) { print "0.000000"; exit }
        idx = int((NR - 1) * p / 100) + 1
        printf "%.6f", a[idx]
      }'
}

curl -fsS "$BASE_URL/admin/telemetry/overview" \
  -H "Authorization: Bearer $TOKEN" > "$TMP/telemetry"
SERVER_P50="$(grep -o '"p50":[0-9]*' "$TMP/telemetry" | head -1 | cut -d: -f2)"
SERVER_P95="$(grep -o '"p95":[0-9]*' "$TMP/telemetry" | head -1 | cut -d: -f2)"

log "requests=$TOTAL duration=${DURATION_SECONDS}s concurrency=$CONCURRENCY throughput_rps=$RPS rejected_429=$REJECTED"
log "client_latency_s p50=$(percentile 50) p95=$(percentile 95) p99=$(percentile 99)"
log "server_rate_limit_latency_ms p50=${SERVER_P50:-0} p95=${SERVER_P95:-0}"
