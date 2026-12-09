-- Idempotent demo seed for scripts/quickstart.sh and scripts/benchmark.sh.
-- Executed as the PostgreSQL superuser (tenantpulse) so RLS is bypassed for seeding only.

INSERT INTO tenants (id, name, currency_code, plan_type, burst_capacity, refill_per_sec, monthly_quota)
VALUES ('11111111-1111-1111-1111-111111111111', 'Demo Tenant A', 'USD', 'STANDARD', 20, 10, 1000000),
       ('22222222-2222-2222-2222-222222222222', 'Demo Tenant B', 'USD', 'STANDARD', 100, 10, 100000)
ON CONFLICT (id) DO UPDATE SET
  burst_capacity = EXCLUDED.burst_capacity,
  refill_per_sec = EXCLUDED.refill_per_sec,
  monthly_quota = EXCLUDED.monthly_quota;

INSERT INTO users (id, tenant_id, email, password_hash, role)
VALUES ('a1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111',
        'owner@a.test', '$2a$10$GqbBKxEWJVu7bGPj5gMxH.smmaztZlPta/lfgkCmwUTszUXiIEDqG', 'OWNER'),
       ('a2222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111',
        'admin@a.test', '$2a$10$GqbBKxEWJVu7bGPj5gMxH.smmaztZlPta/lfgkCmwUTszUXiIEDqG', 'ADMIN'),
       ('a3333333-3333-3333-3333-333333333333', '11111111-1111-1111-1111-111111111111',
        'viewer@a.test', '$2a$10$GqbBKxEWJVu7bGPj5gMxH.smmaztZlPta/lfgkCmwUTszUXiIEDqG', 'VIEWER')
ON CONFLICT (tenant_id, email) DO NOTHING;

INSERT INTO api_keys (id, tenant_id, name, key_prefix, key_hash, salt, revoked_at)
VALUES ('c1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111',
        'quickstart', 'ABCD1234',
        decode('1f0058b49f0d5e1f6b6fd5d09891f1aaaadc6940d52d804745ebb3b977158224', 'hex'),
        decode('736565642d73616c742d30303031', 'hex'), NULL)
ON CONFLICT (tenant_id, key_prefix) DO UPDATE SET
  key_hash = EXCLUDED.key_hash,
  salt = EXCLUDED.salt,
  revoked_at = NULL;

INSERT INTO pricing_plans (tenant_id, name, model, config_json)
VALUES ('11111111-1111-1111-1111-111111111111', 'demo-flat', 'FLAT',
        '{"base_minor":500}'::jsonb)
ON CONFLICT (tenant_id, name) DO NOTHING;
