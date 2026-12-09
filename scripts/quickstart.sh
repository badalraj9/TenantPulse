#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_URL="${BASE_URL:-http://localhost:8080}"
TENANT_ID="11111111-1111-1111-1111-111111111111"
EMAIL="owner@a.test"
PASSWORD="password123"
API_KEY="tp_live_ABCD1234_abcdefghijklmnopqrstuvwxyz012345"
START="$(date +%s%3N)"

log() { printf '[quickstart] %s\n' "$*"; }
fail() { printf '[quickstart] FAIL: %s\n' "$*" >&2; exit 1; }

compose_has() {
  command -v docker >/dev/null 2>&1 \
    && docker compose version >/dev/null 2>&1 \
    && docker compose ps --status=running -q "$1" 2>/dev/null | grep -q .
}

apply_seed() {
  if compose_has postgres; then
    cat "$ROOT/scripts/seed-demo.sql" \
      | docker compose exec -T postgres psql -U tenantpulse -d tenantpulse -v ON_ERROR_STOP=1
  else
    psql "postgresql://tenantpulse:tenantpulse@localhost:5432/tenantpulse" \
      -v ON_ERROR_STOP=1 -f "$ROOT/scripts/seed-demo.sql"
  fi
}

flush_redis() {
  if compose_has redis; then
    docker compose exec -T redis redis-cli FLUSHDB >/dev/null
  else
    redis-cli -h localhost -p 6379 FLUSHDB >/dev/null
  fi
}

api_event() {
  printf '{"idempotency_key":"quickstart-%s","metric_name":"api.calls","quantity":%s,"timestamp_utc":"%s"}' \
    "$1" "$2" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}

ready=0
for _ in $(seq 1 60); do
  if curl -fsS "$BASE_URL/healthz" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.1
done
[ "$ready" -eq 1 ] || fail "API did not become healthy at $BASE_URL/healthz"
log "healthz OK"

apply_seed >/dev/null
flush_redis
log "demo seed applied; Redis flushed"

TOKEN="$(curl -fsS -X POST "$BASE_URL/admin/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"tenant_id\":\"$TENANT_ID\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
  | sed -n 's/.*"token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
[ -n "$TOKEN" ] || fail "admin login did not return a token"
log "admin login OK"

RUN_ID="$(date +%s)-$$"
INGEST_CODE="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE_URL/v1/events" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -d "{\"events\":[$(api_event "$RUN_ID-1" 3),$(api_event "$RUN_ID-2" 5)]}")"
[ "$INGEST_CODE" = "200" ] || fail "event ingestion returned HTTP $INGEST_CODE"
log "event ingestion OK (200)"

saw_429=0
for i in $(seq 1 40); do
  code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE_URL/v1/events" \
    -H "Authorization: Bearer $API_KEY" \
    -H 'Content-Type: application/json' \
    -d "{\"events\":[$(api_event "$RUN_ID-burst-$i" 1)]}")"
  if [ "$code" = "429" ]; then
    saw_429=1
    break
  fi
done
[ "$saw_429" -eq 1 ] || fail "no HTTP 429 observed under a 20-token burst"
log "rate-limit 429 observed"

PERIOD="$(date -u +%Y-%m)"
INVOICE_CODE="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$BASE_URL/admin/billing/invoices/generate" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"period\":\"$PERIOD\"}")"
[ "$INVOICE_CODE" = "201" ] || [ "$INVOICE_CODE" = "409" ] \
  || fail "invoice generation returned HTTP $INVOICE_CODE"
log "invoice generation OK (HTTP $INVOICE_CODE)"

END="$(date +%s%3N)"
log "PASS in $((END - START)) ms"
