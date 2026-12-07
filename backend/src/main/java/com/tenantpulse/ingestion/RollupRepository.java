package com.tenantpulse.ingestion;

import com.tenantpulse.tenancy.TenantTx;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
public class RollupRepository {

    // One statement: claim rows, aggregate exact claimed ids into UTC buckets, stamp them.
    // MATERIALIZED guarantees every downstream CTE sees the identical locked row set.
    static final String ROLLUP_SQL = """
            WITH claimed AS MATERIALIZED (
              SELECT id, tenant_id, metric_name, quantity,
                     date_trunc('hour', occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS bucket_hour,
                     date_trunc('day', occurred_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS bucket_day
              FROM usage_events
              WHERE rolled_up_at IS NULL
              ORDER BY occurred_at, id
              LIMIT 5000
              FOR UPDATE SKIP LOCKED
            ),
            hourly AS (
              INSERT INTO usage_rollups_hourly (tenant_id, metric_name, bucket_hour, total_quantity)
              SELECT tenant_id, metric_name, bucket_hour, SUM(quantity)::bigint
              FROM claimed
              GROUP BY tenant_id, metric_name, bucket_hour
              ON CONFLICT (tenant_id, metric_name, bucket_hour)
              DO UPDATE SET total_quantity = usage_rollups_hourly.total_quantity + EXCLUDED.total_quantity
            ),
            daily AS (
              INSERT INTO usage_rollups_daily (tenant_id, metric_name, bucket_day, total_quantity)
              SELECT tenant_id, metric_name, bucket_day, SUM(quantity)::bigint
              FROM claimed
              GROUP BY tenant_id, metric_name, bucket_day
              ON CONFLICT (tenant_id, metric_name, bucket_day)
              DO UPDATE SET total_quantity = usage_rollups_daily.total_quantity + EXCLUDED.total_quantity
            )
            UPDATE usage_events SET rolled_up_at = now()
            WHERE id IN (SELECT id FROM claimed)
            RETURNING id
            """;

    private static final String PENDING_TENANTS_SQL = "SELECT tenant_id FROM pending_rollup_tenants()";

    private final JdbcClient jdbcClient;
    private final TenantTx tenantTx;

    public RollupRepository(JdbcClient jdbcClient, TenantTx tenantTx) {
        this.jdbcClient = jdbcClient;
        this.tenantTx = tenantTx;
    }

    /** Definer-rights call: no RLS context is needed and only tenant ids are returned. */
    public List<UUID> pendingTenants() {
        return jdbcClient.sql(PENDING_TENANTS_SQL)
                .query((rs, rowNum) -> rs.getObject("tenant_id", UUID.class))
                .list();
    }

    /** Claim, aggregate and stamp up to 5,000 events for one tenant in a single transaction. */
    public int rollupTenant(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(ROLLUP_SQL)
                .query((rs, rowNum) -> rs.getObject("id", UUID.class))
                .list()
                .size());
    }
}
