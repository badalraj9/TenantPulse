# Software Requirements Specification (SRS) — `tenantpulse`

**Version:** 1.0.0 (Locked)  
**Governance:** Strict by-the-book compliance. No schema, API contract, dependency, or behavioral rule in this document may be altered without explicit user approval.

---

## 1. System Overview & Architectural Constraints

`tenantpulse` is a self-hostable, multi-tenant API control plane providing workspace isolation, distributed rate limiting, idempotent usage metering, double-entry billing, and reliable webhook delivery.

### 1.1 Tech Stack (Locked)
* **Backend:** Java 21 + Thin Spring Boot 3.x (`spring-boot-starter-web`, `spring-boot-starter-jdbc` using `JdbcClient`, Flyway).
* **Concurrency:** Java 21 virtual threads enabled globally (`spring.threads.virtual.enabled=true`) and `Executors.newVirtualThreadPerTaskExecutor()` for background workers.
* **Zero-Bloat Ban:** Strictly NO Hibernate, NO Spring Data JPA, NO Spring Cloud Gateway, NO reflective ORM mapping. All queries use explicit SQL via `JdbcClient`.
* **Primary Database:** PostgreSQL 16 with Row-Level Security (RLS) enforced at the database layer.
* **Coordination Layer:** Redis 7 executing atomic Lua scripts, with an automatic in-memory `ConcurrentHashMap` token-bucket fallback on Redis outage.
* **Operator Console:** React + TypeScript + Tailwind CSS (high-density, tabular, hairline-grid operator interface).

### 1.2 Environment & Deployment Profiles
The exact same codebase must run unchanged across both profiles via environment variables (`DATABASE_URL`, `REDIS_URL`, `APP_ENV`):
1. **Local Reproducible Stack (`docker compose up`):** Runs `tenantpulse-api`, `tenantpulse-ui`, `postgres:16-alpine`, and `redis:7-alpine`. Used for Testcontainers, local development, < 10s quickstart, and reproducible benchmarks.
2. **Cloud Demo Stack:** Connects via TLS to NeonDB (PostgreSQL) and Redis Cloud free tier, with the API and React UI deployed to cloud hosting.

---

## 2. Functional Requirements

### FR-1: Multi-Tenant Isolation & RBAC
* **FR-1.1 Database-Enforced Tenancy:** Every tenant-scoped table MUST have PostgreSQL RLS enabled and forced (`ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`). Policies bind strictly to `current_setting('app.current_tenant_id', true)::uuid`.
* **FR-1.2 Transactional Context:** Every authenticated database transaction MUST execute `SET LOCAL app.current_tenant_id = ?` before any query. Application-level `WHERE tenant_id = ?` is defense-in-depth, never the sole isolation boundary.
* **FR-1.3 Dual Auth Planes:**
  * **Data Plane (`/v1/*`):** Authenticated via prefixed API keys (`tp_live_<8-char-prefix>_<32-byte-secret>`). Lookup routes by indexed prefix; verification compares salted SHA-256 hash in constant time. Plaintext secrets are shown once on creation and never stored.
  * **Control Plane (`/admin/*`):** Authenticated via stateless HMAC/RSA JWT issued by `POST /admin/auth/login` (Argon2/BCrypt password hashes).
* **FR-1.4 RBAC Roles:** Three fixed workspace roles:
  * `OWNER`: Full access, billing/ledger mutations, API key/secret management, role assignment.
  * `ADMIN`: API key/secret management, rate-limit config, webhook/DLQ replay, invoice generation.
  * `VIEWER`: Read-only access to telemetry, usage rollups, invoices, and webhook logs. Blocked from secrets/keys and all write endpoints (`403 Forbidden`).

### FR-2: Distributed Rate Limiter & Quota Guard
* **FR-2.1 Atomic Redis Lua Evaluation:** Every `/v1/*` request executes a single atomic Redis Lua script checking:
  1. **Burst Limit:** Token-bucket refill and consumption.
  2. **Monthly Quota:** Sliding-window / period counter against the tenant's plan ceiling.
* **FR-2.2 Performance Target:** Gateway rate-limit evaluation overhead MUST remain under `1.5 ms` p95 against local Redis (verified under concurrent load < `2.0 ms`).
* **FR-2.3 Standard Rate-Limit Headers:** Every `/v1/*` response includes `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`. Rejected requests return `429 Too Many Requests` with `Retry-After`.
* **FR-2.4 Redis Outage Fallback:** If Redis is unreachable or times out (> `50 ms`), the limiter switches automatically to a local in-memory `ConcurrentHashMap` token bucket (degraded single-node mode), sets header `X-RateLimit-Mode: degraded-local`, and emits a structured JSON warning log. Never fall back to PostgreSQL for rate limiting.

