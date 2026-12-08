# Build Plan & Live Status — `tenantpulse` (Backend & Ops)

## Current State (Update After Every Task)
- **Active Phase:** Phase 5 — Transactional Outbox, Webhooks & DLQ
- **Commit Task:** `[x]` — approved one-line helper correction committed locally with verification and scope-limit notes. Use `git log -1 --oneline` for the commit including closeout notes. Prior suite commit `bb7b3ba`; no push by agent. Gate 5 remains awaiting CI rerun.
- **Last Completed Task:** `P5-T3` — endpoint CRUD, secret-preserving/rotating updates, DLQ inspection/payload edit and atomic/idempotent replay. Local compile/unit verification passed 113/113 tests; WebhookAdminIT compiled. GitHub Actions integration verification remains pending.
- **Current Task:** `P5-T4` (`[~]` AWAITING CI RERUN — approved helper-only structural comparison correction compiled; 113/113 local unit tests green; most recent CI remains red).
- **Latest Review:** Changed exactly one test-source line in verifyHmac to parse expectedPayload.toString() and received UTF-8 body through the same JSON mapper. Independent HMAC over raw captured bytes is unchanged. No global mapper, fixture, production, schema or HMAC assertion changes. Local BUILD SUCCESS at 2026-12-08T21:01:28+05:30, 113 tests, zero failures/errors/skips.
- **Handoff Note:** `taskLedger.md` contains pre-existing invalid UTF-8 (apply_patch read failed at byte 154334). This review appended its record with PowerShell without converting prior content; encoding repair is not part of P5-T2.
- **Blockers:** Gate 5 CI rerun required. Three later fixture/API payload comparisons (lines 152, 176, 193) still compare long-valued fixture nodes directly against default parsed nodes; they remain outside the user's helper-only authorization and may fail once execution reaches them. Do not silently widen the correction or claim this guarantees CI green. Earlier unresolved questions remain: `tenant_id` in `/admin/auth/login`, global key-prefix uniqueness.
- **Next Action for Incoming Agent:** `P5-T4`: STOP after the requested local commit. User handles push/GitHub Actions `cd backend && ./mvnw verify`. Three later payload comparisons at lines 152/176/193 remain outside the approved helper-only scope and need separate approval if corrected; do not silently widen scope or promise CI green. No local Docker or Phase 6.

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
- [x] `P5-T2` Implement `SecretCipher` (AES-256-GCM), `HmacSigner` (`HMAC-SHA256`), and virtual-thread `WebhookDispatcher` (`SKIP LOCKED`, 30-second claim leases, five total attempts, bounded jitter, atomic DLQ transition). Local `./mvnw -B test-compile test`: 92 tests, 0 failures, 0 errors, 0 skipped, BUILD SUCCESS; OutboxRepositoryIT compiled. Testcontainers execution remains in GitHub Actions.
- [x] `P5-T3` Implement `/admin/webhooks/endpoints` CRUD and `/admin/webhooks/dlq` inspect, payload edit, and atomic/idempotent manual replay APIs. Local `./mvnw -B test-compile test`: 113 tests, 0 failures, 0 errors, 0 skipped, BUILD SUCCESS; WebhookAdminIT compiled. No schema/dependency changes; IT execution remains pending GitHub Actions.
- [~] `P5-T4` **GATE 5 — AWAITING CI RERUN:** Most recent CI: 51 ITs, 2 failures, 0 errors. Approved verifyHmac expected/received structural JSON normalization compiled; local 113/113 unit tests green. Raw-byte HMAC unchanged. Three later fixture/API comparisons remain untouched outside scope; no CI green or gate completion claimed.

## Phase 6: Ops Packaging, Telemetry & Benchmarks (Backend/Misc Only)
- [ ] `P6-T1` Implement structured JSON logging, `GET /admin/telemetry/overview`, and graceful `SIGINT`/`SIGTERM` shutdown hooks.
- [ ] `P6-T2` Write `scripts/quickstart.sh` (under 10s end-to-end verification) and `scripts/benchmark.sh`.
- [ ] `P6-T3` **GATE 6:** Clean `docker compose up`, full Testcontainers suite green, `BENCHMARKS.md` populated, ready for frontend integration & `v0.1.0`.

## Test Execution Environment (CI Rule)
- Local host has NO Docker daemon. Locally, verify with `./mvnw test-compile` and pure unit tests only (`*UnitTest` / non-Docker tests).
- All Testcontainers integration gates (Gates 1–6), `docker compose up` verification, and local benchmarks run in **GitHub Actions** (`ubuntu-latest`, Docker pre-installed).
- Never skip, mock, or weaken Testcontainers gates—write them verbatim so CI executes them on push.
