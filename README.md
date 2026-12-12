# TenantPulse

**Usage-based billing and API governance you can self-host.**

TenantPulse is a multi-tenant control plane for API products. It meters consumption,
enforces rate limits and monthly quotas, posts usage to an immutable double-entry
ledger, generates deterministic invoices, and delivers webhooks through a retrying
outbox. A React operator console gives your team live visibility into all of it.

> **Meter every request. Cap every burst. Bill every cent. Deliver every webhook.**
>
> Usage-based pricing breaks when the numbers drift. TenantPulse gives API teams one
> self-hosted control plane where every event is counted once, every limit is enforced
> atomically, every cent lands in an immutable ledger, and every webhook is either
> delivered or parked for replay — never silently dropped.

- **API:** Java 21, thin Spring Boot 3.x, explicit SQL via `JdbcClient`, Flyway
- **Data:** PostgreSQL with row-level security, Redis with atomic Lua scripts
- **Console:** React 18, TypeScript, Vite 6, Tailwind CSS 4
- **Runtime:** virtual threads throughout; one `docker compose up` for local use

## Why TenantPulse

- **Money you can actually trust.** A double-entry ledger in integer cents enforces
  `SUM(debits) == SUM(credits)` on every transaction. Invoices are reproducible from
  the data — no floating-point math touches a balance, and no spreadsheet is involved.
- **Limits that hold under contention.** Burst and monthly quota are checked in one
  atomic Lua round trip, with a circuit breaker and a local fallback so a Redis hiccup
  becomes a degraded mode, not an outage.
- **Isolation enforced by the database.** Row-level security is `FORCE`d on every
  tenant table and the tenant id is bound per transaction. A forgotten `WHERE` clause
  cannot leak one customer's rows to another.
- **Webhooks with a safety net.** Transactional outbox, HMAC-SHA256 signatures,
  jittered retries, and a DLQ you can inspect, edit and replay. A dead receiver costs
  you a queue entry, not a customer.
- **An operator console, not a log dump.** Five role-aware views turn throughput,
  rollups, invoices, keys and dead letters into something a human can act on — with
  sessions that survive a reload.
- **Yours to run.** Explicit SQL, Java 21 virtual threads, no ORM and no gateway to
  tune. One `docker compose up` and you are in business.

