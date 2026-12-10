# Deployment — Vercel console + Render API (`prod` branch)

This document describes how to deploy the console on **Vercel** and the API on **Render**. No deployment was executed while authoring this file, and no cloud URLs or credentials are stored in the repository.

## Architecture

- **Vercel** serves the Vite/React console from `frontend/` on hash routes (`#/overview`, etc.).
- **Render** runs the Java 21 API as a Docker web service with `GET /healthz`.
- The console calls the API through an absolute, build-time origin: `VITE_API_BASE_URL`.
- The API allows that Vercel origin through `CORS_ALLOWED_ORIGINS`. There is no server-side proxy; browser preflight is handled by a filter that runs before JWT auth.

## 1. Render API

1. Push the `prod` branch. In Render, create a **Blueprint** from `render.yaml` on that branch. It provisions:
   - `tenantpulse-api` — Docker web service, free plan, health check `/healthz`
   - `tenantpulse-db` — free Postgres
   - `tenantpulse-redis` — free Key Value, internal-only
2. After the first sync, fill the `sync: false` variables in the Render Dashboard:
   - `DATABASE_URL` — **JDBC** form using the database's internal URL, e.g.
     `jdbc:postgresql://<internal-host>:5432/tenantpulse?sslmode=require`
     Render's own connection string is `postgresql://...`; it must be converted to `jdbc:postgresql://...` for this app. Do not pin an IP with `hostaddr`.
   - `SPRING_FLYWAY_USER` / `SPRING_FLYWAY_PASSWORD` — a role permitted to create roles, or pre-create `tenantpulse_app` once:
     ```sql
     CREATE ROLE tenantpulse_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '<choose-a-password>';
     ```
     V1's `CREATE ROLE tenantpulse_app` is guarded by `IF NOT EXISTS`, so pre-creating it makes the migration skip that step.
   - `CORS_ALLOWED_ORIGINS` — the Vercel console origin, e.g. `https://your-console.vercel.app`. Comma-separate multiple origins.
3. `DATABASE_USER` / `DATABASE_PASSWORD`, `REDIS_URL`, `JWT_SECRET` and `WEBHOOK_ENCRYPTION_KEY` come from the blueprint (`fromDatabase`, `fromService`, `generateValue`). The generated 256-bit base64 values satisfy both the JWT secret (>= 32 bytes) and `SecretCipher` (exactly 32 decoded bytes).
4. The app binds `${SERVER_PORT:${PORT:8080}}`, so it honors Render's injected `PORT` without an extra variable.
5. Apply the demo seed from a client that can reach the database's external URL:
   ```bash
   psql "<render-external-postgres-url>" -f scripts/seed-demo.sql
   ```
6. Verify:
   ```bash
   curl -fsS https://<your-render-service>.onrender.com/healthz
   ```
   Expected: `status: UP` with `postgres` and `redis` reachable.

### Free-tier limits (important)

- Free Postgres is **1 GB**, one per workspace, and **expires 30 days after creation** (14-day grace, then deletion). No backups or managed pooling.
- Free Key Value is **25 MB, in-memory only** — rate-limit token buckets and quota counters reset on restart.
- Free web services **spin down after 15 minutes idle** (~1 minute to wake), which also pauses the in-process rollup worker and webhook dispatcher.
- For anything beyond a demo, upgrade Postgres and Key Value to paid plans and use an always-on web service.

## 2. Vercel console

1. Import the repository. In **Project Settings → Root Directory**, select `frontend`.
2. Build settings:
   - Framework preset: **Vite**
   - Build command: `npm run build`
   - Output directory: `dist`
3. Environment variable (build-time, because Vite inlines `VITE_*` variables):
   - `VITE_API_BASE_URL = https://<your-render-service>.onrender.com`
   Redeploy after changing it.
4. No `vercel.json` rewrite is needed. The console uses hash routing, so there are no server-side page routes.
5. If `VITE_API_BASE_URL` is unset, behavior is unchanged: relative `/admin/...` paths, which still work behind the local Vite dev proxy.

## 3. CORS and preflight

`CorsConfig` registers a `CorsFilter` at highest precedence so `OPTIONS` preflight to `/admin/*` is answered before `JwtAuthFilter` demands a bearer token.

- Allowed methods: `GET`, `POST`, `PUT`, `DELETE`, `OPTIONS`
- Allowed headers: `Authorization`, `Content-Type`, `Accept`
- Exposed headers: `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `X-RateLimit-Mode`
- Max age: 3600 seconds
- With `CORS_ALLOWED_ORIGINS` empty, **no CORS mapping is registered** and local/Docker behavior is unchanged.

## 4. First-login smoke check

Use the seeded demo credentials from `README.md`:

```bash
curl -sS -X POST https://<your-render-service>.onrender.com/admin/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"tenant_id":"11111111-1111-1111-1111-111111111111","email":"owner@a.test","password":"password123"}'
```

Then sign in through the Vercel console and confirm the five views load real data. If the browser reports a CORS error, re-check `CORS_ALLOWED_ORIGINS` and redeploy the API; if `/admin/*` 404s from the console, re-check `VITE_API_BASE_URL` and redeploy the console.

## 5. Security

- Rotate any credential that has ever been pasted into chat.
- Treat `JWT_SECRET`, `WEBHOOK_ENCRYPTION_KEY`, database and Redis URLs as secrets; never commit them.
- Restrict the database external IP allow list (`0.0.0.0/0` is only acceptable for a throwaway demo).
- `VITE_API_BASE_URL` is public by design — Vite embeds it in the client bundle.
