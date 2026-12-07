-- V2__usage_events.sql
-- Usage ingestion, idempotency, and rollup tables with tenant RLS.

CREATE TABLE usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  idempotency_key text NOT NULL,
  metric_name text NOT NULL,
  quantity BIGINT NOT NULL CHECK (quantity >= 0),
  occurred_at timestamptz NOT NULL,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  rolled_up_at timestamptz DEFAULT NULL,
  UNIQUE (tenant_id, idempotency_key)
);

-- Keeps RollupWorker's unclaimed-row scan small and index-backed.
CREATE INDEX idx_usage_events_unrolled
  ON usage_events (tenant_id, occurred_at)
  WHERE rolled_up_at IS NULL;

CREATE TABLE usage_rollups_hourly (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  metric_name text NOT NULL,
  bucket_hour timestamptz NOT NULL,
  total_quantity BIGINT NOT NULL CHECK (total_quantity >= 0),
  PRIMARY KEY (tenant_id, metric_name, bucket_hour)
);

CREATE TABLE usage_rollups_daily (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  metric_name text NOT NULL,
  bucket_day timestamptz NOT NULL,
  total_quantity BIGINT NOT NULL CHECK (total_quantity >= 0),
  PRIMARY KEY (tenant_id, metric_name, bucket_day)
);

-- Tenant isolation, fail-closed when app.current_tenant_id is unset or empty.
ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON usage_events
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE usage_rollups_hourly ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_rollups_hourly FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON usage_rollups_hourly
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE usage_rollups_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_rollups_daily FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON usage_rollups_daily
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON usage_events, usage_rollups_hourly, usage_rollups_daily
  TO tenantpulse_app;
