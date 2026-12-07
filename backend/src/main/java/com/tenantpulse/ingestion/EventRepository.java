package com.tenantpulse.ingestion;

import com.tenantpulse.tenancy.TenantTx;
import java.sql.Timestamp;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
public class EventRepository {

    private final TenantTx tenantTx;

    public EventRepository(TenantTx tenantTx) {
        this.tenantTx = tenantTx;
    }

    public List<UUID> insert(UUID tenantId, List<Event> events) {
        StringBuilder sql = new StringBuilder(
                "INSERT INTO usage_events (tenant_id, idempotency_key, metric_name, quantity, occurred_at, metadata) VALUES ");
        for (int i = 0; i < events.size(); i++) {
            if (i > 0) {
                sql.append(", ");
            }
            sql.append("(?, ?, ?, ?, ?, ?::jsonb)");
        }
        sql.append(" ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id");

        Object[] params = new Object[events.size() * 6];
        int index = 0;
        for (Event event : events) {
            params[index++] = tenantId;
            params[index++] = event.idempotencyKey();
            params[index++] = event.metricName();
            params[index++] = event.quantity();
            params[index++] = event.occurredAt();
            params[index++] = event.metadata();
        }

        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(sql.toString())
                .params(params)
                .query((rs, rowNum) -> rs.getObject("id", UUID.class))
                .list());
    }

    public UsageTotals totals(UUID tenantId, YearMonth period) {
        Timestamp start = Timestamp.from(period.atDay(1).atStartOfDay(ZoneOffset.UTC).toInstant());
        Timestamp end = Timestamp.from(period.plusMonths(1).atDay(1).atStartOfDay(ZoneOffset.UTC).toInstant());
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                        "SELECT t.monthly_quota AS monthly_quota, "
                                + "COALESCE(SUM(d.total_quantity), 0) AS usage_total "
                                + "FROM tenants t "
                                + "LEFT JOIN usage_rollups_daily d "
                                + "  ON d.tenant_id = t.id "
                                + " AND d.bucket_day >= ? AND d.bucket_day < ? "
                                + "WHERE t.id = ? "
                                + "GROUP BY t.monthly_quota")
                .param(start)
                .param(end)
                .param(tenantId)
                .query((rs, rowNum) -> new UsageTotals(
                        rs.getLong("monthly_quota"),
                        rs.getLong("usage_total")))
                .single());
    }

    public record Event(String idempotencyKey, String metricName, long quantity,
                        Timestamp occurredAt, String metadata) {
    }

    public record UsageTotals(long monthly_quota, long usage_total) {
    }
}