### FR-3: Idempotent Usage Ingestion & Rollups
* **FR-3.1 Synchronous Batch Endpoint:** `POST /v1/events` accepts up to `500` events per request (`metric_name`, `quantity` as `long`, `timestamp_utc`, `idempotency_key`, optional `metadata` JSONB).
* **FR-3.2 Deduplication:** Enforced via database constraint `UNIQUE (tenant_id, idempotency_key)` using `INSERT ... ON CONFLICT DO NOTHING`. Response returns exact counts: `{ "accepted": N, "duplicates": M }`.
* **FR-3.3 Immutable Rollups:** A virtual-thread background scheduler periodically aggregates raw events into immutable `usage_rollups_hourly` and `usage_rollups_daily` tables using exact `BIGINT` sums. Duplicate submissions MUST never double-count rollups.

### FR-4: Double-Entry Ledger & Billing Engine
* **FR-4.1 Fixed-Point Integer Math:** All monetary amounts, balances, and prices MUST use integer `long` (`BIGINT`) representing minor currency units (cents for `USD`, paise for `INR`). `float` and `double` are strictly forbidden in billing code.
* **FR-4.2 Per-Tenant Currency:** Each tenant workspace locks one ISO-4217 currency (`USD` or `INR`, extensible) at creation.
* **FR-4.3 Double-Entry Invariant:** Every financial mutation writes an immutable `journal_entries` record with `ledger_lines` where `SUM(debits) == SUM(credits)` inside a single ACID transaction. Corrections use reversing entries; ledger rows are never updated or deleted.
* **FR-4.4 Billing Cycle & Pricing Models:** UTC calendar-month billing periods triggered automatically or via `POST /admin/invoices/generate`. Must support deterministic calculators for:
  * **Flat:** Fixed base fee per period.
  * **Tiered / Graduated:** Unit price changes per volume bracket.
  * **Overage:** Included quota + per-unit integer rate above threshold.
* **FR-4.5 Invoice Artifacts:** Deterministic JSON invoice payload plus a lightweight downloadable PDF statement generated from the exact integer ledger snapshot.

### FR-5: Transactional Outbox Webhook Delivery & DLQ
* **FR-5.1 Transactional Outbox:** Domain events (`invoice.generated`, `quota.threshold_reached`, `quota.exceeded`) are inserted into `outbox_events` in the same PostgreSQL transaction as the state mutation.
* **FR-5.2 Virtual-Thread Dispatcher:** A dedicated virtual-thread worker pool claims pending rows via `SELECT ... FOR UPDATE SKIP LOCKED`, signs payloads with `HMAC-SHA256` (`X-TenantPulse-Signature: t=<unix>,v1=<hex>`), and delivers via `java.net.http.HttpClient` with strict timeouts.
* **FR-5.3 Retry & Backoff Policy:** Failed deliveries (non-2xx or network error) retry up to **5 times** using exponential backoff with jitter: `10s`, `30s`, `2m`, `10m`, `30m`.
* **FR-5.4 Dead-Letter Queue (DLQ):** Events exhausting all 5 retries move to `webhook_dlq` with last HTTP status, response snippet, and error reason. Control-plane APIs allow `OWNER`/`ADMIN` to inspect, mutate target/payload, and manually replay DLQ items.

### FR-6: Operator Console (React + TypeScript)
Five top-level navigation views; sensitive secrets and limits are nested inside Settings and hidden from `VIEWER`:
1. **Overview & Telemetry:** Live request throughput, p50/p95 rate-limit latency, quota burn bar, 429 hit rate, and Redis health/degraded-mode banner.
2. **Usage & Events:** Filterable raw event feed, deduplication ratio, and hourly/daily rollup tables.
3. **Billing & Ledger:** Active pricing plan summary, immutable double-entry journal viewer, invoice list, manual invoice trigger, and JSON/PDF download.
4. **Webhooks & DLQ:** Endpoint management, delivery attempt logs, and DLQ inspector with inline payload editor and one-click replay.
5. **Settings & Secrets (RBAC-Gated):**
   * **Secrets / API Keys (`OWNER`/`ADMIN` only):** Create, revoke, and view key prefixes (one-time secret copy modal). Never a standalone top-level page.
   * **Rate Limits & Quotas (`OWNER`/`ADMIN` only):** Configure burst ceiling and monthly quota thresholds.
   * **Workspace & Team (`OWNER` for role changes):** Tenant currency display, member list, and role management.

---

## 3. Core Database Schema (Flyway Migrations)

