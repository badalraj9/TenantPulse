package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.support.PostgresTestcontainer;
import com.tenantpulse.support.WebhookTestReceiver;
import com.tenantpulse.support.WebhookTestReceiver.CapturedRequest;
import com.tenantpulse.tenancy.JwtService;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantTx;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.Connection;
import java.sql.DriverManager;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@SpringBootTest(properties = {
        "webhook.dispatcher.enabled=false",
        "webhook.dispatcher.base-backoff-ms=1"
})
@AutoConfigureMockMvc
@ActiveProfiles("webhook-integration")
@Testcontainers
class WebhookDeliveryIT {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final UUID A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID B = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final String ENDPOINTS = "/admin/webhooks/endpoints";
    private static final String DLQ = "/admin/webhooks/dlq";
    private static final Pattern SIGNATURE = Pattern.compile("t=([0-9]+),v1=([0-9a-f]{64})");

    @Container
    static final PostgreSQLContainer<?> POSTGRES = PostgresTestcontainer.create();

    static {
        POSTGRES.start();
    }

    @DynamicPropertySource
    static void configure(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", () -> PostgresTestcontainer.RUNTIME_USER);
        registry.add("spring.datasource.password", () -> PostgresTestcontainer.RUNTIME_PASSWORD);
        registry.add("spring.flyway.url", POSTGRES::getJdbcUrl);
        registry.add("spring.flyway.user", POSTGRES::getUsername);
        registry.add("spring.flyway.password", POSTGRES::getPassword);
    }

    @Autowired
    private MockMvc mvc;
    @Autowired
    private JwtService jwt;
    @Autowired
    private TenantTx tenantTx;
    @Autowired
    private WebhookDispatcher webhookDispatcher;

    private final List<WebhookTestReceiver> receivers = new ArrayList<>();

