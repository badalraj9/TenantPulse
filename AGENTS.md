# AGENTS.md — tenantpulse

## 1. Mission
Build **tenantpulse**, a self-hostable, multi-tenant API control plane for rate limiting, usage metering, double-entry billing, and reliable webhook delivery.

## 2. Tech Stack & Non-Negotiable Constraints
- **Backend:** Java 21 + Thin Spring Boot 3.x (`spring-boot-starter-web`, `spring-boot-starter-jdbc` with `JdbcClient`, Flyway).
- **Concurrency:** Virtual threads enabled (`spring.threads.virtual.enabled=true` / `Executors.newVirtualThreadPerTaskExecutor()`).
- **Zero-Bloat Rule:** NO Hibernate, NO Spring Data JPA, NO Spring Cloud Gateway, NO reflective ORM magic. Write explicit SQL and explicit mappings.
- **Data Stores:** PostgreSQL 16 (Row-Level Security) + Redis 7 (atomic Lua scripts).
- **Frontend:** React + TypeScript + Tailwind CSS (high-density operator UI, zero template bloat).
- **Deterministic Math:** All money, balances, and usage units MUST use integer fixed-point `long` (cents/ticks). Never use `double` or `float` for billing.
- **Observability & Lifecycle:** Structured JSON logs by default. Graceful shutdown on `SIGINT`/`SIGTERM` draining in-flight HTTP requests and worker pools.
- **Distribution:** Single `docker compose up` stack (app + PostgreSQL + Redis). Quickstart verifiable in under 10 seconds.

## 3. Core Subsystems
1. **Tenant Isolation & Auth:** PostgreSQL RLS enforced via `SET LOCAL app.current_tenant_id = ?` inside every transaction. API keys use `<prefix>_<secret>` format: index-routed by prefix, stored strictly as a salted SHA-256 hash.
2. **Distributed Rate Limiter:** Atomic Redis Lua scripts implementing token-bucket (burst) + sliding-window (monthly quota). Target overhead: < 1.5 ms.
3. **Idempotent Usage Ingestion:** `POST /v1/events` with batching and composite uniqueness `(tenant_id, idempotency_key)`. Background virtual-thread aggregator rolls raw events into immutable hourly/daily buckets.
4. **Double-Entry Billing Engine:** Immutable debit/credit ledger in integer cents (`long`). Supports flat, tiered, graduated, and overage pricing. Deterministic JSON invoice + downloadable statement output.
5. **Transactional Outbox & Webhook DLQ:** Billing/system events write to an `outbox_events` table in the same DB transaction. Virtual-thread worker pool signs payloads with HMAC-SHA256, retries with exponential backoff + jitter, and moves exhausted events to a DLQ with inspect/mutate/replay APIs.
6. **Operator Console:** React + TypeScript dashboard for API keys, live throughput, usage rollups, invoices, and webhook DLQ replay.

## 4. Phased Build Plan
Execute ONE phase at a time. Do not start the next phase until the current phase's verification gate passes.

### Phase 1: Foundation, Schema & Tenancy RLS (~4 hrs)
- Scaffold Maven project (Java 21, Thin Spring Boot, `JdbcClient`, Flyway, Testcontainers).
- Create `docker-compose.yml` (Postgres 16, Redis 7) and `DESIGN.md`.
- Write Flyway `V1__init_tenancy_rls.sql` (`tenants`, `users`, `api_keys`, RLS policies).
- Build API-key auth filter + transactional `SET LOCAL app.current_tenant_id = ?` wrapper.
- **Gate:** Testcontainers test proving Tenant A gets 0 rows from Tenant B on an unfiltered `SELECT *`.

### Phase 2: Redis Lua Rate Limiter & Quota Guard (~4 hrs)
- Implement atomic Lua scripts for token-bucket burst + monthly quota checks.
- Wire rate-limit filter ahead of protected routes; return standard `429` + retry headers.
- **Gate:** Concurrent load test verifying atomic accuracy under contention and < 2 ms routing overhead.

### Phase 3: Idempotent Usage Ingestion & Rollups (~4 hrs)
- Write Flyway `V2__usage_events.sql` with `UNIQUE (tenant_id, idempotency_key)`.
- Implement `POST /v1/events` batch endpoint with `JdbcClient` batch inserts (`ON CONFLICT DO NOTHING`).
- Build virtual-thread scheduled aggregator for hourly/daily rollup tables.
- **Gate:** Integration test confirming duplicate batch submissions never double-count rollups.

### Phase 4: Double-Entry Ledger & Billing Engine (~5 hrs)
- Write Flyway `V3__billing_ledger.sql` (accounts, journal_entries, ledger_lines, invoices).
- Implement pure-integer `long` cent ledger enforcing `SUM(debits) == SUM(credits)` per transaction.
- Build deterministic pricing calculators (flat, tiered, graduated, overage) and JSON invoice generator.
- **Gate:** Unit + concurrency tests proving zero drift under parallel debits and exact invoice reproducibility.