* `V1__init_tenancy_rls.sql`: `tenants (id, name, currency_code, plan_type, created_at)`, `users (id, tenant_id, email, password_hash, role)`, `api_keys (id, tenant_id, name, key_prefix, key_hash, salt, revoked_at, created_at)` + RLS policies.
* `V2__usage_events.sql`: `usage_events (id, tenant_id, idempotency_key, metric_name, quantity, occurred_at, metadata, created_at)` with `UNIQUE (tenant_id, idempotency_key)`, `usage_rollups_hourly`, `usage_rollups_daily` + RLS policies.
* `V3__billing_ledger.sql`: `accounts`, `journal_entries`, `ledger_lines (entry_id, account_id, debit_minor, credit_minor)`, `pricing_plans`, `invoices (id, tenant_id, period_start, period_end, currency_code, total_minor, status, snapshot_json)` + RLS policies.
* `V4__webhooks_outbox.sql`: `webhook_endpoints (id, tenant_id, url, signing_secret_enc, active)`, `outbox_events (id, tenant_id, event_type, payload_json, status, attempt_count, next_attempt_at)`, `webhook_dlq (id, tenant_id, outbox_event_id, endpoint_id, payload_json, last_error, failed_at)` + RLS policies.

---

## 4. API Surface Contract

All errors return a uniform JSON envelope:
`{ "error": { "code": "RATE_LIMIT_EXCEEDED", "message": "...", "request_id": "..." } }`

* **Data Plane (`/v1/*` — API Key Auth + Rate Limit):**
  * `POST /v1/events` — Batch ingest usage events (max 500).
  * `GET /v1/usage/summary` — Current period quota & rollup totals.
* **Control Plane (`/admin/*` — JWT Auth + RBAC):**
  * `POST /admin/auth/login` — Issue JWT.
  * `GET/POST/DELETE /admin/settings/api-keys` — Manage secrets (`OWNER`/`ADMIN`).
  * `GET/PUT /admin/settings/limits` — Manage burst & monthly quota (`OWNER`/`ADMIN`).
  * `GET /admin/telemetry/overview` — Throughput, latency, Redis mode.
  * `GET /admin/usage/events`, `GET /admin/usage/rollups` — Usage explorer.
  * `GET /admin/billing/ledger`, `GET /admin/billing/invoices`, `POST /admin/billing/invoices/generate`, `GET /admin/billing/invoices/{id}/pdf` — Billing & statements.
  * `GET/POST/DELETE /admin/webhooks/endpoints`, `GET /admin/webhooks/dlq`, `PUT /admin/webhooks/dlq/{id}`, `POST /admin/webhooks/dlq/{id}/replay` — Webhooks & DLQ.
* **Ops:**
  * `GET /healthz` — Liveness + Postgres/Redis status JSON.

---

## 5. Non-Functional Requirements

* **Observability:** Structured JSON logs to `stdout` by default (`timestamp`, `level`, `request_id`, `tenant_id`, `latency_ms`, `message`).
* **Graceful Shutdown:** Handle `SIGINT` and `SIGTERM` by stopping new HTTP intake, draining in-flight requests, finishing active outbox webhook attempts, and closing DB/Redis pools cleanly.
* **Quickstart:** `docker compose up -d && ./scripts/quickstart.sh` must boot, seed a demo tenant, ingest events, verify rate limiting, and generate an invoice in under `10 seconds`.
* **Benchmarks:** Automated load script (`scripts/benchmark.sh`) measuring `/v1/events` throughput and rate-limiter p50/p95/p99 overhead, committed to `BENCHMARKS.md` before `v0.1.0`.

---

## 6. Verification Gates (Phases 1–6)

1. **Phase 1 Gate:** Testcontainers test proves Tenant A gets 0 rows from Tenant B on an unfiltered `SELECT *`, and `VIEWER` gets `403` on `/admin/settings/api-keys`.
2. **Phase 2 Gate:** Concurrent load test confirms atomic Redis Lua accuracy, < `2.0 ms` routing overhead, and automatic `degraded-local` fallback when Redis container pauses.
3. **Phase 3 Gate:** Duplicate `POST /v1/events` batches return exact `accepted`/`duplicates` counts and produce zero double-counting in hourly/daily rollups.
4. **Phase 4 Gate:** Unit + parallel concurrency tests prove `SUM(debits) == SUM(credits)` with zero drift and bit-identical JSON/PDF invoice outputs.
5. **Phase 5 Gate:** Testcontainers webhook test simulates failing target -> 5 jittered retries -> DLQ entry -> payload edit -> manual replay -> `200 OK` with verified `HMAC-SHA256` signature.
6. **Phase 6 Gate:** Clean `docker compose up`, all 5 React console views functional, full Testcontainers suite green, `BENCHMARKS.md` populated. 

## 7. Test Execution Environment (CI Rule)
- Local host has NO Docker daemon. Locally, verify with `./mvnw test-compile` and pure unit tests only (`*UnitTest` / non-Docker tests).
- All Testcontainers integration gates (Gates 1–6), `docker compose up` verification, and local benchmarks run in **GitHub Actions** (`ubuntu-latest`, Docker pre-installed).
- Never skip, mock, or weaken Testcontainers gates—write them verbatim so CI executes them on push.
