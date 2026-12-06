# System Design Specification (`DESIGN.md`) — `tenantpulse`**Version:** 1.0.0 (Locked)  **Companion Docs:** `AGENTS.md`, `GOAL_AND_FEASIBILITY.md`, `SRS.md`

---## 1. Repository & Package Layout

Single Maven module for the backend (`backend/`) + standalone Vite app for the console (`frontend/`), orchestrated by root `docker-compose.yml`.### Backend Packages (`com.tenantpulse`)* `config/` — `VirtualThreadConfig`, `DatabaseConfig`, `RedisConfig`, `GracefulShutdownHook`, `JsonLogLayout`.* `tenancy/` — `TenantContext` (`ScopedValue<UUID>` / `ThreadLocal` cleared in `finally`), `TenantTx` (transactional `SET LOCAL` wrapper), `ApiKeyAuthFilter`, `JwtAuthFilter`, `RbacGuard`.* `ratelimit/` — `RateLimitService`, `RedisLuaRateLimiter`, `LocalFallbackRateLimiter`, `RedisCircuitBreaker`, `RateLimitFilter`.* `ingestion/` — `EventController` (`POST /v1/events`), `EventRepository`, `RollupWorker`.* `billing/` — `LedgerService`, `AccountRepository`, `PricingCalculator` (Flat, Tiered/Graduated, Overage), `InvoiceService`, `InvoicePdfRenderer`.* `webhook/` — `OutboxRepository`, `WebhookDispatcher`, `HmacSigner`, `SecretCipher` (AES-256-GCM), `DlqController`.* `admin/` — `AuthController`, `SettingsController`, `TelemetryController`, `HealthController`.