### Phase 5: Transactional Outbox, Webhooks & DLQ (~5 hrs)
- Write Flyway `V4__webhooks_outbox.sql` (`webhook_endpoints`, `outbox_events`, `webhook_dlq`).
- Build virtual-thread outbox poller (`SELECT ... FOR UPDATE SKIP LOCKED`), HMAC-SHA256 signer, and jittered exponential backoff.
- Expose DLQ inspect, edit, and manual replay endpoints.
- **Gate:** Testcontainers test simulating failing webhook receiver -> retries -> DLQ -> manual replay -> 200 OK.

### Phase 6: Operator UI, Packaging & Benchmarks (~5 hrs)
- Build React + TypeScript console (API keys, metrics, invoices, DLQ replay).
- Wire full `docker compose up` stack + < 10s quickstart verification script.
- Add reproducible benchmark harness and record latency/throughput numbers in `BENCHMARKS.md`.
- **Gate:** Clean `docker compose up`, full Testcontainers suite green, ready for `v0.1.0`.

## 5. Agent Rules
- **Agent Role Scope:** OpenCode (this agent) is a backend and miscellaneous agent only. Frontend / operator-console work is out of scope for this agent.
- Before writing code for a phase, list the exact files you will create or modify.
- Keep dependencies minimal; ask before adding any library not listed in Section 2.
- Every phase must end with a runnable test command and its pass output.
- Never use placeholder math, mocked DBs where Testcontainers is required, or `float`/`double` for currency. ## 5. Agent Rules & Strict Governance
- **By-the-Book Compliance:** Implement `SRS.md`, `DESIGN.md`, and all user-provided specifications verbatim. Do not improvise, rename contracts, alter schemas, or add unrequested features.
- **No Unapproved Changes:** Nothing may be mended, simplified, skipped, or refactored away from the spec without prior discussion and explicit user approval. If you hit a contradiction, blocker, or ambiguity, **STOP**, state the exact issue, and wait for a decision.
- **File Manifest First:** Before writing code for any phase, list the exact files you will create or modify.
- **Dependency Lock:** Do not add any library outside Section 2 without explicit approval.
- **Verified Gates Only:** Every phase must end with a runnable test command and passing output. Never use placeholder math, mocked DBs where Testcontainers is required, or `float`/`double` for currency.

## 6. Agent Scope, Caution & Continuity Protocol

### 6.1 Strict Scope Boundary (Backend & Misc Only)
- **IN SCOPE:** `backend/` (Java 21, Spring Boot, SQL migrations, tests), `docker-compose.yml`, Dockerfiles, `scripts/` (quickstart, benchmarks), `BENCHMARKS.md`, `buildplan.md`, `taskLedger.md`.
- **OUT OF SCOPE (DO NOT TOUCH):** `frontend/` (React/TypeScript console). Never create, edit, or scaffold UI code.
- **READ-ONLY SPECS:** Never edit `SRS.md`, `DESIGN.md`, `GOAL_AND_FEASIBILITY.md`, or `AGENTS.md` without explicit user approval.

### 6.2 Cautious Execution Rules
- Work **one bounded task at a time**. Never chain multiple tasks without verifying and logging the current one first.
- Before modifying or creating files for any task, output the exact file manifest and wait for approval if the task introduces any new dependency, schema change, or deviation.
- If a test fails, a spec detail is unclear, or a tool/Docker command errors out: **STOP**, log the exact error in `taskLedger.md`, mark the task `[!] BLOCKED` in `buildplan.md`, and ask the user. Never invent workarounds or weaken tests to force a pass.

### 6.3 Mandatory Handoff Maintenance (After EVERY Task)
Every single task—no matter how small—must end with two updates so any other agent can resume cold with zero chat history:
1. **Update `buildplan.md`:** Flip task status (`[ ]` -> `[~]` -> `[x]` or `[!]`), update the `Current State` header, and write the exact next task ID.
2. **Append to `taskLedger.md`:** Never overwrite prior entries. Append a complete record containing:
   - Timestamp & Task ID
   - Scope & summary of what was done
   - Exact files created, modified, or deleted (full relative paths)
   - Exact commands run and verbatim pass/fail results
   - Key technical details (ports, env vars, DB roles, migration versions, class names)
   - Open issues, edge cases, or pending approvals
   - Exact next command/task for the next agent 

### 6.4 Git Commit Responsibility
- OpenCode may create local git commits whenever a commit is needed, using concise, descriptive commit messages.
- The user handles all `git push` operations; OpenCode must not push.

## 7. Test Execution Environment (CI Rule)
- Local host has NO Docker daemon. Locally, verify with `./mvnw test-compile` and pure unit tests only (`*UnitTest` / non-Docker tests).
- All Testcontainers integration gates (Gates 1–6), `docker compose up` verification, and local benchmarks run in **GitHub Actions** (`ubuntu-latest`, Docker pre-installed).
- Never skip, mock, or weaken Testcontainers gates—write them verbatim so CI executes them on push.

