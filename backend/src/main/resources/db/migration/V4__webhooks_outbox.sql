-- V4__webhooks_outbox.sql
-- Transactional outbox, webhook endpoints and dead-letter queue.
-- Payloads are JSONB; signing secrets are Base64 text (AES-256-GCM IV || ciphertext || tag).

-- 1. Webhook endpoints. One URL per tenant; secret is encrypted at rest.
CREATE TABLE webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  url text NOT NULL,
  signing_secret_enc text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, url)
);
CREATE INDEX idx_webhook_endpoints_tenant_active
  ON webhook_endpoints (tenant_id) WHERE active = true;

-- 2. Outbox. Rows are claimed with FOR UPDATE SKIP LOCKED while PENDING.
CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  event_type text NOT NULL,
  payload_json jsonb NOT NULL,
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'DELIVERED', 'DEAD_LETTERED')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX idx_outbox_events_claim
  ON outbox_events (tenant_id, next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX idx_outbox_events_due
  ON outbox_events (next_attempt_at) WHERE status = 'PENDING';

-- 3. Dead-letter queue. Exhausted deliveries move here with the last response detail.
CREATE TABLE webhook_dlq (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  outbox_event_id uuid NOT NULL REFERENCES outbox_events(id),
  endpoint_id uuid NOT NULL REFERENCES webhook_endpoints(id),
  payload_json jsonb NOT NULL,
  last_http_status integer,
  response_snippet text,
  last_error text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'REPLAYED')),
  failed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_webhook_dlq_admin
  ON webhook_dlq (tenant_id, status, failed_at DESC);

-- 4. Tenant isolation: fail closed when app.current_tenant_id is unset or empty.
ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_endpoints
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON outbox_events
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE webhook_dlq ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_dlq FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_dlq
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON webhook_endpoints, outbox_events, webhook_dlq
  TO tenantpulse_app;
