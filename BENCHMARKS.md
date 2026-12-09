# Benchmarks — `tenantpulse`

> Results below are from the real `P6-T3` Gate 6 run in GitHub Actions
> (`ubuntu-latest`). No estimated, placeholder, or invented values are published.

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

## Results (Gate 6 — GitHub Actions `ubuntu-latest`)

| Metric | Value | Source |
| --- | --- | --- |
| Requests / second | 174.00 | scripts/benchmark.sh |
| 429 count | 0 | scripts/benchmark.sh |
| Client p50 / p95 / p99 (s) | 0.008753 / 0.017415 / 0.023449 | scripts/benchmark.sh |
| Server rate-limit p50 / p95 (ms) | 0 / 3 | /admin/telemetry/overview |
| Quickstart duration (ms) | 3835 | scripts/quickstart.sh |
| CPU / RAM / Docker / Java | AMD EPYC 9V45 96-Core Processor (4 vCPU) / 15Gi / 29.4.2 / v5.1.3 / openjdk version "21.0.13.1" 2026-11-17 LTS | CI runner context |

Interpretation: server `p50 = 0 ms` means the rate-limit decision completed in
under one millisecond — telemetry records latency as integer milliseconds, so
sub-millisecond decisions round to 0. `p95 = 3 ms` was measured on a shared
4-vCPU GitHub Actions runner over Docker bridge networking. Throughput is bounded
by the `curl`-per-request bash harness, not by the application itself.
