# tenantpulse

Self-hostable, multi-tenant control plane for rate limiting, usage metering,
double-entry billing, and reliable webhook delivery. Java 21 + thin Spring Boot,
PostgreSQL 16 with row-level security, and Redis 7 with atomic Lua scripts.

Backend/ops status: **all verification gates 1–6 green**, `v0.1.0` ready. The React
operator console is a separate frontend workstream and is not part of this repo.

## Quickstart

```bash
docker compose up -d
./scripts/quickstart.sh
```

The script waits for `/healthz`, applies the idempotent demo seed, flushes the demo
Redis keys, logs in, ingests events, verifies an HTTP 429 under a low burst, and
generates an invoice. Measured duration in Gate 6 CI: **3835 ms**.

Demo credentials (from `scripts/seed-demo.sql`):

| Item | Value |
| --- | --- |
| Tenant A | `11111111-1111-1111-1111-111111111111` |
| Owner login | `owner@a.test` / `password123` |
| API key | `tp_live_ABCD1234_abcdefghijklmnopqrstuvwxyz012345` |

## Verification

```bash
# Local (no Docker required): unit tests + compilation of all ITs
cd backend && ./mvnw -B test-compile test       # Windows: .\mvnw.cmd -B test-compile test

# CI / full Testcontainers suite (Gates 1–6)
cd backend && ./mvnw verify
```

Gate 6 additionally builds the Docker image, starts the full stack, runs the
quickstart and benchmark, and asserts graceful shutdown from the container logs.

## Architecture

- **Tenancy/auth:** PostgreSQL RLS with `SET LOCAL app.current_tenant_id` in every
  transaction; API keys are prefix-indexed salted SHA-256 hashes; JWTs for `/admin/*`.
- **Rate limiting:** atomic Lua token bucket + monthly quota, with a circuit breaker
  and a local degraded-mode fallback. Standard `X-RateLimit-*` and `Retry-After` headers.
- **Usage:** idempotent `POST /v1/events` batches keyed by `(tenant_id, idempotency_key)`;
  virtual-thread worker rolls events into hourly/daily buckets.
- **Billing:** integer minor-unit double-entry ledger with enforced balance,
  deterministic pricing (flat/tiered/graduated/overage), JSON invoices and PDF statements.
- **Webhooks:** transactional outbox, HMAC-SHA256 signing, jittered retries over
  virtual threads, and an inspect/edit/replay DLQ.
- **Ops:** single-line NDJSON logs, tenant-scoped integer telemetry, and graceful
  `SIGTERM` draining.

Migrations: `V1` tenancy/RLS, `V2`/`V2_1` usage and rollup helpers, `V3` ledger,
`V4`/`V4_1` outbox, webhooks, DLQ and dispatcher helpers.

## API surface

- Data plane (API key + rate limit): `POST /v1/events`, `GET /v1/usage/summary`
- Control plane (JWT + RBAC): `/admin/auth/login`, `/admin/settings/api-keys`,
  `/admin/settings/limits`, `/admin/telemetry/overview`, `/admin/usage/*`,
  `/admin/billing/*`, `/admin/webhooks/endpoints`, `/admin/webhooks/dlq`
- Ops: `GET /healthz`

All errors use `{"error":{"code","message","request_id"}}`.

## Configuration

| Variable | Purpose | Compose default |
| --- | --- | --- |
| `DATABASE_URL` | Application JDBC URL | `jdbc:postgresql://postgres:5432/tenantpulse` |
| `DATABASE_USER` / `DATABASE_PASSWORD` | Non-superuser runtime role | `tenantpulse_app` / `tenantpulse` |
| `SPRING_FLYWAY_USER` / `SPRING_FLYWAY_PASSWORD` | Migration superuser (creates the role) | `tenantpulse` / `tenantpulse` |
| `REDIS_URL` | Redis endpoint | `redis://redis:6379` |
| `JWT_SECRET` | Base64 32-byte signing key | demo value |
| `WEBHOOK_ENCRYPTION_KEY` | Base64 32-byte AES-256-GCM key | demo value |
| `OUTBOX_ENABLED` / `ROLLUP_ENABLED` | Worker toggles | `true` / `true` |

Optional: `SERVER_PORT`, `JWT_TTL_SECONDS`, `REDIS_TIMEOUT_MS`,
`OUTBOX_POLL_INTERVAL_MS`, `OUTBOX_BASE_BACKOFF_MS`, `ROLLUP_INTERVAL_MS`.

## Repository layout

- `backend/` — Java 21 source, Flyway migrations, unit and Testcontainers tests
- `Dockerfile`, `.dockerignore`, `docker-compose.yml` — single-command stack
- `scripts/` — demo seed, quickstart, benchmark and benchmark recorder
- `BENCHMARKS.md` — measured Gate 6 results and methodology
- `SRS.md`, `DESIGN.md`, `GOAL_AND_FEASIBILITY.md`, `AGENTS.md` — specifications (read-only)
- `buildplan.md`, `taskLedger.md` — live status and append-only handoff record

## Benchmarks

See `BENCHMARKS.md`. Gate 6 measured 174.00 req/s with 0 429s, client
p50/p95/p99 of 0.008753/0.017415/0.023449 s, and server rate-limit p50/p95 of
0/3 ms on a shared 4-vCPU GitHub Actions runner.

## Known open spec questions

- `POST /admin/auth/login` requires `tenant_id` in the body because RLS is fail-closed.
- API-key prefix uniqueness is tenant-scoped; global uniqueness was never specified.
