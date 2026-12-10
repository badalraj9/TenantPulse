# Build Plan & Live Status — `tenantpulse` (Backend & Ops)

## Current State (Update After Every Task)
- **Active Phase:** Phase 6 — COMPLETE (Gate 6 green; all phases 1–6 green). `P7-T1` (Workspace & Team contract gap) COMPLETE. Backend/ops v0.1.0 ready; frontend work is a separate approved stream.
- **Commit Task:** none — `P7-T1` committed locally; no push by agent.
- **Last Completed Task:** `P7-T1` — Added `WorkspaceController` with `GET /admin/settings/workspace` and `GET /admin/settings/members` (OWNER/ADMIN/VIEWER) plus OWNER-only `PUT /admin/settings/members/{id}/role` (403 for ADMIN/VIEWER, 400 `INVALID_ROLE`, 404 `MEMBER_NOT_FOUND`, 200 `{id,email,role}`), reusing existing `tenants`/`users` tables, `TenantTx` and RLS with zero migrations and zero dependency changes. Added `WorkspaceControllerUnitTest` (6 tests) and `WorkspaceSettingsIT` (Testcontainers, compiled locally, CI-only execution). Local `.\mvnw.cmd -B test-compile test`: 132 tests, 0 failures/errors, BUILD SUCCESS. Prior task: root `README.md` scope exception.
- **Current Task:** none — STOPPED after `P7-T1` per approval; present `F1-T4` manifest and wait for approval.
- **Latest Review:** Measured: 174.00 req/s, 0 429s, client p50/p95/p99 0.008753/0.017415/0.023449 s, server rate-limit p50/p95 0/3 ms, quickstart 3835 ms, runner AMD EPYC 9V45 (4 vCPU), 15Gi RAM, Docker 29.4.2, Compose v5.1.3, Java 21.0.13.1. Gate 2's `< 2.0 ms` p95 remains the authoritative rate-limit overhead assertion. No fabricated numbers; Gate 6 green confirmed by user.
- **Handoff Note:** `taskLedger.md` contains pre-existing invalid UTF-8 (apply_patch read failed at byte 154334). Append with PowerShell without converting prior content; encoding repair is out of scope.
- **Blockers:** None. Earlier unresolved questions remain: `tenant_id` in `/admin/auth/login`, global key-prefix uniqueness.
- **Next Action for Incoming Agent:** Wait for the user. `P7-T1` is committed locally; user pushes/tags. Next bounded task is `F1-T4` (Settings & Secrets) — present its manifest and stop for approval before writing any frontend file.
- **Frontend Governance:** `frontendAgent.md` now governs that separate agent. It shares this file (frontend-only `## Frontend State` / `## Phase F` sections) and `taskLedger.md` (append-only `F`-prefixed entries) under strict rules. No `frontend/` code has been created.

---

## Frontend State (Update After Every Frontend Task)
- **Active Phase:** Phase F: Operator Console (`NAV-T1` CI mismatch fix complete; GATE F CI re-run pending user)
- **Commit Task:** none — `NAV-T1` committed locally on `prod`; no push by agent.
- **Last Completed Task:** `NAV-T1` — CI `npm test` failed because `AUTH-T1` committed `shell-navigation.test.tsx` from the working tree, pulling in the uncommitted scroll-collapse test, while its implementation (`TopNav.tsx`, `navCollapse.ts`, `droplet-physics.test.ts` additions) stayed local. Fix: committed those three files so test and implementation match; no test was removed or weakened. Local: `npm run typecheck` exit 0, `npm run build` exit 0, `npm test` exit 0 (9 files / 59 tests). CI previously ran 55 tests; the missing 4 are the nav-collapse tests now committed. Prior task: `AUTH-T1` session restore; GATE F green still unclaimed.
- **Frontend Current Task:** none — STOPPED after `NAV-T1`.
- **Blockers:** GATE F CI smoke result still unobserved. No local Docker daemon.
- **Next Action for Incoming Frontend Agent:** Wait for the user to push `prod` and re-run CI. If another failure appears, log the exact error in `taskLedger.md` and ask before editing. Do not touch `master`.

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
- [x] `P5-T4` **GATE 5:** GREEN in GitHub Actions on `a23808a` (user-reported "all green"). Full failing-receiver -> 5 retries -> DLQ -> payload edit -> replay -> 200 path passed with independent HMAC verification. CI progression: 2 failures on `bb7b3ba`, 1 failure on `24ee99b`, green on `a23808a`. Four JsonNode comparisons normalized through the shared mapper; raw-byte HMAC, expected values and assertions unchanged. No assertion weakened.

