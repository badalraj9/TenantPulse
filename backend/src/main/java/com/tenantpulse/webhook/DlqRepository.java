package com.tenantpulse.webhook;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.tenancy.TenantTx;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class DlqRepository {

    private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
    private static final String COLUMNS = "id, outbox_event_id, endpoint_id, payload_json, last_http_status, "
            + "response_snippet, last_error, status, failed_at";
    private static final RowMapper<Entry> MAPPER = (rs, rowNum) -> new Entry(
            rs.getObject("id", UUID.class), rs.getObject("outbox_event_id", UUID.class),
            rs.getObject("endpoint_id", UUID.class), parsePayload(rs.getString("payload_json")),
            rs.getObject("last_http_status", Integer.class), rs.getString("response_snippet"),
            rs.getString("last_error"), rs.getString("status"), rs.getTimestamp("failed_at").toInstant());
    private final TenantTx tenantTx;

    public DlqRepository(TenantTx tenantTx) {
        this.tenantTx = tenantTx;
    }

    public record Entry(UUID id, UUID outboxEventId, UUID endpointId, JsonNode payloadJson,
                        Integer lastHttpStatus, String responseSnippet, String lastError, String status,
                        Instant failedAt) {
    }

    public record Replay(UUID outboxEventId, String status) {
    }

    public static class NotFoundException extends RuntimeException {
        public NotFoundException() {
            super("Webhook DLQ entry not found");
        }
    }

    public static class ConflictException extends RuntimeException {
        public ConflictException() {
            super("Webhook DLQ entry has already been replayed");
        }
    }

    public static class InvalidPayloadException extends RuntimeException {
        public InvalidPayloadException() {
            super("payload_json must contain valid JSON");
        }
    }

    public List<Entry> list(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                "SELECT " + COLUMNS + " FROM webhook_dlq ORDER BY failed_at DESC, id").query(MAPPER).list());
    }

    public Entry find(UUID tenantId, UUID id) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                "SELECT " + COLUMNS + " FROM webhook_dlq WHERE id = ?")
                .param(id).query(MAPPER).optional().orElseThrow(NotFoundException::new));
    }

    public Entry edit(UUID tenantId, UUID id, String payloadJson) {
        parsePayload(payloadJson);
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                "UPDATE webhook_dlq SET payload_json = ?::jsonb WHERE id = ? AND status = 'PENDING' RETURNING " + COLUMNS)
                .param(payloadJson).param(id).query(MAPPER).optional().orElseThrow(() -> missingOrReplayed(jdbc, id)));
    }

    /** Conditional transition serializes concurrent edits/replays; insert and transition share TenantTx. */
    public Replay replay(UUID tenantId, UUID id) {
        return tenantTx.inTenantTx(tenantId, jdbc -> {
            ReplaySource source = jdbc.sql("""
                    UPDATE webhook_dlq SET status = 'REPLAYED'
                    WHERE id = ? AND status = 'PENDING'
                    RETURNING outbox_event_id, payload_json::text AS payload_json
                    """).param(id).query((rs, rowNum) -> new ReplaySource(
                    rs.getObject("outbox_event_id", UUID.class), rs.getString("payload_json")))
                    .optional().orElseThrow(() -> missingOrReplayed(jdbc, id));
            String eventType = jdbc.sql("SELECT event_type FROM outbox_events WHERE id = ?")
                    .param(source.outboxEventId()).query(String.class).optional().orElseThrow(NotFoundException::new);
            UUID newId = jdbc.sql("""
                    INSERT INTO outbox_events (tenant_id, event_type, payload_json, status, attempt_count, next_attempt_at)
                    VALUES (?, ?, ?::jsonb, 'PENDING', 0, NOW()) RETURNING id
                    """).param(tenantId).param(eventType).param(source.payloadJson())
                    .query((rs, rowNum) -> rs.getObject("id", UUID.class)).single();
            return new Replay(newId, "PENDING");
        });
    }

    private record ReplaySource(UUID outboxEventId, String payloadJson) {
    }

    private static RuntimeException missingOrReplayed(JdbcClient jdbc, UUID id) {
        boolean exists = jdbc.sql("SELECT id FROM webhook_dlq WHERE id = ?").param(id)
                .query(UUID.class).optional().isPresent();
        return exists ? new ConflictException() : new NotFoundException();
    }

    private static JsonNode parsePayload(String value) {
        if (value == null) {
            throw new InvalidPayloadException();
        }
        try {
            JsonNode node = JSON.readTree(value);
            if (node == null || node.isMissingNode()) {
                throw new InvalidPayloadException();
            }
            return node;
        } catch (JsonProcessingException exception) {
            throw new InvalidPayloadException();
        }
    }
}
