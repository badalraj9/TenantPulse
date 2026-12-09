#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BENCHMARKS="$ROOT/BENCHMARKS.md"
SUMMARY=1
UPDATE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --context)   CONTEXT_FILE="$2";   shift 2 ;;
    --java)      JAVA_FILE="$2";      shift 2 ;;
    --quickstart) QUICKSTART_FILE="$2"; shift 2 ;;
    --benchmark) BENCHMARK_FILE="$2"; shift 2 ;;
    --log)       LOG_FILE="$2";       shift 2 ;;
    --update)    UPDATE=1;            shift ;;
    --summary)   SUMMARY=1;           shift ;;
    *) printf 'unknown argument: %s\n' "$1" >&2; exit 2 ;;
  esac
done

read_file() {
  if [[ -n "${1:-}" && -f "$1" ]]; then
    cat "$1"
  fi
}

value() {
  if [[ -z "${1:-}" ]]; then
    printf 'PENDING'
  else
    printf '%s' "$1"
  fi
}

CONTEXT_TEXT="$(read_file "${CONTEXT_FILE:-}")"
JAVA_TEXT="$(read_file "${JAVA_FILE:-}")"
QUICKSTART_TEXT="$(read_file "${QUICKSTART_FILE:-}")"
BENCHMARK_TEXT="$(read_file "${BENCHMARK_FILE:-}")"
LOG_TEXT="$(read_file "${LOG_FILE:-}")"

QUICKSTART_MS="$(printf '%s\n' "$QUICKSTART_TEXT" | sed -n 's/.*PASS in \([0-9][0-9]*\) ms.*/\1/p' | tail -1 || true)"
BENCH_LINE="$(printf '%s\n' "$BENCHMARK_TEXT" | grep '^\[bench\] requests=' | tail -1 || true)"
CLIENT_LINE="$(printf '%s\n' "$BENCHMARK_TEXT" | grep '^\[bench\] client_latency_s' | tail -1 || true)"
SERVER_LINE="$(printf '%s\n' "$BENCHMARK_TEXT" | grep '^\[bench\] server_rate_limit_latency_ms' | tail -1 || true)"

REQUESTS="$(printf '%s' "$BENCH_LINE" | sed -n 's/.*requests=\([0-9][0-9]*\).*/\1/p')"
DURATION="$(printf '%s' "$BENCH_LINE" | sed -n 's/.*duration=\([0-9][0-9]*\)s.*/\1/p')"
CONCURRENCY="$(printf '%s' "$BENCH_LINE" | sed -n 's/.*concurrency=\([0-9][0-9]*\).*/\1/p')"
RPS="$(printf '%s' "$BENCH_LINE" | sed -n 's/.*throughput_rps=\([0-9][0-9.]*\).*/\1/p')"
REJECTED="$(printf '%s' "$BENCH_LINE" | sed -n 's/.*rejected_429=\([0-9][0-9]*\).*/\1/p')"
CLIENT_P50="$(printf '%s' "$CLIENT_LINE" | sed -n 's/.*p50=\([0-9][0-9.]*\) p95=.*/\1/p')"
CLIENT_P95="$(printf '%s' "$CLIENT_LINE" | sed -n 's/.*p95=\([0-9][0-9.]*\) p99=.*/\1/p')"
CLIENT_P99="$(printf '%s' "$CLIENT_LINE" | sed -n 's/.*p99=\([0-9][0-9.]*\).*/\1/p')"
SERVER_P50="$(printf '%s' "$SERVER_LINE" | sed -n 's/.*p50=\([0-9][0-9]*\) p95=.*/\1/p')"
SERVER_P95="$(printf '%s' "$SERVER_LINE" | sed -n 's/.*p95=\([0-9][0-9]*\).*/\1/p')"

CPU_MODEL="$(printf '%s\n' "$CONTEXT_TEXT" | grep -m1 'Model name' | sed 's/.*: //' || true)"
CPU_COUNT="$(printf '%s\n' "$CONTEXT_TEXT" | grep -m1 '^CPU(s):' | sed 's/.*: //' || true)"
MEM_TOTAL="$(printf '%s\n' "$CONTEXT_TEXT" | grep -m1 '^Mem:' | awk '{ print $2 }' || true)"
DOCKER_VERSION="$(printf '%s\n' "$CONTEXT_TEXT" | grep -m1 'Version:' | sed 's/.*: //' || true)"
COMPOSE_VERSION="$(printf '%s\n' "$CONTEXT_TEXT" | grep -m1 'Docker Compose version' | sed 's/.*version //' || true)"
JAVA_VERSION="$(printf '%s\n' "$JAVA_TEXT" | grep -m1 'openjdk version' || true)"

printf -v ROWS '| Requests / second | %s | scripts/benchmark.sh |\n' \
  "$(value "$RPS")"
printf -v ROWS '%s| 429 count | %s | scripts/benchmark.sh |\n' "$ROWS" \
  "$(value "$REJECTED")"
printf -v ROWS '%s| Client p50 / p95 / p99 (s) | %s / %s / %s | scripts/benchmark.sh |\n' \
  "$ROWS" "$(value "$CLIENT_P50")" "$(value "$CLIENT_P95")" "$(value "$CLIENT_P99")"
printf -v ROWS '%s| Server rate-limit p50 / p95 (ms) | %s / %s | /admin/telemetry/overview |\n' \
  "$ROWS" "$(value "$SERVER_P50")" "$(value "$SERVER_P95")"
printf -v ROWS '%s| Quickstart duration (ms) | %s | scripts/quickstart.sh |\n' \
  "$ROWS" "$(value "$QUICKSTART_MS")"
printf -v ROWS '%s| CPU / RAM / Docker / Java | %s (%s vCPU) / %s / %s / %s / %s | CI runner context |\n' \
  "$ROWS" "$(value "$CPU_MODEL")" "$(value "$CPU_COUNT")" "$(value "$MEM_TOTAL")" \
  "$(value "$DOCKER_VERSION")" "$(value "$COMPOSE_VERSION")" "$(value "$JAVA_VERSION")"
ROWS="${ROWS%$'\n'}"

if [[ "$SUMMARY" -eq 1 ]]; then
  printf '### Gate 6 measurements\n\n| Metric | Value | Source |\n| --- | --- | --- |\n%s\n' "$ROWS"
fi

if [[ "$UPDATE" -eq 1 ]]; then
  if [[ ! -f "$BENCHMARKS" ]]; then
    printf 'missing %s\n' "$BENCHMARKS" >&2
    exit 1
  fi
  tmp="$(mktemp)"
  awk -v rows="$ROWS" '
    BEGIN { in_table = 0; done = 0 }
    {
      if (!done && $0 ~ /^\| Metric \| Value \| Source \|/) {
        print
        print "| --- | --- | --- |"
        printf "%s\n", rows
        in_table = 1
        next
      }
      if (in_table && $0 ~ /^\|/) next
      if (in_table) { in_table = 0; done = 1 }
      print
    }
    END {
      if (in_table) {
        done = 1
      }
      if (!done) {
        print "results table not found in BENCHMARKS.md" > "/dev/stderr"
        exit 1
      }
    }
  ' "$BENCHMARKS" > "$tmp"
  mv "$tmp" "$BENCHMARKS"
fi
