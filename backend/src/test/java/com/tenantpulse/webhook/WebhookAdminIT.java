package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.support.PostgresTestcontainer;
import com.tenantpulse.tenancy.JwtService;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantTx;
import java.sql.Connection;
import java.sql.DriverManager;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("webhook-integration")
@Testcontainers
class WebhookAdminIT {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final UUID A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID B = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final String ENDPOINTS = "/admin/webhooks/endpoints";
    private static final String DLQ = "/admin/webhooks/dlq";
    private static final String SECRET = "original-webhook-signing-secret";
    private static final String ROTATED = "rotated-webhook-signing-secret";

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
    private JdbcClient jdbcClient;
    @Autowired
    private SecretCipher cipher;
    @Autowired
    private DlqRepository dlqRepository;

    @BeforeEach
    void seed() throws Exception {
        try (Connection connection = superuser()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("gate1-seed.sql"));
            try (var statement = connection.createStatement()) {
                statement.executeUpdate("TRUNCATE webhook_dlq, outbox_events, webhook_endpoints");
            }
        }
    }

    @Test
    void secretsAreEncryptedPreservedWhenAbsentAndRotatedWithoutResponseLeaks() throws Exception {
        assertEquals("tenantpulse_app", jdbcClient.sql("SELECT current_user").query(String.class).single());
        MvcResult created = create(A, Role.OWNER, "https://receiver.test/first", SECRET);
        UUID id = UUID.fromString(json(created).get("id").asText());
        String encrypted = encrypted(A, id);
        assertNotEquals(SECRET, encrypted);
        assertEquals(SECRET, cipher.decrypt(encrypted));
        noSecrets(created, SECRET, encrypted);

        MvcResult preserved = mvc.perform(put(ENDPOINTS + "/" + id).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"https://receiver.test/updated\",\"active\":false}"))
                .andExpect(status().isOk()).andReturn();
        assertFalse(json(preserved).get("active").asBoolean());
        assertEquals(encrypted, encrypted(A, id));
        noSecrets(preserved, SECRET, encrypted);

        mvc.perform(put(ENDPOINTS + "/" + id).header("Authorization", bearer(A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"https://receiver.test/updated\",\"signing_secret\":null}"))
                .andExpect(status().isOk());
        assertEquals(encrypted, encrypted(A, id));

        MvcResult rotated = mvc.perform(put(ENDPOINTS + "/" + id).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content(JSON.writeValueAsString(Map.of(
                                "url", "https://receiver.test/updated", "signingSecret", ROTATED, "active", true))))
                .andExpect(status().isOk()).andReturn();
        String newEncrypted = encrypted(A, id);
        assertNotEquals(encrypted, newEncrypted);
        assertEquals(ROTATED, cipher.decrypt(newEncrypted));
        noSecrets(rotated, SECRET, ROTATED, encrypted, newEncrypted);
        noSecrets(mvc.perform(get(ENDPOINTS).header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isOk()).andReturn(), SECRET, ROTATED, newEncrypted);
    }

    @Test
    void duplicateUrlsMissingIdsAndReferencedDeletesHaveStableErrors() throws Exception {
        UUID first = id(create(A, Role.ADMIN, "https://receiver.test/one", SECRET));
        UUID second = id(create(A, Role.OWNER, "https://receiver.test/two", SECRET));
        mvc.perform(post(ENDPOINTS).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content(JSON.writeValueAsString(Map.of(
                                "url", "https://receiver.test/one", "signing_secret", SECRET))))
                .andExpect(status().isConflict());
        mvc.perform(put(ENDPOINTS + "/" + second).header("Authorization", bearer(A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"url\":\"https://receiver.test/one\"}"))
                .andExpect(status().isConflict());
        assertEquals("https://receiver.test/two", json(mvc.perform(get(ENDPOINTS + "/" + second)
                .header("Authorization", bearer(A, Role.VIEWER))).andReturn()).get("url").asText());

        UUID missing = UUID.randomUUID();
        mvc.perform(get(ENDPOINTS + "/" + missing).header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isNotFound());
        mvc.perform(put(ENDPOINTS + "/" + missing).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"url\":\"https://receiver.test/missing\"}"))
                .andExpect(status().isNotFound());
        mvc.perform(delete(ENDPOINTS + "/" + missing).header("Authorization", bearer(A, Role.OWNER)))
                .andExpect(status().isNotFound());

        seedDlq(A, first);
        mvc.perform(delete(ENDPOINTS + "/" + first).header("Authorization", bearer(A, Role.ADMIN)))
                .andExpect(status().isConflict());
        assertEquals(1L, count(A, "webhook_dlq"));
        mvc.perform(delete(ENDPOINTS + "/" + second).header("Authorization", bearer(A, Role.OWNER)))
                .andExpect(status().isNoContent());
        mvc.perform(get(ENDPOINTS + "/" + second).header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isNotFound());
    }

    @Test
    void readsAllowAllRolesAndViewerMutationsAreForbidden() throws Exception {
        UUID endpoint = id(create(A, Role.OWNER, "https://receiver.test/a", SECRET));
        Seed history = seedDlq(A, endpoint);
        for (Role role : Role.values()) {
            mvc.perform(get(ENDPOINTS).header("Authorization", bearer(A, role))).andExpect(status().isOk());
            mvc.perform(get(ENDPOINTS + "/" + endpoint).header("Authorization", bearer(A, role)))
                    .andExpect(status().isOk());
            mvc.perform(get(DLQ).header("Authorization", bearer(A, role))).andExpect(status().isOk());
            mvc.perform(get(DLQ + "/" + history.dlqId()).header("Authorization", bearer(A, role)))
                    .andExpect(status().isOk());
        }
        mvc.perform(post(ENDPOINTS).header("Authorization", bearer(A, Role.VIEWER))
                        .contentType(MediaType.APPLICATION_JSON).content(JSON.writeValueAsString(Map.of(
                                "url", "https://receiver.test/forbidden", "signing_secret", SECRET))))
                .andExpect(status().isForbidden());
        mvc.perform(put(ENDPOINTS + "/" + endpoint).header("Authorization", bearer(A, Role.VIEWER))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"url\":\"https://receiver.test/change\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(delete(ENDPOINTS + "/" + endpoint).header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isForbidden());
        mvc.perform(put(DLQ + "/" + history.dlqId()).header("Authorization", bearer(A, Role.VIEWER))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payload_json\":{\"changed\":true}}"))
                .andExpect(status().isForbidden());
        mvc.perform(post(DLQ + "/" + history.dlqId() + "/replay").header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isForbidden());
        assertEquals(1L, count(A, "webhook_endpoints"));
        assertEquals(1L, count(A, "outbox_events"));
        assertEquals("PENDING", dlqRepository.find(A, history.dlqId()).status());
    }

    @Test
    void anotherTenantCannotReadOrMutateEndpointsOrDlqEntries() throws Exception {
        UUID endpoint = id(create(A, Role.OWNER, "https://receiver.test/a", SECRET));
        Seed history = seedDlq(A, endpoint);
        assertEquals(0, json(mvc.perform(get(ENDPOINTS).header("Authorization", bearer(B, Role.VIEWER)))
                .andExpect(status().isOk()).andReturn()).get("endpoints").size());
        assertEquals(0, json(mvc.perform(get(DLQ).header("Authorization", bearer(B, Role.VIEWER)))
                .andExpect(status().isOk()).andReturn()).get("entries").size());
        mvc.perform(get(ENDPOINTS + "/" + endpoint).header("Authorization", bearer(B, Role.OWNER)))
                .andExpect(status().isNotFound());
        mvc.perform(put(ENDPOINTS + "/" + endpoint).header("Authorization", bearer(B, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"url\":\"https://receiver.test/forged\"}"))
                .andExpect(status().isNotFound());
        mvc.perform(delete(ENDPOINTS + "/" + endpoint).header("Authorization", bearer(B, Role.OWNER)))
                .andExpect(status().isNotFound());
        mvc.perform(get(DLQ + "/" + history.dlqId()).header("Authorization", bearer(B, Role.VIEWER)))
                .andExpect(status().isNotFound());
        mvc.perform(put(DLQ + "/" + history.dlqId()).header("Authorization", bearer(B, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payload_json\":{}}"))
                .andExpect(status().isNotFound());
        mvc.perform(post(DLQ + "/" + history.dlqId() + "/replay").header("Authorization", bearer(B, Role.OWNER)))
                .andExpect(status().isNotFound());
        assertEquals(0L, count(B, "outbox_events"));
        assertEquals("PENDING", dlqRepository.find(A, history.dlqId()).status());
    }

    @Test
    void editedPayloadAndOriginalEventTypeAreCopiedToExactlyOneFreshPendingReplay() throws Exception {
        UUID endpoint = id(create(A, Role.ADMIN, "https://receiver.test/a", SECRET));
        Seed history = seedDlq(A, endpoint);
        mvc.perform(put(DLQ + "/" + history.dlqId()).header("Authorization", bearer(A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payload_json\":{\"edited\":1}}"))
                .andExpect(status().isOk());
        mvc.perform(put(DLQ + "/" + history.dlqId()).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payloadJson\":{\"edited\":2}}"))
                .andExpect(status().isOk());
        JsonNode replay = json(mvc.perform(post(DLQ + "/" + history.dlqId() + "/replay")
                .header("Authorization", bearer(A, Role.ADMIN))).andExpect(status().isCreated()).andReturn());
        UUID replayId = UUID.fromString(replay.get("outboxEventId").asText());
        assertNotEquals(history.outboxId(), replayId);
        ReplayState stored = tenantTx.inTenantTx(A, jdbc -> jdbc.sql("""
                SELECT event_type, payload_json::text AS payload_json, status, attempt_count,
                       next_attempt_at <= NOW() AS due FROM outbox_events WHERE id = ?
                """).param(replayId).query((rs, rowNum) -> new ReplayState(rs.getString("event_type"),
                rs.getString("payload_json"), rs.getString("status"), rs.getInt("attempt_count"), rs.getBoolean("due")))
                .single());
        assertEquals("custom.test.event", stored.eventType());
        assertEquals(JSON.readTree("{\"edited\":2}"), JSON.readTree(stored.payloadJson()));
        assertEquals("PENDING", stored.status());
        assertEquals(0, stored.attemptCount());
        assertTrue(stored.due());
        assertEquals("REPLAYED", dlqRepository.find(A, history.dlqId()).status());
        mvc.perform(post(DLQ + "/" + history.dlqId() + "/replay").header("Authorization", bearer(A, Role.OWNER)))
                .andExpect(status().isConflict());
        mvc.perform(put(DLQ + "/" + history.dlqId()).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payload_json\":{\"forged\":true}}"))
                .andExpect(status().isConflict());
        assertEquals(2L, count(A, "outbox_events"));
        assertEquals(JSON.readTree("{\"edited\":2}"), dlqRepository.find(A, history.dlqId()).payloadJson());
    }

    @Test
    void concurrentReplayRequestsEnqueueOnlyOnce() throws Exception {
        UUID endpoint = id(create(A, Role.OWNER, "https://receiver.test/a", SECRET));
        Seed history = seedDlq(A, endpoint);
        List<Integer> statuses = new ArrayList<>();
        try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<Integer>> requests = new ArrayList<>();
            for (int i = 0; i < 8; i++) {
                requests.add(workers.submit(() -> mvc.perform(post(DLQ + "/" + history.dlqId() + "/replay")
                                .header("Authorization", bearer(A, Role.ADMIN)))
                        .andReturn().getResponse().getStatus()));
            }
            for (var request : requests) {
                statuses.add(request.get());
            }
        }
        assertEquals(1L, statuses.stream().filter(code -> code == 201).count());
        assertEquals(7L, statuses.stream().filter(code -> code == 409).count());
        assertEquals(2L, count(A, "outbox_events"));
        assertEquals("REPLAYED", dlqRepository.find(A, history.dlqId()).status());
    }

    @Test
    void replayAndTransitionRollBackTogetherWithTheEnclosingTransaction() throws Exception {
        UUID endpoint = id(create(A, Role.OWNER, "https://receiver.test/a", SECRET));
        Seed history = seedDlq(A, endpoint);
        assertThrows(IllegalStateException.class, () -> tenantTx.inTenantTx(A, jdbc -> {
            dlqRepository.replay(A, history.dlqId());
            throw new IllegalStateException("intentional rollback");
        }));
        assertEquals("PENDING", dlqRepository.find(A, history.dlqId()).status());
        assertEquals(1L, count(A, "outbox_events"));
        mvc.perform(post(DLQ + "/" + history.dlqId() + "/replay").header("Authorization", bearer(A, Role.OWNER)))
                .andExpect(status().isCreated());
        assertEquals(2L, count(A, "outbox_events"));
    }

    @Test
    void invalidJsonUrlsAndMissingDlqIdsDoNotMutateState() throws Exception {
        UUID endpoint = id(create(A, Role.OWNER, "https://receiver.test/a", SECRET));
        Seed history = seedDlq(A, endpoint);
        mvc.perform(post(ENDPOINTS).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"url\":\"ftp://receiver.test\",\"signing_secret\":\"s\"}"))
                .andExpect(status().isBadRequest());
        mvc.perform(put(DLQ + "/" + history.dlqId()).header("Authorization", bearer(A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payload_json\":{broken}}"))
                .andExpect(status().isBadRequest());
        assertEquals(JSON.readTree("{\"original\":7}"), dlqRepository.find(A, history.dlqId()).payloadJson());
        UUID missing = UUID.randomUUID();
        mvc.perform(get(DLQ + "/" + missing).header("Authorization", bearer(A, Role.VIEWER)))
                .andExpect(status().isNotFound());
        mvc.perform(put(DLQ + "/" + missing).header("Authorization", bearer(A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"payload_json\":{}}"))
                .andExpect(status().isNotFound());
        mvc.perform(post(DLQ + "/" + missing + "/replay").header("Authorization", bearer(A, Role.OWNER)))
                .andExpect(status().isNotFound());
        assertEquals(1L, count(A, "outbox_events"));
        assertEquals(1L, count(A, "webhook_endpoints"));
    }

    @Test
    void webhookAdminRoutesRequireAuthentication() throws Exception {
        mvc.perform(get(ENDPOINTS)).andExpect(status().isUnauthorized());
        mvc.perform(get(DLQ)).andExpect(status().isUnauthorized());
        mvc.perform(post(ENDPOINTS).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"https://receiver.test/a\",\"signing_secret\":\"s\"}"))
                .andExpect(status().isUnauthorized());
    }

    private record Seed(UUID outboxId, UUID dlqId) {
    }

    private record ReplayState(String eventType, String payloadJson, String status, int attemptCount, boolean due) {
    }

    private Seed seedDlq(UUID tenantId, UUID endpointId) throws Exception {
        UUID outboxId = UUID.randomUUID();
        UUID dlqId = UUID.randomUUID();
        try (Connection connection = superuser()) {
            try (var statement = connection.prepareStatement("""
                    INSERT INTO outbox_events (id, tenant_id, event_type, payload_json, status, attempt_count)
                    VALUES (?, ?, 'custom.test.event', '{"original":7}'::jsonb, 'DEAD_LETTERED', 5)
                    """)) {
                statement.setObject(1, outboxId);
                statement.setObject(2, tenantId);
                statement.executeUpdate();
            }
            try (var statement = connection.prepareStatement("""
                    INSERT INTO webhook_dlq (id, tenant_id, outbox_event_id, endpoint_id, payload_json,
                                             last_http_status, response_snippet, last_error, status)
                    VALUES (?, ?, ?, ?, '{"original":7}'::jsonb, 503, 'down', 'HTTP 503', 'PENDING')
                    """)) {
                statement.setObject(1, dlqId);
                statement.setObject(2, tenantId);
                statement.setObject(3, outboxId);
                statement.setObject(4, endpointId);
                statement.executeUpdate();
            }
        }
        return new Seed(outboxId, dlqId);
    }

    private MvcResult create(UUID tenantId, Role role, String url, String secret) throws Exception {
        return mvc.perform(post(ENDPOINTS).header("Authorization", bearer(tenantId, role))
                        .contentType(MediaType.APPLICATION_JSON).content(JSON.writeValueAsString(Map.of(
                                "url", url, "signing_secret", secret))))
                .andExpect(status().isCreated()).andReturn();
    }

    private String encrypted(UUID tenantId, UUID id) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql("SELECT signing_secret_enc FROM webhook_endpoints WHERE id = ?")
                .param(id).query(String.class).single());
    }

    private long count(UUID tenantId, String table) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql("SELECT COUNT(*) FROM " + table).query(Long.class).single());
    }

    private String bearer(UUID tenantId, Role role) {
        return "Bearer " + jwt.issue(tenantId, "webhook-admin@test", role);
    }

    private static JsonNode json(MvcResult result) throws Exception {
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private static UUID id(MvcResult result) throws Exception {
        return UUID.fromString(json(result).get("id").asText());
    }

    private static void noSecrets(MvcResult result, String... values) throws Exception {
        JsonNode node = json(result);
        for (String name : List.of("signing_secret", "signingSecret", "signing_secret_enc", "signingSecretEnc")) {
            assertNull(node.findValue(name));
        }
        for (String value : values) {
            assertFalse(result.getResponse().getContentAsString().contains(value));
        }
    }

    private static Connection superuser() throws Exception {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }
}
