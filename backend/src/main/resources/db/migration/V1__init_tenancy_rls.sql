-- V1__init_tenancy_rls.sql
-- Tenancy foundation: non-superuser runtime role, tenant-scoped tables, RLS, API-key lookup.

-- 1. Idempotent non-superuser runtime role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tenantpulse_app') THEN
    CREATE ROLE tenantpulse_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD 'tenantpulse';
  END IF;
END
$$;

-- 2. Tenant-scoped tables.
CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  currency_code text NOT NULL CHECK (currency_code IN ('USD', 'INR')),
  plan_type text NOT NULL DEFAULT 'STANDARD',
  burst_capacity INT NOT NULL DEFAULT 100,
  refill_per_sec INT NOT NULL DEFAULT 10,
  monthly_quota BIGINT NOT NULL DEFAULT 100000,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  email text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('OWNER', 'ADMIN', 'VIEWER')),
  UNIQUE (tenant_id, email)
);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash bytea NOT NULL,
  salt bytea NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key_prefix)
);

CREATE INDEX idx_api_keys_key_prefix ON api_keys (key_prefix);

-- 3. Row-Level Security (fail-closed when app.current_tenant_id is unset or empty).
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants
  USING (id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON users
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON api_keys
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- 4. SECURITY DEFINER prefix lookup (resolves tenant_id before RLS context is set).
CREATE OR REPLACE FUNCTION lookup_api_key(p_prefix text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  key_hash bytea,
  salt bytea,
  revoked_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT k.id, k.tenant_id, k.key_hash, k.salt, k.revoked_at
  FROM api_keys k
  WHERE k.key_prefix = p_prefix;
$$;

-- 5. Grants to the runtime role.
GRANT USAGE ON SCHEMA public TO tenantpulse_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenants, users, api_keys TO tenantpulse_app;
GRANT EXECUTE ON FUNCTION lookup_api_key(text) TO tenantpulse_app;
