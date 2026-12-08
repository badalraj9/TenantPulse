-- V3__billing_ledger.sql
-- Double-entry ledger, pricing plans and invoices. Integer minor units only (BIGINT).
-- Ledger rows are immutable and every journal entry must balance at COMMIT.

-- 1. Accounts (three system accounts are provisioned by the trigger below).
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('ASSET', 'REVENUE', 'LIABILITY')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

-- 2. Journal entries: one immutable balanced transaction per row.
CREATE TABLE journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  entry_type text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Ledger lines: tenant_id is local so RLS binds with no subquery and cross-tenant
--    line attachment is rejected. Exactly one side of each line is a positive long.
CREATE TABLE ledger_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  entry_id uuid NOT NULL REFERENCES journal_entries(id),
  account_id uuid NOT NULL REFERENCES accounts(id),
  debit_minor BIGINT NOT NULL,
  credit_minor BIGINT NOT NULL,
  CHECK ((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0))
);
CREATE INDEX idx_ledger_lines_entry ON ledger_lines (entry_id);

-- 4. Pricing plans: deterministic calculator configuration.
CREATE TABLE pricing_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  model text NOT NULL CHECK (model IN ('FLAT', 'TIERED', 'GRADUATED', 'OVERAGE')),
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

-- 5. Invoices: UNIQUE period blocks duplicate invoice runs.
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  currency_code text NOT NULL CHECK (currency_code IN ('USD', 'INR')),
  total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
  status text NOT NULL DEFAULT 'DRAFT',
  snapshot_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  UNIQUE (tenant_id, period_start, period_end)
);

-- 6. Immutability: ledger rows can never be UPDATEd or DELETEd.
CREATE OR REPLACE FUNCTION reject_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ledger rows are immutable: % on %', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER journal_entries_immutable
BEFORE UPDATE OR DELETE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

CREATE TRIGGER ledger_lines_immutable
BEFORE UPDATE OR DELETE ON ledger_lines
FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

-- 7. Deferred balance invariant. SECURITY DEFINER is required because FORCE RLS
--    applies to the owner too; declaring it makes the check see every ledger line
--    regardless of the invoking role's tenant context.
CREATE OR REPLACE FUNCTION assert_balanced_journal_entry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_entry_id uuid;
  v_entry_tenant uuid;
  v_lines int;
  v_debits BIGINT;
  v_credits BIGINT;
  v_wrong_tenant int;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    v_entry_id := NEW.id;
    v_entry_tenant := NEW.tenant_id;
  ELSE
    v_entry_id := NEW.entry_id;
    SELECT e.tenant_id INTO v_entry_tenant FROM journal_entries e WHERE e.id = v_entry_id;
  END IF;

  SELECT count(*),
         COALESCE(sum(l.debit_minor), 0),
         COALESCE(sum(l.credit_minor), 0),
         count(*) FILTER (WHERE l.tenant_id IS DISTINCT FROM v_entry_tenant)
    INTO v_lines, v_debits, v_credits, v_wrong_tenant
    FROM ledger_lines l
   WHERE l.entry_id = v_entry_id;

  IF v_lines = 0 OR v_debits <= 0 OR v_debits <> v_credits OR v_wrong_tenant > 0 THEN
    RAISE EXCEPTION 'unbalanced journal entry %: lines=%, debits=%, credits=%, wrong_tenant=%',
      v_entry_id, v_lines, v_debits, v_credits, v_wrong_tenant
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER journal_entries_balanced
AFTER INSERT ON journal_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION assert_balanced_journal_entry();

CREATE CONSTRAINT TRIGGER ledger_lines_balanced
AFTER INSERT ON ledger_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION assert_balanced_journal_entry();

-- 8. System accounts on tenant creation + idempotent backfill of existing tenants.
CREATE OR REPLACE FUNCTION provision_system_accounts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO accounts (tenant_id, code, name, account_type)
  VALUES
    (NEW.id, 'ACCOUNTS_RECEIVABLE', 'Accounts Receivable', 'ASSET'),
    (NEW.id, 'USAGE_REVENUE', 'Usage Revenue', 'REVENUE'),
    (NEW.id, 'CREDITS_LIABILITY', 'Credits Liability', 'LIABILITY')
  ON CONFLICT (tenant_id, code) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tenants_provision_accounts
AFTER INSERT ON tenants
FOR EACH ROW EXECUTE FUNCTION provision_system_accounts();

INSERT INTO accounts (tenant_id, code, name, account_type)
SELECT t.id, v.code, v.name, v.account_type
FROM tenants t
CROSS JOIN (VALUES
  ('ACCOUNTS_RECEIVABLE', 'Accounts Receivable', 'ASSET'),
  ('USAGE_REVENUE', 'Usage Revenue', 'REVENUE'),
  ('CREDITS_LIABILITY', 'Credits Liability', 'LIABILITY')
) AS v(code, name, account_type)
ON CONFLICT (tenant_id, code) DO NOTHING;

-- 9. Tenant isolation: fail closed when app.current_tenant_id is unset or empty.
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON accounts
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON journal_entries
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE ledger_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger_lines
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE pricing_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pricing_plans
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invoices
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON accounts, journal_entries, ledger_lines, pricing_plans, invoices
  TO tenantpulse_app;
