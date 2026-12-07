package com.tenantpulse.admin;

import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.http.HttpServletRequest;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/admin/usage")
public class UsageController {

    private static final int MAX_LIMIT = 500;

    private final TenantTx tenantTx;
    private final RbacGuard rbacGuard;

    public UsageController(TenantTx tenantTx, RbacGuard rbacGuard) {
        this.tenantTx = tenantTx;
        this.rbacGuard = rbacGuard;
    }

    @GetMapping("/events")
    public ResponseEntity<?> events(HttpServletRequest request,
            @RequestParam(name = "metric_name", required = false) String metricName,
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to,
            @RequestParam(defaultValue = "100") int limit) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        Filters filters;
        try {
            filters = Filters.parse(metricName, from, to, limit);
        } catch (InvalidFilterException exception) {
            return badRequest(exception.getMessage());
        }

        UUID tenantId = TenantContext.require();
        EventsResponse response = tenantTx.inTenantTx(tenantId, jdbc -> {
            StringBuilder sql = new StringBuilder(
                    "SELECT id::text AS id, metric_name, quantity, occurred_at, "
                            + "metadata::text AS metadata, created_at FROM usage_events WHERE 1=1");
            List<Object> params = new ArrayList<>();
            appendFilters(sql, params, filters, "occurred_at");
            sql.append(" ORDER BY occurred_at DESC, id DESC LIMIT ?");
            params.add(filters.limit());
            List<EventView> rows = jdbc.sql(sql.toString())
                    .params(params)
                    .query((rs, rowNum) -> new EventView(
                            rs.getString("id"),
                            rs.getString("metric_name"),
                            rs.getLong("quantity"),
                            rs.getTimestamp("occurred_at").toInstant().toString(),
                            rs.getString("metadata"),
                            rs.getTimestamp("created_at").toInstant().toString()))
                    .list();
            return new EventsResponse(rows);
        });
        return ResponseEntity.ok(response);
    }

    @GetMapping("/rollups")
    public ResponseEntity<?> rollups(HttpServletRequest request,
            @RequestParam(name = "metric_name", required = false) String metricName,
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to,
            @RequestParam(required = false) String granularity,
            @RequestParam(defaultValue = "100") int limit) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        Filters filters;
        Granularity grain;
        try {
            filters = Filters.parse(metricName, from, to, limit);
            grain = Granularity.parse(granularity);
        } catch (InvalidFilterException exception) {
            return badRequest(exception.getMessage());
        }

        UUID tenantId = TenantContext.require();
        RollupsResponse response = tenantTx.inTenantTx(tenantId, jdbc -> {
            // Table and column come from a fixed enum, never from request input.
            StringBuilder sql = new StringBuilder("SELECT metric_name, " + grain.column
                    + " AS bucket, total_quantity FROM " + grain.table + " WHERE 1=1");
            List<Object> params = new ArrayList<>();
            appendFilters(sql, params, filters, grain.column);
            sql.append(" ORDER BY ").append(grain.column).append(" DESC LIMIT ?");
            params.add(filters.limit());
            List<RollupView> rows = jdbc.sql(sql.toString())
                    .params(params)
                    .query((rs, rowNum) -> new RollupView(
                            rs.getString("metric_name"),
                            rs.getTimestamp("bucket").toInstant().toString(),
                            rs.getLong("total_quantity")))
                    .list();
            return new RollupsResponse(rows);
        });
        return ResponseEntity.ok(response);
    }

    private static void appendFilters(StringBuilder sql, List<Object> params,
                                      Filters filters, String timeColumn) {
        if (filters.metricName() != null) {
            sql.append(" AND metric_name = ?");
            params.add(filters.metricName());
        }
        if (filters.from() != null) {
            sql.append(" AND ").append(timeColumn).append(" >= ?");
            params.add(Timestamp.from(filters.from()));
        }
        if (filters.to() != null) {
            sql.append(" AND ").append(timeColumn).append(" < ?");
            params.add(Timestamp.from(filters.to()));
        }
    }

    private static ResponseEntity<ErrorEnvelope> badRequest(String message) {
        return ResponseEntity.badRequest().body(ErrorEnvelope.of("INVALID_USAGE_FILTER", message));
    }

    private record Filters(String metricName, Instant from, Instant to, int limit) {

        static Filters parse(String metricName, String from, String to, int limit) {
            if (limit <= 0 || limit > MAX_LIMIT) {
                throw new InvalidFilterException("limit must be between 1 and " + MAX_LIMIT);
            }
            Instant fromInstant = instant(from, "from");
            Instant toInstant = instant(to, "to");
            if (fromInstant != null && toInstant != null && fromInstant.isAfter(toInstant)) {
                throw new InvalidFilterException("from must not be after to");
            }
            String metric = metricName == null || metricName.isBlank() ? null : metricName;
            return new Filters(metric, fromInstant, toInstant, limit);
        }

        private static Instant instant(String value, String field) {
            if (value == null || value.isBlank()) {
                return null;
            }
            try {
                return Instant.parse(value);
            } catch (DateTimeParseException exception) {
                throw new InvalidFilterException(field + " must be a valid ISO-8601 instant");
            }
        }
    }

    private enum Granularity {
        HOUR("usage_rollups_hourly", "bucket_hour"),
        DAY("usage_rollups_daily", "bucket_day");

        private final String table;
        private final String column;

        Granularity(String table, String column) {
            this.table = table;
            this.column = column;
        }

        static Granularity parse(String value) {
            if (value == null) {
                throw new InvalidFilterException("granularity must be 'hour' or 'day'");
            }
            return switch (value.toLowerCase()) {
                case "hour" -> HOUR;
                case "day" -> DAY;
                default -> throw new InvalidFilterException("granularity must be 'hour' or 'day'");
            };
        }
    }

    private static class InvalidFilterException extends RuntimeException {
        InvalidFilterException(String message) {
            super(message);
        }
    }

    public record EventsResponse(List<EventView> events) {
    }

    public record RollupsResponse(List<RollupView> rollups) {
    }

    public record EventView(String id, String metric_name, long quantity, String occurred_at,
                            String metadata, String created_at) {
    }

    public record RollupView(String metric_name, String bucket, long total_quantity) {
    }
}
