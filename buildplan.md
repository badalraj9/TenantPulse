# Build Plan & Live Status — `tenantpulse` (Backend & Ops)

## Current State (Update After Every Task)
- **Active Phase:** Phase 3 — Idempotent Usage Ingestion & Rollups (PAUSED on Gate 2 regression)
- **Commit Task:** none — no commits after `6d915d6`.
- **Last Completed Task:** `P3-T3` — `V2_1` definer-rights tenant discovery, virtual-thread `RollupWorker` with one-statement UTC claim/aggregate/stamp, and `/admin/usage/events|rollups`; local `./mvnw -B test-compile test` green (44 tests).
- **Current Task:** `P2-T4` (`[!]` RE-OPENED — Gate 2 latency regressed in GitHub Actions on `6d915d6`; user decision required)
- **Blockers:** GitHub Actions `cd backend && ./mvnw verify` on `6d915d6` FAILED: 15 tests run, 1 failure — `RateLimiterIT.p95LatencyUnderConcurrentLoadIsBelowTwoMilliseconds`: p95 = 2.305693 ms vs the unchanged `< 2.0 ms` gate. Prior green on `b3af0e6` used identical test code (8 warmup workers × 50 + 8 measurement workers × 250 = 2000 samples, p95 index 1899) and no rate-limit production code changed afterward. No local Docker, so the failure cannot be reproduced locally. Per AGENTS.md §6.2, no test change, threshold change, or workaround attempted.
- **Next Action for Incoming Agent:** User decided (2026-12-08) to RE-RUN CI UNCHANGED on the same commit. Await the pasted `./mvnw verify` result. No code changes authorized. If green, clear the blocker, restore `P2-T4` `[x]`, un-pause `P3-T4`, and await approval of its manifest. If red again, stop and ask — still no threshold change without explicit approval.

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
- [!] `P2-T4` **GATE 2:** RE-OPENED. CI on `6d915d6` ran 15 tests with 1 failure: `RateLimiterIT.p95LatencyUnderConcurrentLoadIsBelowTwoMilliseconds` p95 = 2.305693 ms (gate < 2.0 ms). Previously GREEN on `b3af0e6` with identical latency-test code. Awaiting user decision; no test weakened.

## Phase 3: Idempotent Usage Ingestion & Rollups
- [x] `P3-T1` Write `V2__usage_events.sql` (`usage_events` with `UNIQUE (tenant_id, idempotency_key)`, partial unrolled index, `rolled_up_at`, quantity checks, `usage_rollups_hourly`/`daily` composite PKs, RLS + grants).
- [x] `P3-T2` Implement `POST /v1/events` (max 500 batch, single multi-row `INSERT ... ON CONFLICT DO NOTHING RETURNING id`) and `GET /v1/usage/summary` (UTC period, `COALESCE`, clamped remaining quota).
- [x] `P3-T3` Implement virtual-thread `RollupWorker` (`V2_1` definer tenant discovery, one-statement `FOR UPDATE SKIP LOCKED LIMIT 5000` + UTC rollups + `rolled_up_at` stamping, `runOnce()`, `ROLLUP_INTERVAL_MS`/`ROLLUP_ENABLED`) + `/admin/usage/events|rollups` with RBAC and 400 validation envelope.
- [ ] `P3-T4` **GATE 3:** PAUSED — manifest awaits approval and a green CI. Integration test must confirm duplicate batches return exact counts and never double-count rollups.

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
