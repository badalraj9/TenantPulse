-- V2_1__rollup_helpers.sql
-- Definer-rights helper for the rollup worker. FORCE RLS hides tenant rows from the
-- non-superuser runtime role, so the worker enumerates tenant ids through a function
-- that returns ONLY tenant ids -- no event payload crosses a tenant boundary here.

CREATE OR REPLACE FUNCTION pending_rollup_tenants()
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT e.tenant_id
  FROM usage_events e
  WHERE e.rolled_up_at IS NULL;
$$;

REVOKE ALL ON FUNCTION pending_rollup_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pending_rollup_tenants() TO tenantpulse_app;
