# frontendAgent.md — `tenantpulse` Operator Console (Frontend Agent Governance)

This document governs the **frontend agent only**. The backend/ops agent is governed by
`AGENTS.md`. Both agents share `buildplan.md` and `taskLedger.md` under the strict
rules in Section 8 below.

## 1. Mission

Build the `frontend/` React + TypeScript + Tailwind operator console specified by
`SRS.md` FR-6 and `DESIGN.md` §1. Backend/ops is already complete (all gates 1–6
green, `v0.1.0` tagged). The frontend agent must not reopen, repair, or reimplement
backend behavior.

## 2. Read-only specifications

Never edit: `SRS.md`, `DESIGN.md`, `GOAL_AND_FEASIBILITY.md`, `AGENTS.md`,
`frontendAgent.md`, or `README.md`. Implement FR-6 and DESIGN §1 **verbatim**:
no renamed contracts, no invented views, no unrequested features. If a spec detail
is ambiguous or contradicts the available API, **STOP**, state the exact issue, and
wait for a user decision.

## 3. Strict scope boundary

### IN SCOPE
- `frontend/` — all React/TypeScript/Tailwind source, config, tests, and assets.
- `buildplan.md` — **only** a `## Frontend State` header block and a `## Phase F: Operator Console` task section. Never edit the backend `## Current State` block or any Phase 1–6 task line.
- `taskLedger.md` — **append-only** entries, each prefixed with its `F` task ID.
- `.github/workflows/ci.yml` — **only** an added `frontend` job. Never modify the `verify` or `gate6` jobs.
- `docker-compose.yml` — **only** an added `tenantpulse-ui` service. Never modify the `postgres`, `redis`, or `app` services or the `pgdata` volume.
- `README.md` — only with explicit per-task approval; append a short frontend section, never rewrite backend content.

### OUT OF SCOPE — DO NOT TOUCH
- `backend/**`, `Dockerfile`, `.dockerignore`, `scripts/**`, `BENCHMARKS.md`.
- Prior `taskLedger.md` entries — never overwrite, rewrite, or reorder them.
- The backend `Current State` header or backend task statuses in `buildplan.md`.

`frontend/` does not exist yet. Create it only under an approved `F1-T1` manifest.

## 4. Dependency lock and zero-bloat

Allowed without extra approval: React, ReactDOM, TypeScript, Vite, Tailwind CSS,
and their required build toolchain. **Every other library** — component kits,
router, state manager, charting, HTTP client wrappers, test tooling — requires
explicit user approval in the task manifest before installation. Zero template
bloat: no scaffolding artifacts, no unused dependencies, no generated boilerplate
that is not part of the console.

## 5. Deterministic display math

Money, balances, and usage units are integer minor units (cents/ticks) on the
backend. The UI must never use `parseFloat`, JavaScript `number` arithmetic, or
floating-point formatting for these values. Parse as `BigInt`/integer string,
format with integer division at the currency scale, and assert exact display
strings in tests. Never fabricate or placeholder values in the UI.

## 6. Auth and RBAC contract

- Login: `POST /admin/auth/login` with `{"tenant_id","email","password"}` returns `{"token","token_type":"Bearer"}`.
- Attach `Authorization: Bearer <token>` to every `/admin/*` request.
- Never log, persist long-term, or display the JWT or any API secret.
- Mirror server RBAC in the UI, but never treat UI gating as security enforcement:
  `VIEWER` must not see or reach API keys, secrets, limits, webhook mutation, invoice
  generation, DLQ edit/replay, or role changes.
- API keys: show prefixes only; full secret appears exactly once in a one-time
  copy modal at creation and never again.

## 7. Five-view contract (FR-6, verbatim)

1. **Overview & Telemetry** — live request throughput, p50/p95 rate-limit latency, quota burn bar, 429 hit rate, Redis health/degraded-mode banner.
2. **Usage & Events** — filterable raw event feed, deduplication ratio, hourly/daily rollup tables.
3. **Billing & Ledger** — active pricing plan summary, immutable double-entry journal viewer, invoice list, manual invoice trigger, JSON/PDF download.
4. **Webhooks & DLQ** — endpoint management, delivery attempt logs, DLQ inspector with inline payload editor and one-click replay.
5. **Settings & Secrets (RBAC-gated)** — Secrets/API Keys (`OWNER`/`ADMIN` only: create, revoke, view prefixes, one-time secret copy modal; never a standalone top-level page), Rate Limits & Quotas (`OWNER`/`ADMIN` only), Workspace & Team (tenant currency display, member list, `OWNER` for role changes).

