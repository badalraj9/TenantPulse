package com.tenantpulse.ingestion;

import com.fasterxml.jackson.databind.JsonNode;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.web.ErrorEnvelope;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class EventController {

    private static final int MAX_BATCH = 500;

    private final EventRepository repository;

    public EventController(EventRepository repository) {
        this.repository = repository;
    }

    @PostMapping("/v1/events")
    public ResponseEntity<?> ingest(@RequestBody(required = false) JsonNode body) {
        JsonNode events = body != null && body.has("events") ? body.get("events") : body;
        if (events == null || !events.isArray() || events.isEmpty()) {
            return badRequest("events must be a non-empty array");
        }
        if (events.size() > MAX_BATCH) {
            return badRequest("events must contain at most " + MAX_BATCH + " items");
        }

        List<EventRepository.Event> parsed = new ArrayList<>();
        for (int i = 0; i < events.size(); i++) {
            try {
                parsed.add(parseEvent(events.get(i)));
            } catch (InvalidEventException exception) {
                return badRequest("events[" + i + "]." + exception.getMessage());
            }
        }

        UUID tenantId = TenantContext.require();
        int accepted = repository.insert(tenantId, parsed).size();
        return ResponseEntity.ok(new IngestResponse(accepted, events.size() - accepted));
    }

    @GetMapping("/v1/usage/summary")
    public UsageSummary summary() {
        UUID tenantId = TenantContext.require();
        YearMonth period = YearMonth.now(ZoneOffset.UTC);
        EventRepository.UsageTotals totals = repository.totals(tenantId, period);
        long remaining = Math.max(0L, totals.monthly_quota() - totals.usage_total());
        return new UsageSummary(period.toString(), totals.monthly_quota(), totals.usage_total(), remaining);
    }

    private static EventRepository.Event parseEvent(JsonNode node) {
        if (node == null || !node.isObject()) {
            throw new InvalidEventException("must be an object");
        }

        String idempotencyKey = text(node, "idempotency_key");
        if (idempotencyKey.isBlank()) {
            throw new InvalidEventException("idempotency_key must not be blank");
        }

        String metricName = text(node, "metric_name");
        if (metricName.isBlank()) {
            throw new InvalidEventException("metric_name must not be blank");
        }

        JsonNode quantityNode = node.get("quantity");
        if (quantityNode == null || !quantityNode.isIntegralNumber() || !quantityNode.canConvertToLong()
                || quantityNode.longValue() < 0) {
            throw new InvalidEventException("quantity must be a non-negative long");
        }

        String timestamp = text(node, "timestamp_utc");
        Instant occurredAt;
        try {
            occurredAt = Instant.parse(timestamp);
        } catch (DateTimeParseException exception) {
            throw new InvalidEventException("timestamp_utc must be a valid ISO-8601 UTC instant");
        }

        JsonNode metadata = node.get("metadata");
        String metadataJson = metadata == null || metadata.isNull() ? "{}" : metadata.toString();
        return new EventRepository.Event(idempotencyKey, metricName, quantityNode.longValue(),
                Timestamp.from(occurredAt), metadataJson);
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || !value.isTextual()) {
            throw new InvalidEventException(field + " is required");
        }
        return value.textValue();
    }

    private static ResponseEntity<ErrorEnvelope> badRequest(String message) {
        return ResponseEntity.badRequest().body(ErrorEnvelope.of("INVALID_EVENTS", message));
    }

    public record IngestResponse(int accepted, int duplicates) {
    }

    public record UsageSummary(String period, long monthly_quota, long usage_total, long remaining_quota) {
    }

    private static class InvalidEventException extends RuntimeException {
        InvalidEventException(String message) {
            super(message);
        }
    }
}
