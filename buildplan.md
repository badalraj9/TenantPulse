# Build Plan & Live Status — `tenantpulse` (Backend & Ops)

## Current State (Update After Every Task)
- **Active Phase:** Phase 5 — Transactional Outbox, Webhooks & DLQ
- **Commit Task:** none — `P5-T1` committed locally with the handoff; awaiting push/CI with the rest of Phase 5.
- **Last Completed Task:** `P5-T1` — `V4__webhooks_outbox.sql` (3 tables, constraints, indexes, ENABLE+FORCE RLS, grants) + `WebhooksOutboxRlsIT` + test profile; local `./mvnw -B test-compile test` green (74 unit tests, IT compiled).
- **Current Task:** `P5-T1` (`[x]` DONE); next is `P5-T2` (manifest listed, awaiting approval).
- **Blockers:** None. Earlier unresolved spec questions remain: `tenant_id` in `/admin/auth/login`, global key-prefix uniqueness.
- **Next Action for Incoming Agent:** User approves the `P5-T2` manifest; then implement `V4_1__outbox_helpers.sql` + `SecretCipher` + `HmacSigner` + virtual-thread `WebhookDispatcher` with 5 jittered retries. Do not start `P5-T2` before approval.

---

## Status Legend
- `[ ]` NOT_STARTED | `[~]` IN_PROGRESS | `[x]` DONE | `[!]` BLOCKED

## Phase 1: Foundation, Schema & Tenancy RLS
- [x] `P1-T1` Scaffold `backend/` Maven project (Java 21, Thin Spring Boot, `JdbcClient`, Flyway, Testcontainers) + root `docker-compose.yml` (Postgres 16, Redis 7).
- [x] `P1-T2` Write `V1__init_tenancy_rls.sql` (`tenants`, `users`, `api_keys`, non-superuser role, `FORCE ROW LEVEL SECURITY`, `SECURITY DEFINER` key lookup).
- [x] `P1-T3` Implement `TenantContext`, `TenantTx` (`set_config(..., true)`), `ApiKeyAuthFilter`, `JwtAuthFilter`, `RbacGuard`, and `GET /healthz`.
- [x] `P1-T4` **GATE 1:** GREEN in GitHub Actions. All 7 IT assertions passed: non-superuser role, cross-tenant RLS zero-row, fail-closed context, `pg_class` RLS audit, VIEWER 403 envelope, OWNER/ADMIN 200, revoked key 401.

## Phase 2: Redis Lua Rate Limiter & Quota Guard
- [x] `P2-T1` Implement atomic Redis Lua script (burst token bucket + monthly quota) and `RedisLuaRateLimiter`.
- [x] `P2-T2` Implement `RedisCircuitBreaker` (3 failures -> 15s open) and `LocalFallbackRateLimiter` (`ConcurrentHashMap` + `X-RateLimit-Mode: degraded-local`).
- [x] `P2-T3` Wire `RateLimitFilter` with standard headers + `429` + `Retry-After` and `/admin/settings/limits`.
- [x] `P2-T4` **GATE 2:** GREEN on CI re-run unchanged at `6d915d6` (user-reported). Prior 2.305693 ms p95 was a one-off shared-runner flake; the `< 2.0 ms` assertion and all rate-limit code remain unchanged.

## Phase 3: Idempotent Usage Ingestion & Rollups
- [x] `P3-T1` Write `V2__usage_events.sql` (`usage_events` with `UNIQUE (tenant_id, idempotency_key)`, partial unrolled index, `rolled_up_at`, quantity checks, `usage_rollups_hourly`/`daily` composite PKs, RLS + grants).
- [x] `P3-T2` Implement `POST /v1/events` (max 500 batch, single multi-row `INSERT ... ON CONFLICT DO NOTHING RETURNING id`) and `GET /v1/usage/summary` (UTC period, `COALESCE`, clamped remaining quota).
- [x] `P3-T3` Implement virtual-thread `RollupWorker` (`V2_1` definer tenant discovery, one-statement `FOR UPDATE SKIP LOCKED LIMIT 5000` + UTC rollups + `rolled_up_at` stamping, `runOnce()`, `ROLLUP_INTERVAL_MS`/`ROLLUP_ENABLED`) + `/admin/usage/events|rollups` with RBAC and 400 validation envelope.
- [x] `P3-T4` **GATE 3:** GREEN in GitHub Actions on `0d70a56` (user-reported). 6 `UsageIngestionIT` tests passed: non-superuser + V2 RLS audit, exact duplicate counts within/across batches, no double-count on repeat `runOnce()`, late-event UTC absorption, per-tenant idempotency scope, tenant-isolated rollups + summary, and admin usage endpoints. Local `./mvnw -B test-compile test`: 44 unit tests green, zero Docker.

## Phase 4: Double-Entry Ledger & Billing Engine
- [x] `P4-T1` Write `V3__billing_ledger.sql` (`accounts`, `journal_entries`, `ledger_lines` with tenant_id + one-sided CHECK, `pricing_plans`, `invoices` with period/total guards, immutability triggers, deferred SECURITY DEFINER balance check on both tables, SECURITY DEFINER system-account trigger + backfill, ENABLE + FORCE RLS + grants).
- [x] `P4-T2` Implement `AccountRepository` (system-account lookup, custom create, referenced-account delete guard), pure-`long` `LedgerService` (`Math.addExact`, Java-side balance/line/tenant validation, `post` + `postInCurrentTx`), `POST /admin/billing/accounts` with RBAC/400/409/201, and unit tests.
- [x] `P4-T3` Implement `PricingCalculator` (overflow-safe FLAT/TIERED/GRADUATED/OVERAGE), atomic `InvoiceService` (zero-total ledger skip, 409/404 mapping), deterministic `InvoicePdfRenderer` (OpenPDF 3.0.7, pinned dates + trailer ID), and `/admin/billing` ledger/invoices/generate/pdf endpoints with RBAC.
- [x] `P4-T4` **GATE 4:** GREEN in GitHub Actions on `5c6c23f` (user-reported; 29/29 ITs passed). Three targeted fixes along the way: truncate `usage_rollups_daily` between tests, send `Bearer ` prefix in `BillingIT.bearer()`, and bind `account_type` via `@JsonAlias` with a null guard. No assertion weakened.

## Phase 5: Transactional Outbox, Webhooks & DLQ
- [x] `P5-T1` Write `V4__webhooks_outbox.sql` (`webhook_endpoints`, `outbox_events`, `webhook_dlq` + RLS). Constraints: `UNIQUE (tenant_id, url)`, status CHECKs, `attempt_count >= 0`, JSONB payloads, TEXT encrypted secret, FKs, partial claim/DLQ indexes, ENABLE+FORCE RLS + grants. Added `WebhooksOutboxRlsIT` (non-superuser, pg_class RLS audit, cross-tenant isolation, fail-closed) and `application-webhook-integration.yml`. Local `./mvnw -B test-compile test`: 74 unit tests green, IT compiled.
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