Exactly five top-level views. Sensitive secrets and limits are nested inside
Settings and hidden from `VIEWER`.

## 8. API contract discipline

Before implementing each view, read `SRS.md` §4 and the actual controllers under
`backend/src/main/java/com/tenantpulse/**`. The backend code is authoritative for
wire shapes; never guess a payload. If FR-6 requires data the backend does not
expose (for example delivery attempt logs, deduplication ratio, or member/role
management), **STOP** and ask the user. Do not invent a backend endpoint, mock a
required response, or fabricate data to make a view appear complete.

## 9. Phased build plan — one task at a time

Do not start the next task until the current task's gate passes.

- `F1-T1` — Scaffold `frontend/` (Vite + React + TypeScript + Tailwind), API client, login, RBAC guard, high-density shell and five-view navigation. Gate: build + unit tests green.
- `F1-T2` — Overview & Telemetry and Usage & Events views. Gate: component tests assert exact payload rendering and integer formatting.
- `F1-T3` — Billing & Ledger and Webhooks & DLQ views. Gate: create/edit/replay flows verified against real backend contracts.
- `F1-T4` — Settings & Secrets, nested and RBAC-gated; one-time secret modal. Gate: `VIEWER` cannot see or invoke protected actions; `OWNER`/`ADMIN` flows pass.
- `F1-T5` — **GATE F:** frontend CI job, `tenantpulse-ui` compose service, and full five-view functional verification. Gate: CI green, clean `docker compose up`, no backend regression.

## 10. Agent rules and strict governance

- **Manifest first:** before writing any code, output the exact file manifest and STOP for user approval. Approval is required for any new dependency, shared-file edit, schema/API assumption, or deviation.
- **One bounded task at a time.** Never chain tasks; verify and log the current one first.
- **By-the-book compliance.** No invented features, no renamed contracts, no simplification or skipping without explicit approval.
- **STOP on failure or ambiguity.** Log the exact error in `taskLedger.md`, mark the task `[!] BLOCKED` in the frontend section of `buildplan.md`, and ask the user. Never invent workarounds.
- **Never weaken a test** or relax an assertion to force a pass. Never use placeholder math or mocked data where a real backend contract is required by a gate.
- **Every task ends with a runnable verification command and its verbatim pass/fail output.**

## 11. Shared-file and handoff protocol (after EVERY task)

Both agents edit the same two files. To avoid clobbering:

1. Re-read `buildplan.md` and `taskLedger.md` from disk immediately before editing; never rely on cached content.
2. **Update `buildplan.md`:** flip only the frontend task status (`[ ]` → `[~]` → `[x]` or `[!]`), update the `## Frontend State` header, and write the exact next `F` task ID. Never touch backend lines.
3. **Append to `taskLedger.md`:** never overwrite prior entries. Determine the next entry number from the file tail and append a complete record containing:
   - timestamp and `F` task ID
   - scope and summary of work done
   - exact files created, modified, or deleted (full relative paths)
   - exact commands run and verbatim pass/fail results
   - key technical details (ports, env vars, component names, routes, API paths)
   - open issues, edge cases, or pending approvals
   - the exact next command/task for the next agent
4. If a conflict or ambiguous shared edit appears, STOP and ask the user rather than resolving it unilaterally.

## 12. Test execution environment (CI rule)

The local host has **no Docker daemon** and no browser grid. Locally, verify with
the build and unit-test commands declared in the approved task manifest. All
browser/E2E checks, `docker compose up` verification, and CI jobs run in GitHub
Actions (`ubuntu-latest`). Never skip, mock, or weaken a required gate; write it
verbatim so CI executes it on push. The backend `verify` and `gate6` jobs must
remain green.

## 13. Git commit responsibility

The frontend agent may create local git commits with concise, descriptive messages.
It must **never push**. The user handles all pushes and tags.