## Phase 6: Ops Packaging, Telemetry & Benchmarks (Backend/Misc Only)
- [x] `P6-T1` Implement structured JSON logging, `GET /admin/telemetry/overview`, and graceful `SIGINT`/`SIGTERM` shutdown hooks. Added `JsonLogLayout` (strict NDJSON), `RequestLoggingFilter` (sanitized request id + MDC + access log), `TelemetryMetrics` (tenant-scoped, bounded integer-only), `TelemetryController`, `GracefulShutdownHook`, `logback-spring.xml` and 4 unit tests; made `RollupWorker.stop()` and `WebhookDispatcher.close()` idempotent. Local `./mvnw -B test-compile test`: 126 tests green.
- [x] `P6-T2` Write `scripts/quickstart.sh` (under 10s end-to-end verification) and `scripts/benchmark.sh`. Added root `Dockerfile` (exec-form entrypoint, non-root, cached Maven layers) and `.dockerignore`; wired compose `app` service with DATABASE/FLYWAY/REDIS/JWT/WEBHOOK env and health-gated `depends_on`; added `scripts/seed-demo.sql`, benchmark harness and `BENCHMARKS.md` skeleton. Scripts LF-only and `100755`; `bash -n` clean; local 126 tests green.
- [x] `P6-T3` **GATE 6:** GREEN in GitHub Actions (user-reported "all green"). CI `gate6` job (`needs: verify`) built the image, started the stack, ran quickstart (3835 ms) and benchmark, verified graceful shutdown via `docker compose stop -t 20 app` + `event=shutdown_complete`, and uploaded artifacts. Real measurements recorded in `BENCHMARKS.md`: 174.00 req/s, 0 429s, client p50/p95/p99 0.008753/0.017415/0.023449 s, server rate-limit p50/p95 0/3 ms, AMD EPYC 9V45 (4 vCPU), 15Gi, Docker 29.4.2, Compose v5.1.3, Java 21.0.13.1. All gates 1–6 green; backend/ops v0.1.0 ready.

## Phase 7: Workspace & Team Contract Gap (approved scope extension)
- [x] `P7-T1` Implemented `GET /admin/settings/workspace`, `GET /admin/settings/members` (OWNER/ADMIN/VIEWER) and OWNER-only `PUT /admin/settings/members/{id}/role` with `INVALID_ROLE` 400, `MEMBER_NOT_FOUND` 404 and RLS-backed cross-tenant isolation. Files: `WorkspaceController.java`, `WorkspaceControllerUnitTest.java` (6 tests), `WorkspaceSettingsIT.java` (Testcontainers). Zero Flyway migrations, zero `pom.xml` changes; local `.\mvnw.cmd -B test-compile test` 132 tests green; CI-only IT execution pending.

