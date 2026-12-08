-- Worker discovery exposes tenant identifiers only; payload access remains under TenantTx/RLS.
CREATE OR REPLACE FUNCTION pending_outbox_tenants()
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT e.tenant_id
  FROM outbox_events e
  WHERE e.status = 'PENDING' AND e.next_attempt_at <= NOW();
$$;

REVOKE ALL ON FUNCTION pending_outbox_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pending_outbox_tenants() TO tenantpulse_app;
