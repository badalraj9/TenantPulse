# Project Goal & Feasibility — `tenantpulse`

**Status:** Locked (Baseline for `SRS.md` and `AGENTS.md`)

---

## 1. Project Goal
Ship `tenantpulse` `v0.1.0`: a production-grade, zero-bloat Java 21 + Thin Spring Boot 3.x multi-tenant API control plane demonstrating database-enforced tenancy (PostgreSQL RLS), sub-millisecond atomic rate limiting (Redis Lua), idempotent usage metering, exact integer double-entry billing, reliable webhook delivery with DLQ, and a high-density React/TypeScript operator console.

### Definition of Done (Measurable)
1. **Single-Command Boot:** `docker compose up -d && ./scripts/quickstart.sh` runs end-to-end (seed tenant, ingest events, verify rate limits, generate invoice) in under 10 seconds.
2. **All 6 Gates Green:** Every phase's Testcontainers integration suite passes with zero mocked databases and zero skipped tests.
3. **Verified Performance:** Automated benchmark script confirms local Redis rate-limit overhead under `1.5 ms` p95 (`< 2.0 ms` under load), committed to `BENCHMARKS.md`.
4. **Cloud Demo Parity:** Identical codebase runs against NeonDB + Redis Cloud free tier using environment variables only.

### Explicit Non-Goals (Scope Guardrails)
1. **No Payment Gateways:** No Stripe/Razorpay checkout flows—ledger, pricing math, and invoice artifacts only.
2. **No Distributed Fallback Consensus:** Single-node `ConcurrentHashMap` is the accepted degraded mode during Redis outages.
3. **No Custom RBAC Builder:** Fixed 3 roles (`OWNER`, `ADMIN`, `VIEWER`) only.
4. **No Heavy Abstractions:** No Hibernate, Spring Data JPA, Spring Cloud Gateway, or headless-browser PDF rendering.

---

## 2. Feasibility Analysis

### Technical Feasibility — High
* **Stack Fit:** Java 21 virtual threads + Thin Spring Boot (`spring-boot-starter-web`, `JdbcClient`, Flyway) provides standard enterprise Java ergonomics with minimal reflection and zero ORM overhead.
* **Core Primitives:** PostgreSQL 16 RLS (`SET LOCAL`), Redis 7 Lua, `SELECT ... FOR UPDATE SKIP LOCKED`, and integer `long` fixed-point math are mature, deterministic primitives with low integration risk.
* **PDF Generation:** Use one lightweight pure-Java library (`OpenPDF` or `Apache PDFBox`)—must be approved before Phase 4.

### Cloud Free-Tier Feasibility — Medium-High (Constrained)
* **NeonDB (PostgreSQL 16):** Supports RLS, but uses PgBouncer transaction pooling and scales to zero when idle.
  * *Constraint:* Never use session-level `SET`. Always execute `SET LOCAL app.current_tenant_id = ?` inside an explicit database transaction so tenant context never leaks across pooled connections.
* **Redis Cloud Free Tier (30 MB):** Supports Lua scripts, but WAN latency (20–80 ms) exceeds local benchmark targets.
  * *Constraint:* Make Redis timeout configurable (`REDIS_TIMEOUT_MS`, default `50` local / `300` cloud). Run official `< 1.5 ms` benchmarks strictly against local Docker Compose.

### Effort & Schedule Feasibility — High
* **Total Effort:** ~25–30 engineering hours across 6 isolated phases (4–5 hours per phase).
* **Risk Control:** Sequential phase gates prevent building billing or webhooks on top of broken tenancy or ingestion.

### Top Technical Risks & Mitigations
1. **RLS Context Leak Across Pooled Connections:** Enforced via transaction-scoped `SET LOCAL` + mandatory Phase 1 Testcontainers cross-tenant leak test.
2. **Double-Counting Usage Events:** Enforced via database `UNIQUE (tenant_id, idempotency_key)` + `ON CONFLICT DO NOTHING`.
3. **Duplicate Webhook Delivery:** Claimed via `SELECT ... FOR UPDATE SKIP LOCKED` with deterministic `event_id` headers.
4. **Frontend Scope Creep:** Locked strictly to the 5 views in `SRS.md` FR-6 using plain Tailwind hairline tables. 

## 3. Test Execution Environment (CI Rule)
- Local host has NO Docker daemon. Locally, verify with `./mvnw test-compile` and pure unit tests only (`*UnitTest` / non-Docker tests).
- All Testcontainers integration gates (Gates 1–6), `docker compose up` verification, and local benchmarks run in **GitHub Actions** (`ubuntu-latest`, Docker pre-installed).
- Never skip, mock, or weaken Testcontainers gates—write them verbatim so CI executes them on push.