    @BeforeEach
    void seed() throws Exception {
        try (Connection connection = superuser()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("gate1-seed.sql"));
            try (var statement = connection.createStatement()) {
                statement.executeUpdate("TRUNCATE webhook_dlq, outbox_events, webhook_endpoints");
            }
        }
    }

    @AfterEach
    void stopReceivers() {
        // Always stop(0), even when a gate assertion or request fails.
        for (WebhookTestReceiver receiver : receivers) {
            receiver.close();
        }
    }

    @Test
    void fiveFailuresReachDlqThenEditedReplaySucceedsWithIndependentHmacAndFanOut() throws Exception {
        WebhookTestReceiver failing = receiver();
        WebhookTestReceiver otherTenant = receiver();
        String firstSecret = "tenant-a-primary-secret";
        failing.respondWith(500, "failure-" + "x".repeat(2048));
        UUID endpoint = registerEndpoint(A, Role.OWNER, failing, "/primary", firstSecret, true);
        registerEndpoint(B, Role.ADMIN, otherTenant, "/tenant-b", "tenant-b-secret", true);
        JsonNode original = JSON.createObjectNode().put("invoice_id", UUID.randomUUID().toString())
                .put("amount_minor", 123L).put("message", "original-\u20b9");
        UUID originalId = enqueue(A, "invoice.generated", original);

        for (int attempt = 1; attempt <= 5; attempt++) {
            OutboxState state = dispatchAttempt(A, originalId, attempt);
            assertEquals(attempt, failing.requestCount(), "One HTTP request per failed attempt");
            assertEquals(attempt, failing.requests().size());
            assertEquals(attempt == 5 ? "DEAD_LETTERED" : "PENDING", state.status());
            assertFalse(state.hasDeliveredAt());
            assertEquals(attempt == 5 ? 1L : 0L, count(A, "webhook_dlq"));
            verifyHmac(failing.requests().get(attempt - 1), firstSecret, originalId, original, "/primary");
        }
        assertEquals(0, webhookDispatcher.dispatchOnce(), "An exhausted event must not be sent a sixth time");
        assertEquals(5, failing.requestCount());
        assertEquals(0, otherTenant.requestCount());

        JsonNode entries = json(mvc.perform(get(DLQ).header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isOk()).andReturn()).get("entries");
        assertEquals(1, entries.size());
        JsonNode dead = entries.get(0);
        UUID dlqId = UUID.fromString(dead.get("id").asText());
        assertEquals(originalId.toString(), dead.get("outboxEventId").asText());
        assertEquals(endpoint.toString(), dead.get("endpointId").asText());
        assertEquals("PENDING", dead.get("status").asText());
        assertEquals(500, dead.get("lastHttpStatus").asInt());
        assertEquals(1024, dead.get("responseSnippet").asText().length());
        assertEquals("HTTP 500", dead.get("lastError").asText());
        assertTrue(dead.get("lastError").asText().length() <= 512);
        assertEquals(JSON.readTree(original.toString()), JSON.readTree(dead.get("payloadJson").toString()));
        assertEquals("PENDING", json(mvc.perform(get(DLQ + "/" + dlqId)
                .header("Authorization", bearer(A, Role.OWNER)))
                .andExpect(status().isOk()).andReturn()).get("status").asText());

        mvc.perform(get(ENDPOINTS + "/" + endpoint).header("Authorization", bearer(B, Role.OWNER)))
                .andExpect(status().isNotFound());
        mvc.perform(get(DLQ + "/" + dlqId).header("Authorization", bearer(B, Role.ADMIN)))
                .andExpect(status().isNotFound());
        mvc.perform(post(DLQ + "/" + dlqId + "/replay").header("Authorization", bearer(B, Role.OWNER)))
                .andExpect(status().isNotFound());
        mvc.perform(put(DLQ + "/" + dlqId).header("Authorization", bearer(A, Role.VIEWER))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payload_json\":{\"forbidden\":true}}"))
                .andExpect(status().isForbidden());
        mvc.perform(post(DLQ + "/" + dlqId + "/replay").header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isForbidden());
        assertEquals(1L, count(A, "outbox_events"));

        JsonNode edited = JSON.createObjectNode().put("edited", true).put("amount_minor", 456L)
                .put("message", "edited-\u20b9-\u00e9");
        JsonNode updated = json(mvc.perform(put(DLQ + "/" + dlqId).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.writeValueAsString(Map.of("payload_json", edited))))
                .andExpect(status().isOk()).andReturn());
        assertEquals(JSON.readTree(edited.toString()), JSON.readTree(updated.get("payloadJson").toString()));
        assertEquals("PENDING", updated.get("status").asText());

        // Register a second active endpoint after exhaustion: replay must fan out to both.
        WebhookTestReceiver replayTarget = receiver();
        String secondSecret = "tenant-a-replay-secret";
        registerEndpoint(A, Role.ADMIN, replayTarget, "/replayed-fanout", secondSecret, true);
        JsonNode replay = json(mvc.perform(post(DLQ + "/" + dlqId + "/replay")
                        .header("Authorization", bearer(A, Role.OWNER)))
                .andExpect(status().isCreated()).andReturn());
        UUID replayId = UUID.fromString(replay.get("outboxEventId").asText());
        assertNotEquals(originalId, replayId);
        assertEquals("PENDING", replay.get("status").asText());
        OutboxState fresh = state(A, replayId);
        assertEquals("PENDING", fresh.status());
        assertEquals(0, fresh.attemptCount());
        assertEquals("invoice.generated", fresh.eventType());
        assertEquals(JSON.readTree(edited.toString()), JSON.readTree(fresh.payloadJson()));
        assertTrue(fresh.due());
        assertEquals("REPLAYED", json(mvc.perform(get(DLQ + "/" + dlqId)
                .header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isOk()).andReturn()).get("status").asText());
        mvc.perform(post(DLQ + "/" + dlqId + "/replay").header("Authorization", bearer(A, Role.ADMIN)))
                .andExpect(status().isConflict());
        mvc.perform(put(DLQ + "/" + dlqId).header("Authorization", bearer(A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payload_json\":{\"too_late\":true}}"))
                .andExpect(status().isConflict());
        assertEquals(2L, count(A, "outbox_events"));

        failing.respondWith(200, "ok");
        assertEquals(1, webhookDispatcher.dispatchOnce());
        OutboxState delivered = state(A, replayId);
        assertEquals("DELIVERED", delivered.status());
        assertEquals(1, delivered.attemptCount());
        assertTrue(delivered.hasDeliveredAt());
        assertEquals(6, failing.requestCount());
        assertEquals(1, replayTarget.requestCount());
        assertEquals(0, otherTenant.requestCount());
        verifyHmac(failing.requests().getLast(), firstSecret, replayId, edited, "/primary");
        verifyHmac(replayTarget.requests().getFirst(), secondSecret, replayId, edited, "/replayed-fanout");
        assertEquals(5L, failing.requests().stream().filter(request ->
                originalId.toString().equals(request.header("X-TenantPulse-Event-Id"))).count());
        assertEquals("DEAD_LETTERED", state(A, originalId).status());
        assertEquals(5, state(A, originalId).attemptCount());
        assertEquals(1L, count(A, "webhook_dlq"));
        assertEquals(0L, count(B, "outbox_events"));
        assertEquals(0, webhookDispatcher.dispatchOnce());
        assertEquals(6, failing.requestCount());
        assertEquals(1, replayTarget.requestCount());
        assertReceiversHealthy();
    }

    @Test
    void initialDeliveryFansOutOnlyToTheCurrentTenantsTwoActiveEndpoints() throws Exception {
        WebhookTestReceiver first = receiver();
        WebhookTestReceiver second = receiver();
        WebhookTestReceiver tenantB = receiver();
        WebhookTestReceiver inactive = receiver();
        String firstSecret = "first-a-secret";
        String secondSecret = "second-a-secret";
        UUID firstEndpoint = registerEndpoint(A, Role.OWNER, first, "/first", firstSecret, true);
        UUID secondEndpoint = registerEndpoint(A, Role.ADMIN, second, "/second", secondSecret, true);
        UUID bEndpoint = registerEndpoint(B, Role.OWNER, tenantB, "/other-tenant", "b-secret", true);
        registerEndpoint(A, Role.OWNER, inactive, "/disabled", "inactive-a-secret", false);
        JsonNode payload = JSON.createObjectNode().put("quantity", 7L).put("message", "fanout-\u20b9");
        UUID event = enqueue(A, "quota.threshold_reached", payload);

        assertEquals(1, webhookDispatcher.dispatchOnce());
        assertEquals("DELIVERED", state(A, event).status());
        assertEquals(1, state(A, event).attemptCount());
        assertEquals(1, first.requestCount());
        assertEquals(1, second.requestCount());
        assertEquals(0, tenantB.requestCount());
        assertEquals(0, inactive.requestCount());
        verifyHmac(first.requests().getFirst(), firstSecret, event, payload, "/first");
        verifyHmac(second.requests().getFirst(), secondSecret, event, payload, "/second");
        assertEquals(0L, count(A, "webhook_dlq"));
        assertEquals(0L, count(B, "outbox_events"));
        mvc.perform(get(ENDPOINTS + "/" + firstEndpoint).header("Authorization", bearer(B, Role.ADMIN)))
                .andExpect(status().isNotFound());
        mvc.perform(get(ENDPOINTS + "/" + secondEndpoint).header("Authorization", bearer(B, Role.OWNER)))
                .andExpect(status().isNotFound());
        mvc.perform(get(ENDPOINTS + "/" + bEndpoint).header("Authorization", bearer(B, Role.VIEWER)))
                .andExpect(status().isOk());
        assertReceiversHealthy();
    }

    private record OutboxState(String status, int attemptCount, String eventType, String payloadJson,
                               boolean due, boolean hasDeliveredAt) {
    }

    private WebhookTestReceiver receiver() throws Exception {
        WebhookTestReceiver receiver = new WebhookTestReceiver();
        receivers.add(receiver);
        return receiver;
    }

    private UUID registerEndpoint(UUID tenantId, Role role, WebhookTestReceiver receiver, String path,
                                  String secret, boolean active) throws Exception {
        JsonNode response = json(mvc.perform(post(ENDPOINTS).header("Authorization", bearer(tenantId, role))
                        .contentType(MediaType.APPLICATION_JSON).content(JSON.writeValueAsString(Map.of(
                                "url", receiver.url(path), "signing_secret", secret, "active", active))))
                .andExpect(status().isCreated()).andReturn());
        assertFalse(response.has("signing_secret"));
        assertFalse(response.has("signingSecret"));
        assertFalse(response.has("signing_secret_enc"));
        return UUID.fromString(response.get("id").asText());
    }

    private UUID enqueue(UUID tenantId, String eventType, JsonNode payload) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql("""
                INSERT INTO outbox_events (tenant_id, event_type, payload_json, status, attempt_count, next_attempt_at)
                VALUES (?, ?, ?::jsonb, 'PENDING', 0, NOW()) RETURNING id
                """).param(tenantId).param(eventType).param(payload.toString())
                .query((rs, rowNum) -> rs.getObject("id", UUID.class)).single());
    }

    private OutboxState dispatchAttempt(UUID tenantId, UUID eventId, int expectedAttempt) {
        long started = System.nanoTime();
        while (System.nanoTime() - started < Duration.ofSeconds(5).toNanos()) {
            // Honor the real stored next_attempt_at; no sleeps, forced due timestamps or fake clock.
            webhookDispatcher.dispatchOnce();
            OutboxState current = state(tenantId, eventId);
            assertTrue(current.attemptCount() <= expectedAttempt, "A dispatch pass must not skip an attempt");
            if (current.attemptCount() == expectedAttempt) {
                return current;
            }
            assertEquals("PENDING", current.status(), "Event completed before the expected failure attempt");
            Thread.yield();
        }
        throw new AssertionError("Expected webhook attempt " + expectedAttempt + " did not complete within 5 seconds");
    }

    private OutboxState state(UUID tenantId, UUID id) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql("""
                SELECT status, attempt_count, event_type, payload_json::text AS payload_json,
                       next_attempt_at <= NOW() AS due, delivered_at IS NOT NULL AS has_delivered_at
                FROM outbox_events WHERE id = ?
                """).param(id).query((rs, rowNum) -> new OutboxState(rs.getString("status"),
                rs.getInt("attempt_count"), rs.getString("event_type"), rs.getString("payload_json"),
                rs.getBoolean("due"), rs.getBoolean("has_delivered_at"))).single());
    }

    private long count(UUID tenantId, String table) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql("SELECT COUNT(*) FROM " + table)
                .query(Long.class).single());
    }

    private static void verifyHmac(CapturedRequest request, String secret, UUID eventId,
                                   JsonNode expectedPayload, String path) throws Exception {
        assertEquals("POST", request.method());
        assertEquals(path, request.path());
        assertEquals("application/json", request.header("Content-Type"));
        assertEquals(eventId.toString(), request.header("X-TenantPulse-Event-Id"));
        String signature = request.header("X-TenantPulse-Signature");
        assertNotNull(signature);
        var parsed = SIGNATURE.matcher(signature);
        assertTrue(parsed.matches(), "Signature must contain epoch seconds and lowercase SHA-256 hex");
        assertTrue(Long.parseLong(parsed.group(1)) > 0);
        byte[] raw = request.rawBody();
        String rawReceivedUtf8Body = new String(raw, StandardCharsets.UTF_8);
        assertArrayEquals(raw, rawReceivedUtf8Body.getBytes(StandardCharsets.UTF_8));
        assertEquals(JSON.readTree(expectedPayload.toString()), JSON.readTree(rawReceivedUtf8Body));

        // Independent verifier: never call the production signer or serialize expectedPayload here.
        Mac independent = Mac.getInstance("HmacSHA256");
        independent.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        independent.update((parsed.group(1) + ".").getBytes(StandardCharsets.UTF_8));
        byte[] expected = independent.doFinal(raw);
        assertTrue(MessageDigest.isEqual(expected, HexFormat.of().parseHex(parsed.group(2))),
                "HMAC must authenticate the exact bytes received by HTTP");
    }

    private void assertReceiversHealthy() {
        for (WebhookTestReceiver receiver : receivers) {
            assertTrue(receiver.failures().isEmpty(), "Loopback receiver must finish every request without an IO failure");
        }
    }

    private String bearer(UUID tenantId, Role role) {
        return "Bearer " + jwt.issue(tenantId, "gate5@test", role);
    }

    private static JsonNode json(MvcResult result) throws Exception {
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private static Connection superuser() throws Exception {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }
}