---## 2. Multi-Tenant Isolation & Transaction Boundary### Database Role & RLS Enforcement* **Runtime Role:** Single non-superuser PostgreSQL role (`NOSUPERUSER NOBYPASSRLS`) for both local Docker Compose and NeonDB.* **Table Policy:** Every tenant-scoped table enables `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with:
  ```sql
  CREATE POLICY tenant_isolation ON <table_name>
    USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
- Fail-Closed Default: If app.current_tenant_id is unset or empty, NULLIF yields NULL, and every query returns 0 rows.
- Schema Audit Gate (Phase 1): An automated Testcontainers test queries pg_class to verify every tenant-scoped table has relrowsecurity = true AND relforcerowsecurity = true.
TenantTx Execution Contract
All tenant-scoped DB operations MUST execute through TenantTx.inTenantTx(UUID tenantId, Function<JdbcClient, T> work):

1. Open a Spring-managed JDBC transaction (TransactionTemplate).
2. Execute SELECT set_config('app.current_tenant_id', ?, true) (true = LOCAL to current transaction; safe for NeonDB PgBouncer transaction pooling).
3. Execute work.apply(jdbcClient).
4. Commit or roll back; Postgres automatically clears the LOCAL setting on transaction end.
Auth & API Key Verification
- Key Format: tp_live_<8-char-base62-prefix>_<32-byte-base62-secret>.
- Lookup Flow: Parse prefix -> query api_keys by indexed key_prefix (using a narrow SECURITY DEFINER lookup function so auth can resolve tenant_id before RLS context is set) -> compute SHA-256(salt || secret) -> compare with MessageDigest.isEqual -> reject if revoked_at IS NOT NULL.
3. Distributed Rate Limiter & Circuit Breaker
Redis Keys & Atomic Lua Script (1 Round-Trip)
- Burst Key: rl:burst:{tenant_id} (Hash: tokens, last_refill_ms).
- Monthly Quota Key: rl:quota:{tenant_id}:{YYYY-MM} (Integer counter, EXPIRE set to 35 days).
- Lua Inputs: KEYS[1] (burst key), KEYS[2] (quota key), ARGV[1] (now_ms), ARGV[2] (burst_capacity), ARGV[3] (refill_per_sec), ARGV[4] (monthly_quota), ARGV[5] (cost = 1).
- Lua Output: [allowed (0|1), remaining_burst, reset_epoch_sec, remaining_quota, reject_reason (0=ok, 1=burst, 2=quota)].
- Atomicity: Refill burst tokens, check burst >= cost AND quota + cost <= monthly_quota; decrement burst and increment quota ONLY if both pass.
Circuit Breaker & Degraded Fallback
- Timeout: REDIS_TIMEOUT_MS (default 50 local, 300 cloud).
- Trip Rule: 3 consecutive Redis timeouts or connection errors open the breaker for 15 seconds.
- Open State: Bypass Redis immediately; evaluate burst limit against local ConcurrentHashMap<UUID, TokenBucket>; attach header X-RateLimit-Mode: degraded-local; emit structured JSON warning log.
- Half-Open Probe: After 15 seconds, allow 1 probe request to Redis. Success closes the breaker; failure re-opens for 15 seconds.
4. Usage Ingestion & Rollup Pipeline
Synchronous Batch Ingestion (POST /v1/events)
1. Validate payload size (1 to 500 events), non-negative long quantities, and non-empty idempotency_key strings.
2. Inside TenantTx, execute a single batched statement:
3. SQL
4. 
5. INSERT INTO usage_events (id, tenant_id, idempotency_key, metric_name, quantity, occurred_at, metadata)VALUES (?, ?, ?, ?, ?, ?, ?::jsonb)ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
6. RETURNING id;
7. Count returned IDs: accepted = returnedIds.size(), duplicates = submitted - accepted.
8. Return 200 OK with { "accepted": N, "duplicates": M }.
Virtual-Thread Rollup Aggregator
- Schedule: Wakes every 60 seconds (configurable via ROLLUP_INTERVAL_MS).
- Claim & Aggregate (per batch of up to 5,000 rows):
  1. Select rows where rolled_up_at IS NULL using FOR UPDATE SKIP LOCKED LIMIT 5000.
  2. Group by (tenant_id, metric_name, date_trunc('hour', occurred_at)) and (tenant_id, metric_name, date_trunc('day', occurred_at)).
  3. Upsert sums into usage_rollups_hourly and usage_rollups_daily (ON CONFLICT DO UPDATE SET total_quantity = total_quantity + EXCLUDED.total_quantity).
  4. Update claimed usage_events rows with rolled_up_at = NOW().
- Late Events: Safely absorbed on the next 60s cycle because aggregation tracks rolled_up_at IS NULL, not wall-clock windows.
5. Double-Entry Billing & Ledger Engine
Accounts (Auto-Provisioned + Configurable)
- On Tenant Creation: Automatically insert 3 system accounts:
  1. ACCOUNTS_RECEIVABLE (ASSET)
  2. USAGE_REVENUE (REVENUE)
  3. CREDITS_LIABILITY (LIABILITY)
- Custom Accounts: OWNER/ADMIN may create additional accounts via POST /admin/billing/accounts (code, name, account_type). Accounts referenced by any ledger_lines row are immutable and cannot be deleted.
Immutable Ledger Invariant
- Every posting validates in Java AND at DB commit that:
  - Every debit_minor >= 0 and credit_minor >= 0 (exact long minor units).
  - SUM(debit_minor) == SUM(credit_minor) and SUM(debit_minor) > 0.
- ledger_lines and journal_entries disallow UPDATE and DELETE via PostgreSQL triggers.
Atomic Invoice Generation
Inside one TenantTx transaction:
1. Lock the billing period (tenant_id, period_start, period_end) via UNIQUE constraint on invoices to prevent duplicate invoice runs.
2. Sum usage_rollups_daily for the UTC calendar month.
3. Run deterministic PricingCalculator (Flat, Tiered/Graduated, or Overage) using pure long math.
4. Post balanced journal_entry (Debit ACCOUNTS_RECEIVABLE, Credit USAGE_REVENUE).
5. Insert invoices row with immutable snapshot_json.
6. Insert invoice.generated event into outbox_events in the same transaction.
7. Generate PDF on demand from invoices.snapshot_json using one lightweight pure-Java PDF library (approved before Phase 4).
6. Transactional Outbox, Webhook Dispatcher & DLQ
Secret Encryption at Rest
- Endpoint signing secrets are encrypted with AES-256-GCM (random 12-byte IV prepended to ciphertext) using WEBHOOK_ENCRYPTION_KEY (32-byte base64 env var).
Virtual-Thread Dispatcher Loop
- Poll Interval: Every 2 seconds (OUTBOX_POLL_INTERVAL_MS).
- Claim: SELECT ... FROM outbox_events WHERE status = 'PENDING' AND next_attempt_at <= NOW() ORDER BY next_attempt_at ASC FOR UPDATE SKIP LOCKED LIMIT 50.
- Fan-Out: Dispatch claimed batch concurrently using Executors.newVirtualThreadPerTaskExecutor() and shared java.net.http.HttpClient (5s connect timeout, 10s read timeout).
- Signing: Compute HMAC-SHA256(secret, timestamp + "." + rawBody) and send header X-TenantPulse-Signature: t=<unix_sec>,v1=<hex> plus X-TenantPulse-Event-Id: <outbox_id>.
- Retries & DLQ:
  - 2xx response -> mark DELIVERED.
  - Non-2xx or timeout -> increment attempt_count. If attempt_count < 5, schedule next_attempt_at = NOW() + baseDelay[attempt] * uniform(0.8, 1.2) where baseDelay = [10s, 30s, 120s, 600s, 1800s].
  - If attempt_count == 5 -> mark DEAD_LETTERED and insert into webhook_dlq.
- Replay API: POST /admin/webhooks/dlq/{id}/replay inserts a fresh PENDING row in outbox_events (using the original or edited payload) and marks the DLQ row REPLAYED.
7. Lifecycle, Observability & Environment Contract
Graceful Shutdown Order (SIGINT / SIGTERM)
1. Stop accepting new HTTP requests (server.shutdown=graceful, 30s drain timeout).
2. Signal RollupWorker and WebhookDispatcher to stop claiming new batches; await in-flight virtual threads up to 15s.
3. Close Redis client and HikariCP PostgreSQL pool.
4. Emit final structured JSON log (event=shutdown_complete) and exit 0.
Required Environment Variables
VariableLocal DefaultCloud DemoDATABASE_URLjdbc:postgresql://postgres:5432/tenantpulseNeonDB TLS JDBC URLREDIS_URLredis://redis:6379Redis Cloud rediss:// URLREDIS_TIMEOUT_MS50300JWT_SECRETDev 32-byte base64 keyProduction 32-byte secretWEBHOOK_ENCRYPTION_KEYDev 32-byte base64 keyProduction 32-byte key

## 8. Test Execution Environment (CI Rule)
- Local host has NO Docker daemon. Locally, verify with `./mvnw test-compile` and pure unit tests only (`*UnitTest` / non-Docker tests).
- All Testcontainers integration gates (Gates 1–6), `docker compose up` verification, and local benchmarks run in **GitHub Actions** (`ubuntu-latest`, Docker pre-installed).
- Never skip, mock, or weaken Testcontainers gates—write them verbatim so CI executes them on push.
