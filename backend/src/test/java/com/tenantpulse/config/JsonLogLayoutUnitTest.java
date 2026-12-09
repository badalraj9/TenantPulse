package com.tenantpulse.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.classic.spi.LoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxy;
import ch.qos.logback.classic.util.LogbackMDCAdapter;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;
import org.junit.jupiter.api.Test;

class JsonLogLayoutUnitTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private final JsonLogLayout layout = new JsonLogLayout();

    @Test
    void emitsOneJsonLineWithAllRequiredFields() throws Exception {
        LoggingEvent event = event("hello");
        event.setMDCPropertyMap(Map.of(
                "request_id", "req-1", "tenant_id", "tenant-1", "latency_ms", "12"));

        String line = layout.doLayout(event);

        assertTrue(line.endsWith("\n"));
        assertEquals(1, line.lines().count());
        JsonNode node = JSON.readTree(line);
        assertEquals("2023-11-14T22:13:20.123Z", node.get("timestamp").asText());
        assertEquals("INFO", node.get("level").asText());
        assertEquals("req-1", node.get("request_id").asText());
        assertEquals("tenant-1", node.get("tenant_id").asText());
        assertEquals(12L, node.get("latency_ms").asLong());
        assertEquals("hello", node.get("message").asText());
    }

    @Test
    void missingMdcFieldsAreJsonNull() throws Exception {
        JsonNode node = JSON.readTree(layout.doLayout(event("plain")));

        assertTrue(node.get("request_id").isNull());
        assertTrue(node.get("tenant_id").isNull());
        assertTrue(node.get("latency_ms").isNull());
    }

    @Test
    void escapesMessageAndStackTraceIntoSingleLine() throws Exception {
        String hostile = "quote \" backslash \\ newline \n carriage \r tab \t control \u0001";
        LoggingEvent event = event(hostile);
        event.setThrowableProxy(new ThrowableProxy(new IllegalStateException("boom")));

        String line = layout.doLayout(event);

        assertFalse(line.substring(0, line.length() - 1).contains("\n"));
        assertEquals(1, line.lines().count());
        JsonNode node = JSON.readTree(line);
        assertTrue(node.get("message").asText().startsWith(hostile));
        assertTrue(node.get("message").asText().contains("IllegalStateException"));
    }

    private static LoggingEvent event(String message) {
        LoggerContext context = new LoggerContext();
        context.setMDCAdapter(new LogbackMDCAdapter());
        LoggingEvent event = new LoggingEvent();
        event.setLoggerContext(context);
        event.setTimeStamp(1_700_000_000_123L);
        event.setLevel(Level.INFO);
        event.setMessage(message);
        return event;
    }
}
