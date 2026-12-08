package com.tenantpulse.webhook;

import com.tenantpulse.tenancy.TenantTx;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class OutboxRepository {

    private static final String CLAIM_SQL = """
            WITH due AS MATERIALIZED (
              SELECT id FROM outbox_events
              WHERE status = 'PENDING' AND next_attempt_at <= NOW()
              ORDER BY next_attempt_at, id
              LIMIT 50 FOR UPDATE SKIP LOCKED
            )
            UPDATE outbox_events e
            SET next_attempt_at = NOW() + INTERVAL '30 seconds'
            FROM due WHERE e.id = due.id
            RETURNING e.id, e.tenant_id, e.event_type, e.payload_json::text AS raw_body,
                      e.attempt_count, e.next_attempt_at
            """;
    private static final String OWNED = " WHERE id = ? AND status = 'PENDING' "
            + "AND next_attempt_at = ? AND attempt_count = ?";

    private final JdbcClient jdbcClient;
    private final TenantTx tenantTx;

    public OutboxRepository(JdbcClient jdbcClient, TenantTx tenantTx) {
        this.jdbcClient = jdbcClient;
        this.tenantTx = tenantTx;
    }

    public record Event(UUID id, UUID tenantId, String eventType, String rawBody,
                        int attemptCount, Instant leaseUntil) {
    }

    public record Endpoint(UUID id, String url, String encryptedSecret) {
    }

    public record Failure(UUID endpointId, Integer httpStatus, String responseSnippet, String error) {
        public Failure {
            responseSnippet = truncate(responseSnippet, 1024);
            error = truncate(error, 512);
            if (error == null || error.isBlank()) {
                error = "Webhook delivery failed";
            }
        }
    }

    public List<UUID> pendingTenants() {
        return jdbcClient.sql("SELECT tenant_id FROM pending_outbox_tenants() ORDER BY tenant_id")
                .query((rs, rowNum) -> rs.getObject("tenant_id", UUID.class)).list();
    }

    /** The lease is committed before this method returns; no connection crosses into HTTP work. */
    public List<Event> claim(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(CLAIM_SQL)
                .query((rs, rowNum) -> new Event(
                        rs.getObject("id", UUID.class), rs.getObject("tenant_id", UUID.class),
                        rs.getString("event_type"), rs.getString("raw_body"), rs.getInt("attempt_count"),
                        rs.getTimestamp("next_attempt_at").toInstant())).list());
    }

    public List<Endpoint> activeEndpoints(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                        "SELECT id, url, signing_secret_enc FROM webhook_endpoints WHERE active = true ORDER BY id")
                .query((rs, rowNum) -> new Endpoint(rs.getObject("id", UUID.class),
                        rs.getString("url"), rs.getString("signing_secret_enc"))).list());
    }

    /** Zero-endpoint completion consumes no HTTP attempt. Stale lease owners cannot persist. */
    public boolean delivered(Event event, boolean attempted) {
        return tenantTx.inTenantTx(event.tenantId(), jdbc -> jdbc.sql(
                        "UPDATE outbox_events SET status = 'DELIVERED', delivered_at = NOW(), "
                                + "attempt_count = attempt_count + ?" + OWNED)
                .param(attempted ? 1 : 0).param(event.id()).param(Timestamp.from(event.leaseUntil()))
                .param(event.attemptCount()).update() == 1);
    }

    /** Fifth failure and all of its endpoint failure records commit or roll back together. */
    public boolean failed(Event event, List<Failure> failures, long retryDelayMs) {
        if (failures.isEmpty() || retryDelayMs < 0) {
            throw new IllegalArgumentException("Failure details and a non-negative retry delay are required");
        }
        int attempts = Math.addExact(event.attemptCount(), 1);
        return tenantTx.inTenantTx(event.tenantId(), jdbc -> {
            if (attempts < 5) {
                return jdbc.sql("UPDATE outbox_events SET attempt_count = ?, "
                                + "next_attempt_at = NOW() + (? * INTERVAL '1 millisecond')" + OWNED)
                        .param(attempts).param(retryDelayMs).param(event.id())
                        .param(Timestamp.from(event.leaseUntil())).param(event.attemptCount()).update() == 1;
            }
            int changed = jdbc.sql("UPDATE outbox_events SET status = 'DEAD_LETTERED', attempt_count = ?" + OWNED)
                    .param(attempts).param(event.id()).param(Timestamp.from(event.leaseUntil()))
                    .param(event.attemptCount()).update();
            if (changed == 0) {
                return false;
            }
            for (Failure failure : failures) {
                jdbc.sql("""
                        INSERT INTO webhook_dlq (tenant_id, outbox_event_id, endpoint_id, payload_json,
                                                 last_http_status, response_snippet, last_error, status)
                        VALUES (?, ?, ?, ?::jsonb, ?, ?, ?, 'PENDING')
                        """)
                        .param(event.tenantId()).param(event.id()).param(failure.endpointId()).param(event.rawBody())
                        .param(failure.httpStatus()).param(failure.responseSnippet())
                        .param(failure.error()).update();
            }
            return true;
        });
    }

    private static String truncate(String value, int max) {
        if (value == null || value.length() <= max) {
            return value;
        }
        int end = max;
        if (Character.isHighSurrogate(value.charAt(end - 1))) {
            end--;
        }
        return value.substring(0, end);
    }
}
