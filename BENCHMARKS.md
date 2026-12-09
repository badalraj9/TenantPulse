# Benchmarks — `tenantpulse`

> Results table is intentionally **pending**. Numbers are recorded only from real
> `P6-T3` / Gate 6 runs; no estimated, placeholder, or invented values are published.

## Methodology

- Stack: `docker compose up -d` (Postgres 16, Redis 7, `tenantpulse` app image).
- Seed and demo setup: `scripts/quickstart.sh` applies `scripts/seed-demo.sql`.
- Workload: `scripts/benchmark.sh` raises Tenant A's limits to avoid 429 saturation,
  flushes the demo Redis keys, then drives `POST /v1/events` with concurrent
  `curl` workers for a fixed duration.
- Client metrics: throughput (requests/second), 429 count, and p50/p95/p99 of
  `curl` `%{time_total}` for every request.
- Server metrics: `rate_limit_latency_ms` p50/p95 from
  `GET /admin/telemetry/overview`.
- Gate 2's atomicity/latency gate remains authoritative for rate-limiter overhead
  under contention (`< 2.0 ms` p95); this harness measures end-to-end conditions.

## Exact commands

```bash
docker compose up -d
./scripts/quickstart.sh
DURATION_SECONDS=5 CONCURRENCY=8 ./scripts/benchmark.sh
docker compose down -v
```

## Environment / container context

Recorded in `P6-T3` from the GitHub Actions `ubuntu-latest` runner: CPU model,
vCPU count, RAM, Docker/Compose versions, Java version, and image tags. Also note
whether the run was warm (images cached) or cold.

## Results (PENDING — real `P6-T3` measurements)

| Metric | Value | Source |
| --- | --- | --- |
| Requests / second | PENDING | `scripts/benchmark.sh` |
| 429 count | PENDING | `scripts/benchmark.sh` |
| Client p50 / p95 / p99 (s) | PENDING | `scripts/benchmark.sh` |
| Server rate-limit p50 / p95 (ms) | PENDING | `/admin/telemetry/overview` |
| Quickstart duration (ms) | PENDING | `scripts/quickstart.sh` |
| CPU / RAM / Docker / Java | PENDING | CI runner context |
