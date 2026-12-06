# Build Plan & Live Status — `tenantpulse` (Backend & Ops)

## Current State (Update After Every Task)
- **Active Phase:** Phase 1 — Foundation, Schema & Tenancy RLS
- **Last Completed Task:** `P1-T3` (tenancy context/tx, API-key + JWT auth, RBAC, healthz, error envelope, settings API; 10 pure unit tests green)
- **Current Task:** `P1-T4` (BLOCKED — CI Gate 1 failed before test execution: Docker API 1.32 rejected, min 1.40; fix applied, awaiting re-push)
- **Blockers:** GitHub Actions `./mvnw verify` failed twice with `ExceptionInInitializerError` in both ITs — Testcontainers forced Docker API 1.32 while runner daemon requires ≥1.40. First fix (`DOCKER_API_VERSION` env) was inert; correct fix is `-Dapi.version=1.41` in the Failsafe `argLine` (backend/pom.xml). No assertion ran; no test weakened. Awaiting re-push and CI green before Phase 2.
- **Next Action for Incoming Agent:** User re-pushes; confirm Gate 1 green, then mark `P1-T4` `[x]` and start Phase 2 (`P2-T1`) only after approval.

---

## Status Legend
- `[ ]` NOT_STARTED | `[~]` IN_PROGRESS | `[x]` DONE | `[!]` BLOCKED

## Phase 1: Foundation, Schema & Tenancy RLS
- [x] `P1-T1` Scaffold `backend/` Maven project (Java 21, Thin Spring Boot, `JdbcClient`, Flyway, Testcontainers) + root `docker-compose.yml` (Postgres 16, Redis 7).
- [x] `P1-T2` Write `V1__init_tenancy_rls.sql` (`tenants`, `users`, `api_keys`, non-superuser role, `FORCE ROW LEVEL SECURITY`, `SECURITY DEFINER` key lookup).
- [x] `P1-T3` Implement `TenantContext`, `TenantTx` (`set_config(..., true)`), `ApiKeyAuthFilter`, `JwtAuthFilter`, `RbacGuard`, and `GET /healthz`.
- [!] `P1-T4` **GATE 1:** IT suite written and locally compiled; first CI run failed at Docker client negotiation (API 1.32 < required 1.40) before any test ran. Fix: `DOCKER_API_VERSION=1.41` in `.github/workflows/ci.yml`. Awaiting CI re-run.

## Phase 2: Redis Lua Rate Limiter & Quota Guard
- [ ] `P2-T1` Implement atomic Redis Lua script (burst token bucket + monthly quota) and `RedisLuaRateLimiter`.
- [ ] `P2-T2` Implement `RedisCircuitBreaker` (3 failures -> 15s open) and `LocalFallbackRateLimiter` (`ConcurrentHashMap` + `X-RateLimit-Mode: degraded-local`).
- [ ] `P2-T3` Wire `RateLimitFilter` with standard headers + `429` + `Retry-After` and `/admin/settings/limits`.
- [ ] `P2-T4` **GATE 2:** Concurrent load test verifying atomic accuracy, under 2.0 ms local overhead, and automatic `degraded-local` fallback when Redis pauses.

## Phase 3: Idempotent Usage Ingestion & Rollups
- [ ] `P3-T1` Write `V2__usage_events.sql` (`usage_events` with `UNIQUE (tenant_id, idempotency_key)`, `usage_rollups_hourly`, `usage_rollups_daily` + RLS).
- [ ] `P3-T2` Implement `POST /v1/events` (max 500 batch, `ON CONFLICT DO NOTHING RETURNING id`) and `GET /v1/usage/summary`.
- [ ] `P3-T3` Implement virtual-thread `RollupWorker` (`FOR UPDATE SKIP LOCKED LIMIT 5000`, `rolled_up_at` stamping) + `/admin/usage/*` endpoints.
- [ ] `P3-T4` **GATE 3:** Integration test confirming duplicate batches return exact counts and never double-count rollups.

## Phase 4: Double-Entry Ledger & Billing Engine
- [ ] `P4-T1` Write `V3__billing_ledger.sql` (`accounts`, `journal_entries`, `ledger_lines`, `pricing_plans`, `invoices`, immutability triggers + RLS).
- [ ] `P4-T2` Implement auto-provisioned 3 accounts + custom `POST /admin/billing/accounts` + pure `long` `LedgerService` (`SUM(debits) == SUM(credits)`).
- [ ] `P4-T3` Implement `PricingCalculator` (Flat, Tiered/Graduated, Overage), atomic `InvoiceService`, and PDF renderer (request library approval before adding).
- [ ] `P4-T4` **GATE 4:** Unit + parallel concurrency tests proving zero ledger drift and bit-identical JSON/PDF invoice outputs.

## Phase 5: Transactional Outbox, Webhooks & DLQ
- [ ] `P5-T1` Write `V4__webhooks_outbox.sql` (`webhook_endpoints`, `outbox_events`, `webhook_dlq` + RLS).
- [ ] `P5-T2` Implement `SecretCipher` (AES-256-GCM), `HmacSigner` (`HMAC-SHA256`), and virtual-thread `WebhookDispatcher` (`SKIP LOCKED`, 5 jittered retries).
- [ ] `P5-T3` Implement `/admin/webhooks/endpoints` and `/admin/webhooks/dlq` inspect, edit, and manual replay APIs.
- [ ] `P5-T4` **GATE 5:** Testcontainers test simulating failing receiver -> 5 retries -> DLQ -> edit -> replay -> `200 OK` with verified signature.

## Phase 6: Ops Packaging, Telemetry & Benchmarks (Backend/Misc Only)
- [ ] `P6-T1` Implement structured JSON logging, `GET /admin/telemetry/overview`, and graceful `SIGINT`/`SIGTERM` shutdown hooks.
- [ ] `P6-T2` Write `scripts/quickstart.sh` (under 10s end-to-end verification) and `scripts/benchmark.sh`.
- [ ] `P6-T3` **GATE 6:** Clean `docker compose up`, full Testcontainers suite green, `BENCHMARKS.md` populated, ready for frontend integration & `v0.1.0`.

## Test Execution Environment (CI Rule)
- Local host has NO Docker daemon. Locally, verify with `./mvnw test-compile` and pure unit tests only (`*UnitTest` / non-Docker tests).
- All Testcontainers integration gates (Gates 1–6), `docker compose up` verification, and local benchmarks run in **GitHub Actions** (`ubuntu-latest`, Docker pre-installed).
- Never skip, mock, or weaken Testcontainers gates—write them verbatim so CI executes them on push.