Version **v0.1.0**. The API and console are deployed and usable; see
[Status and limitations](#status-and-limitations).

**Live demo**
- Console — https://tenant-pulse-zeta.vercel.app
- API — https://tenantpulse-bku2.onrender.com/healthz

---

## What it does

| Subsystem | Capability |
| --- | --- |
| **Metering** | `POST /v1/events` accepts batches of up to 500 events with idempotency keyed by `(tenant_id, idempotency_key)`. A virtual-thread worker rolls raw events into immutable hourly and daily buckets. |
| **Rate limiting** | Atomic Lua scripts combine a token bucket (burst) with a sliding monthly quota. A circuit breaker and local degraded-mode fallback keep the data plane serving if Redis is unavailable. Standard `X-RateLimit-*` and `Retry-After` headers. |
| **Billing** | Integer minor-unit (cents/ticks) double-entry ledger with a `SUM(debits) == SUM(credits)` invariant. Flat, tiered, graduated and overage pricing produce deterministic JSON invoices and PDF statements. No floating-point money math anywhere. |
| **Webhooks** | Events are written to an outbox in the same transaction as the business change. A virtual-thread pool signs payloads with HMAC-SHA256, retries with jittered exponential backoff, and moves exhausted deliveries to a DLQ with inspect, edit and replay APIs. |
| **Tenancy & auth** | PostgreSQL `FORCE ROW LEVEL SECURITY` with `SET LOCAL app.current_tenant_id` in every transaction. Prefix-routed API keys are stored only as salted SHA-256 hashes; the control plane uses stateless JWTs with `OWNER` / `ADMIN` / `VIEWER` RBAC. |
| **Observability** | Structured NDJSON access logs with request/tenant correlation, tenant-scoped integer-only telemetry, and graceful `SIGTERM` draining of in-flight requests and workers. |
| **Operator console** | Five views — Overview, Usage & Events, Billing & Ledger, Webhooks & DLQ, Settings & Secrets — with role-gated actions, persistent sessions across reloads, and a collapsing navigation shell. |

---

## Architecture

```
   Browser (Vercel)                     CLI / API clients
   React + TypeScript                   API key or JWT
          │ JWT (Bearer)                       │
          ▼                                    ▼
   ┌──────────────────────────────────────────────────────┐
   │  API — Java 21 / thin Spring Boot (Render)           │
   │  CORS filter → logging → auth → RBAC → controllers   │
   │  virtual-thread rollup + outbox workers              │
   └───────────────┬──────────────────┬───────────────────┘
                   │ explicit SQL     │ Lua / TLS
                   ▼                  ▼
        PostgreSQL (Aiven)      Redis (Upstash)
        RLS · ledger            token bucket · quota
        outbox · DLQ
```

Data plane (`/v1/*`) authenticates with an API key and is rate-limited. Control plane
(`/admin/*`) authenticates with a JWT and is RBAC-gated. Every database transaction
sets the tenant context locally, so a tenant can never read another tenant's rows —
even on an unfiltered `SELECT *`.

There is no ORM, no reflective mapping, and no API gateway in the stack.

---

## Quickstart

```bash
docker compose up -d --build
./scripts/quickstart.sh
```

The stack starts PostgreSQL 16, Redis 7, the API on port **8080**, and the console on
port **3000**. The quickstart script waits for `/healthz`, applies the idempotent demo
seed, ingests events, verifies a real HTTP 429 under a low burst, and generates an
invoice. Its measured runtime in CI was **3835 ms**.

Demo credentials (`scripts/seed-demo.sql`):

| Item | Value |
| --- | --- |
| Tenant A | `11111111-1111-1111-1111-111111111111` |
| Owner login | `owner@a.test` / `password123` |
| API key | `tp_live_ABCD1234_abcdefghijklmnopqrstuvwxyz012345` |

Open http://localhost:3000, sign in with the tenant ID, email and password, then
walk through the five console views.

---

## Production deployment

| Layer | Platform | Notes |
| --- | --- | --- |
| API | Render web service | Docker image from the root `Dockerfile`; binds `$PORT`; health check `/healthz` |
| Console | Vercel | Root directory `frontend`, build `npm run build`, output `dist` |
| Database | Aiven PostgreSQL | JDBC URL must start `jdbc:postgresql://` with credentials passed separately |
| Redis | Upstash | `rediss://` TLS connection string (not the REST URL) |

The console calls the API through a build-time absolute origin,
`VITE_API_BASE_URL`. The API accepts that origin through `CORS_ALLOWED_ORIGINS`;
a filter registered at highest precedence answers `OPTIONS` preflights before JWT
auth, so preflight requests never need a bearer token.

`render.yaml` is an alternative blueprint that provisions Render-managed Postgres
and Key Value for a fully-Render demo; the deployed stack uses the managed services
above. Full step-by-step instructions are in [DEPLOYMENT.md](DEPLOYMENT.md).

**Credential split:** the application runs as the non-superuser `tenantpulse_app`
(`DATABASE_USER` / `DATABASE_PASSWORD`), while Flyway migrates as a privileged role
(`SPRING_FLYWAY_USER` / `SPRING_FLYWAY_PASSWORD`) so it can create the role and grant
privileges.

---

## API surface

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/v1/events` | API key, rate-limited | Batch usage ingestion |
| `GET` | `/v1/usage/summary` | API key, rate-limited | Current-period usage and remaining quota |
| `POST` | `/admin/auth/login` | tenant ID + email + password | Issue a JWT |
| `GET` | `/admin/telemetry/overview` | JWT | Throughput, latency, quota and Redis health |
| `GET` | `/admin/usage/events`, `/admin/usage/rollups` | JWT | Raw events and rollup buckets |
| `GET` | `/admin/billing/ledger`, `/admin/billing/invoices` | JWT | Ledger lines and invoices |
| `POST` | `/admin/billing/invoices/generate` | JWT | Generate an invoice |
| `GET` | `/admin/billing/invoices/{id}/pdf` | JWT | Download a statement |
| `GET` | `/admin/webhooks/endpoints` | JWT | List signing endpoints |
| `GET` | `/admin/webhooks/dlq` | JWT | Inspect dead-lettered deliveries |
| `PUT` | `/admin/webhooks/dlq/{id}` | JWT | Edit a failed payload |
| `POST` | `/admin/webhooks/dlq/{id}/replay` | JWT | Replay a delivery |
| `GET` | `/admin/settings/workspace`, `/admin/settings/members` | JWT | Workspace and team |
| `PUT` | `/admin/settings/members/{id}/role` | JWT, OWNER only | Change a member's role |
| `GET`, `POST`, `DELETE` | `/admin/settings/api-keys` | JWT, OWNER/ADMIN | Key management |
| `GET`, `PUT` | `/admin/settings/limits` | JWT, OWNER/ADMIN | Burst and quota ceilings |
| `GET` | `/healthz` | public | Liveness and database status |

All errors use a single envelope: `{"error":{"code","message","request_id"}}`.

---

## Configuration

| Variable | Purpose | Local default |
| --- | --- | --- |
| `DATABASE_URL` | Application JDBC URL | `jdbc:postgresql://postgres:5432/tenantpulse` |
| `DATABASE_USER` / `DATABASE_PASSWORD` | Non-superuser runtime role | `tenantpulse_app` / `tenantpulse` |
| `SPRING_FLYWAY_USER` / `SPRING_FLYWAY_PASSWORD` | Privileged migration role | `tenantpulse` / `tenantpulse` |
| `REDIS_URL` | Redis endpoint (`rediss://` in production) | `redis://redis:6379` |
| `JWT_SECRET` | Base64-encoded signing key, ≥ 32 bytes | local demo value |
| `WEBHOOK_ENCRYPTION_KEY` | Base64-encoded 32-byte AES-256-GCM key | local demo value |
| `CORS_ALLOWED_ORIGINS` | Comma-separated allowed console origins | empty (no CORS mapping) |
| `OUTBOX_ENABLED` / `ROLLUP_ENABLED` | Worker toggles | `true` / `true` |
| `VITE_API_BASE_URL` | Console build-time API origin | unset (relative paths) |
| `SERVER_PORT` / `PORT` | HTTP bind port | `8080` |

Optional tuning: `JWT_TTL_SECONDS`, `REDIS_TIMEOUT_MS`, `OUTBOX_POLL_INTERVAL_MS`,
`OUTBOX_BASE_BACKOFF_MS`, `ROLLUP_INTERVAL_MS`.

---

## Testing and verification

```bash
# Local backend unit tests — no Docker required
cd backend && ./mvnw -B test-compile test       # Windows: .\mvnw.cmd -B test-compile test

# Full backend integration gates — requires Docker
cd backend && ./mvnw verify

# Console
cd frontend && npm run typecheck && npm run build && npm test
```

Verified locally: **137 backend unit tests** (0 failures) and **59 console tests**
(9 files, 0 failures). Backend verification gates 1–6 are green in GitHub Actions,
where the Testcontainers suites, full stack smoke test and graceful-shutdown check
run on `ubuntu-latest`.

---

## Benchmarks

Measured in CI on a shared 4-vCPU `ubuntu-latest` runner with the bundled
`curl`-based harness (`scripts/benchmark.sh`):

| Metric | Result |
| --- | --- |
| Throughput | 174.00 requests/second |
| HTTP 429s | 0 |
| Client p50 / p95 / p99 | 8.8 / 17.4 / 23.4 ms |
| Server rate-limit p50 / p95 | 0 / 3 ms |
| Quickstart duration | 3835 ms |

Methodology and raw values are in [BENCHMARKS.md](BENCHMARKS.md).

---

## Repository layout

- `backend/` — Java 21 source, Flyway migrations, unit and Testcontainers tests
- `frontend/` — React/TypeScript operator console, Vite build, Vitest suite
- `Dockerfile`, `frontend/Dockerfile`, `docker-compose.yml` — containerized stack
- `scripts/` — demo seed, quickstart, benchmark and benchmark recorder
- `BENCHMARKS.md`, `DEPLOYMENT.md` — measurements and deployment guide
- `SRS.md`, `DESIGN.md`, `GOAL_AND_FEASIBILITY.md`, `AGENTS.md` — specifications
- `buildplan.md`, `taskLedger.md` — live status and append-only handoff record

---

## Status and limitations

- v0.1.0 is feature-complete for the core control plane; the console and API are deployed.
- There is **no self-service signup**. Tenants and users are provisioned with SQL
  (`scripts/seed-demo.sql` is the working example), and login requires the tenant ID
  alongside email and password.
- Local demo secrets in `docker-compose.yml` are for development only. Generate real
  32-byte base64 values for `JWT_SECRET` and `WEBHOOK_ENCRYPTION_KEY` in production
  and rotate any credential that has been shared publicly.
- `GET /healthz` reports `postgres` accurately but its `redis` field is a static
  `NOT_CONFIGURED` marker. Use `/admin/telemetry/overview` for actual Redis health.
- The console's CI job is configured; local typecheck, build and test are green.
