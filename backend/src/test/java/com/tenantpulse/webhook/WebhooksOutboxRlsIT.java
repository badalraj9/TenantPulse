package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.tenantpulse.support.PostgresTestcontainer;
import com.tenantpulse.tenancy.TenantTx;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@SpringBootTest
@ActiveProfiles("webhook-integration")
@Testcontainers
class WebhooksOutboxRlsIT {

    private static final UUID TENANT_A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID TENANT_B = UUID.fromString("22222222-2222-2222-2222-222222222222");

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
    private JdbcClient jdbcClient;

    @Autowired
    private TenantTx tenantTx;

    @BeforeEach
    void seed() throws Exception {
        try (Connection connection = superuser()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("gate1-seed.sql"));
            try (Statement statement = connection.createStatement()) {
                statement.executeUpdate("TRUNCATE webhook_dlq, outbox_events, webhook_endpoints");
            }
            for (UUID tenantId : List.of(TENANT_A, TENANT_B)) {
                try (PreparedStatement statement = connection.prepareStatement(
                        "INSERT INTO webhook_endpoints (id, tenant_id, url, signing_secret_enc) "
                                + "VALUES (?, ?, ?, ?)")) {
                    statement.setObject(1, endpointId(tenantId));
                    statement.setObject(2, tenantId);
                    statement.setString(3, "https://receiver.test/" + tenantId);
                    statement.setString(4, "BASE64ENC");
                    statement.executeUpdate();
                }
                try (PreparedStatement statement = connection.prepareStatement(
                        "INSERT INTO outbox_events (id, tenant_id, event_type, payload_json) "
                                + "VALUES (?, ?, 'invoice.generated', ?::jsonb)")) {
                    statement.setObject(1, outboxId(tenantId));
                    statement.setObject(2, tenantId);
                    statement.setString(3, "{\"tenant\":\"" + tenantId + "\"}");
                    statement.executeUpdate();
                }
                try (PreparedStatement statement = connection.prepareStatement(
                        "INSERT INTO webhook_dlq (id, tenant_id, outbox_event_id, endpoint_id, "
                                + "payload_json, last_error) VALUES (?, ?, ?, ?, ?::jsonb, ?)")) {
                    statement.setObject(1, dlqId(tenantId));
                    statement.setObject(2, tenantId);
                    statement.setObject(3, outboxId(tenantId));
                    statement.setObject(4, endpointId(tenantId));
                    statement.setString(5, "{\"tenant\":\"" + tenantId + "\"}");
                    statement.setString(6, "connection refused");
                    statement.executeUpdate();
                }
            }
        }
    }

    @Test
    void runtimePoolIsNonSuperuserAndV4TablesHaveRlsEnabledAndForced() {
        assertEquals("tenantpulse_app", jdbcClient.sql("SELECT current_user").query(String.class).single());

        List<Map<String, Object>> audit = jdbcClient
                .sql("SELECT relname AS table_name, relrowsecurity AS rls, "
                        + "relforcerowsecurity AS force_rls FROM pg_class "
                        + "WHERE relname IN ('webhook_endpoints', 'outbox_events', 'webhook_dlq') "
                        + "AND relnamespace = 'public'::regnamespace")
                .query((rs, rowNum) -> Map.<String, Object>of(
                        "table_name", rs.getString("table_name"),
                        "rls", rs.getBoolean("rls"),
                        "force_rls", rs.getBoolean("force_rls")))
                .list();

        assertEquals(3, audit.size());
        for (Map<String, Object> table : audit) {
            assertTrue((Boolean) table.get("rls"), table.get("table_name") + " missing ENABLE ROW LEVEL SECURITY");
            assertTrue((Boolean) table.get("force_rls"), table.get("table_name") + " missing FORCE ROW LEVEL SECURITY");
        }
    }

    @Test
    void crossTenantUnfilteredSelectReturnsZeroRowsFromTheOtherTenant() {
        for (UUID tenantId : List.of(TENANT_A, TENANT_B)) {
            UUID tenant = tenantId;
            List<UUID> endpoints = tenantTx.inTenantTx(tenant, jdbc -> jdbc
                    .sql("SELECT id FROM webhook_endpoints")
                    .query((rs, rowNum) -> rs.getObject("id", UUID.class)).list());
            List<UUID> outbox = tenantTx.inTenantTx(tenant, jdbc -> jdbc
                    .sql("SELECT id FROM outbox_events")
                    .query((rs, rowNum) -> rs.getObject("id", UUID.class)).list());
            List<UUID> dlq = tenantTx.inTenantTx(tenant, jdbc -> jdbc
                    .sql("SELECT id FROM webhook_dlq")
                    .query((rs, rowNum) -> rs.getObject("id", UUID.class)).list());

            assertEquals(List.of(endpointId(tenant)), endpoints);
            assertEquals(List.of(outboxId(tenant)), outbox);
            assertEquals(List.of(dlqId(tenant)), dlq);
        }
    }

    @Test
    void failClosedWithoutTenantContext() {
        assertEquals(List.of(), jdbcClient.sql("SELECT id FROM webhook_endpoints")
                .query((rs, rowNum) -> rs.getObject("id", UUID.class)).list());
        assertEquals(List.of(), jdbcClient.sql("SELECT id FROM outbox_events")
                .query((rs, rowNum) -> rs.getObject("id", UUID.class)).list());
        assertEquals(List.of(), jdbcClient.sql("SELECT id FROM webhook_dlq")
                .query((rs, rowNum) -> rs.getObject("id", UUID.class)).list());
    }

    private static Connection superuser() throws SQLException {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static UUID endpointId(UUID tenantId) {
        return UUID.nameUUIDFromBytes(("endpoint-" + tenantId).getBytes(StandardCharsets.UTF_8));
    }

    private static UUID outboxId(UUID tenantId) {
        return UUID.nameUUIDFromBytes(("outbox-" + tenantId).getBytes(StandardCharsets.UTF_8));
    }

    private static UUID dlqId(UUID tenantId) {
        return UUID.nameUUIDFromBytes(("dlq-" + tenantId).getBytes(StandardCharsets.UTF_8));
    }
}