## Phase F: Operator Console
- [x] `F1-T1` Scaffold `frontend/` (Vite 6 + React 18 + TypeScript + Tailwind v4), `ApiClient`, in-memory JWT `AuthProvider`, `RbacGate`, airy porcelain + liquid-glass shell, `LoginView`, `TopNav`, and 5-view navigation. Verified locally in `frontend/`: `npm run typecheck` (exit 0), `npm run build` (exit 0, 35 modules), `npm test` (exit 0, 2 files / 20 tests passed).
- [x] `F1-T2` Overview & Telemetry and Usage & Events views (`OverviewView`, `UsageView`, `BigInt` `lib/format.ts`, extended `ApiClient`/`types.ts`, `ConsoleShell` wiring, sentence-case `LoginView` labels, and `format.test.ts` + `overview-usage.test.tsx` + `shell-navigation.test.tsx`). Verified locally in `frontend/`: `npm run typecheck` (exit 0), `npm run build` (exit 0, 38 modules), `npm test` (exit 0, 4 files / 34 tests passed).
- [x] `F1-T3` Billing & Ledger and Webhooks & DLQ views (`BillingView`, `WebhooksView`, extended `ApiClient`/`types.ts`, `ConsoleShell` wiring, and `billing.test.tsx` + `webhooks.test.tsx` + `shell-navigation.test.tsx`). Verified locally in `frontend/`: `npm run typecheck` (exit 0), `npm run build` (exit 0, 40 modules), `npm test` (exit 0, 6 files / 41 tests passed).
- [x] `F1-T4` Settings & Secrets, nested and RBAC-gated; one-time secret modal (`VIEWER` cannot see or invoke protected actions; `OWNER`/`ADMIN` flows pass). Verified locally: `npm run typecheck` (exit 0), `npm run build` (exit 0), `npm test` (exit 0, 8 files / 54 tests passed). VIEWER issues no `/admin/settings/api-keys` or `/admin/settings/limits` requests; role changes are OWNER-only; one-time secret state is cleared on close; all numeric/currency display uses `BigInt` helpers.
- [~] `F1-T5` **GATE F:** frontend CI job, `tenantpulse-ui` compose service, and full five-view functional verification. First CI run failed at the port-3000 smoke check; fix applied: non-root nginx with writable pid/temp/log paths, `daemon off;`, unprivileged `listen 8080` mapped `3000:8080`, `ENTRYPOINT []`, `docker compose up -d --build`, and `docker compose ps` + logs on any failed assertion. Local `npm run typecheck` / `npm run build` / `npm test` all exit 0 (8 files / 54 tests). CI re-run result not observed; no green claim and no numbers invented.
- [x] `AUTH-T1` — Session restore across reload via guarded `sessionStorage` (`tenantpulse.session`): validated on restore, invalid/expired cleared, stored on login, cleared on logout/401. Local `npm run typecheck` / `npm run build` / `npm test` all exit 0 (9 files / 59 tests). `localStorage` remains empty and raw JWTs are never rendered.
- [x] `NAV-T1` — Committed the scroll-collapse nav implementation (`frontend/src/components/TopNav.tsx`, `frontend/src/lib/navCollapse.ts`, `frontend/src/__tests__/droplet-physics.test.ts`) that the committed shell-navigation test already expected. Local typecheck/build/test green (9 files / 59 tests); no assertion weakened or removed.

## Production Deployment (`prod` branch)
- [x] `DEP-T1` — Deployment wiring: `VITE_API_BASE_URL` in `AuthContext.tsx` with optional `vite-env.d.ts` typing; backend `CorsConfig` (early `CorsFilter`, `app.cors.allowed-origins` from `CORS_ALLOWED_ORIGINS`); `server.port: ${SERVER_PORT:${PORT:8080}}`; `render.yaml` blueprint (web/Postgres/Key Value); `DEPLOYMENT.md` guide. Local verification: backend `.\mvnw.cmd -B test-compile test`, frontend `npm run typecheck` / `npm run build` / `npm test`. Committed on `prod`; `master` untouched. No cloud deploy or CI number fabricated.

## Test Execution Environment (CI Rule)
- Local host has NO Docker daemon. Locally, verify with `./mvnw test-compile` and pure unit tests only (`*UnitTest` / non-Docker tests).
- All Testcontainers integration gates (Gates 1–6), `docker compose up` verification, and local benchmarks run in **GitHub Actions** (`ubuntu-latest`, Docker pre-installed).
- Never skip, mock, or weaken Testcontainers gates—write them verbatim so CI executes them on push.
