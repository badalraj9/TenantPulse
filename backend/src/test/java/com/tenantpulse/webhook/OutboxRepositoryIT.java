package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpServer;
import com.tenantpulse.support.PostgresTestcontainer;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.webhook.OutboxRepository.Event;
import com.tenantpulse.webhook.OutboxRepository.Failure;
import com.zaxxer.hikari.HikariDataSource;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.sql.DataSource;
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
class OutboxRepositoryIT {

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
    private OutboxRepository repository;
    @Autowired
    private TenantTx tenantTx;
    @Autowired
    private JdbcClient jdbcClient;
    @Autowired
    private SecretCipher cipher;
    @Autowired
    private HmacSigner signer;
    @Autowired
    private WebhookDispatcher dispatcher;
    @Autowired
    private DataSource dataSource;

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
    void definerHelperExposesOnlyDueTenantIdsAndPublicCannotExecute() throws Exception {
        addEvent(TENANT_A, 0, -1);
        addEvent(TENANT_B, 0, 3600);
        assertEquals(List.of(TENANT_A), repository.pendingTenants());
        addEvent(TENANT_B, 0, -1);
        assertEquals(List.of(TENANT_A, TENANT_B), repository.pendingTenants());
        assertEquals("TABLE(tenant_id uuid)", jdbcClient.sql(
                "SELECT pg_get_function_result('pending_outbox_tenants()'::regprocedure)")
                .query(String.class).single());
        assertEquals(0L, jdbcClient.sql("""
                SELECT COUNT(*) FROM pg_proc p, LATERAL aclexplode(p.proacl) a
                WHERE p.oid = 'pending_outbox_tenants()'::regprocedure
                  AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
                """).query(Long.class).single().longValue());
        repository.claim(TENANT_A);
        assertEquals(List.of(TENANT_B), repository.pendingTenants());
    }

    @Test
    void concurrentClaimersReceiveDisjointCommittedFiftyRowLeases() throws Exception {
        for (int i = 0; i < 100; i++) {
            addEvent(TENANT_A, 0, -1);
        }
        try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = workers.submit(() -> repository.claim(TENANT_A));
            var second = workers.submit(() -> repository.claim(TENANT_A));
            List<Event> firstBatch = first.get();
            List<Event> secondBatch = second.get();
            assertEquals(50, firstBatch.size());
            assertEquals(50, secondBatch.size());
            var ids = new HashSet<UUID>();
            for (Event event : firstBatch) {
                assertTrue(ids.add(event.id()));
            }
            for (Event event : secondBatch) {
                assertTrue(ids.add(event.id()));
            }
            assertEquals(100, ids.size());
        }
        assertTrue(repository.claim(TENANT_A).isEmpty());
        long leased = tenantTx.inTenantTx(TENANT_A, jdbc -> jdbc.sql("""
                SELECT COUNT(*) FROM outbox_events
                WHERE status = 'PENDING' AND attempt_count = 0 AND next_attempt_at > NOW()
                """).query(Long.class).single());
        assertEquals(100L, leased);
    }

    @Test
    void claimsAndEndpointsRemainTenantIsolated() throws Exception {
        UUID eventA = addEvent(TENANT_A, 0, -1);
        addEvent(TENANT_B, 0, -1);
        UUID endpointA = addEndpoint(TENANT_A, "https://receiver.test/a", true);
        addEndpoint(TENANT_A, "https://receiver.test/inactive", false);
        addEndpoint(TENANT_B, "https://receiver.test/b", true);
        assertEquals(List.of(eventA), repository.claim(TENANT_A).stream().map(Event::id).toList());
        assertEquals(List.of(endpointA), repository.activeEndpoints(TENANT_A).stream()
                .map(OutboxRepository.Endpoint::id).toList());
        assertEquals(1, repository.claim(TENANT_B).size());
        assertEquals(0L, jdbcClient.sql("SELECT COUNT(*) FROM outbox_events").query(Long.class).single().longValue());
    }

    @Test
    void expiredLeaseCanBeReclaimedAndOldWorkerCannotPersist() throws Exception {
        UUID id = addEvent(TENANT_A, 0, -1);
        Event expired = repository.claim(TENANT_A).getFirst();
        forceDue(TENANT_A, id);
        Event current = repository.claim(TENANT_A).getFirst();
        assertFalse(repository.delivered(expired, true));
        assertFalse(repository.failed(expired,
                List.of(new Failure(UUID.randomUUID(), 500, "stale", "stale")), 1));
        assertTrue(repository.delivered(current, true));
        assertEquals("DELIVERED", status(TENANT_A, id));
    }

    @Test
    void fourRetriesThenFifthFailureAtomicallyCreatesBoundedDlqRecords() throws Exception {
        UUID id = addEvent(TENANT_A, 0, -1);
        UUID endpoint = addEndpoint(TENANT_A, "https://receiver.test/a", true);
        Failure failure = new Failure(endpoint, 503, "x".repeat(2048), "y".repeat(900));
        for (int attempt = 1; attempt <= 5; attempt++) {
            Event event = repository.claim(TENANT_A).getFirst();
            assertEquals(attempt - 1, event.attemptCount());
            assertTrue(repository.failed(event, List.of(failure), attempt < 5 ? 60_000L : 0L));
            int persistedAttempts = tenantTx.inTenantTx(TENANT_A, jdbc -> jdbc.sql(
                    "SELECT attempt_count FROM outbox_events WHERE id = ?").param(id).query(Integer.class).single());
            assertEquals(attempt, persistedAttempts);
            if (attempt < 5) {
                assertEquals("PENDING", status(TENANT_A, id));
                assertEquals(0L, dlqCount(TENANT_A));
                assertTrue(repository.claim(TENANT_A).isEmpty());
                forceDue(TENANT_A, id); // deterministic retry; no sleeps or shorter production limits
            }
        }
        assertEquals("DEAD_LETTERED", status(TENANT_A, id));
        assertEquals(1L, dlqCount(TENANT_A));
        tenantTx.inTenantTx(TENANT_A, jdbc -> {
            jdbc.sql("SELECT status, last_http_status, response_snippet, last_error FROM webhook_dlq")
                    .query((rs, rowNum) -> {
                        assertEquals("PENDING", rs.getString("status"));
                        assertEquals(503, rs.getInt("last_http_status"));
                        assertEquals(1024, rs.getString("response_snippet").length());
                        assertEquals(512, rs.getString("last_error").length());
                        return rs.getString("status");
                    }).single();
            return null;
        });
        assertTrue(repository.claim(TENANT_A).isEmpty());
    }

    @Test
    void dlqInsertErrorRollsBackTheDeadLetterTransition() throws Exception {
        UUID id = addEvent(TENANT_A, 4, -1);
        Event event = repository.claim(TENANT_A).getFirst();
        Failure invalidReference = new Failure(UUID.randomUUID(), null, null, "unreachable");
        assertThrows(RuntimeException.class, () -> repository.failed(event, List.of(invalidReference), 0));
        assertEquals("PENDING", status(TENANT_A, id));
        assertEquals(0L, dlqCount(TENANT_A));
        int attempts = tenantTx.inTenantTx(TENANT_A, jdbc -> jdbc.sql(
                "SELECT attempt_count FROM outbox_events WHERE id = ?").param(id).query(Integer.class).single());
        assertEquals(4, attempts);
    }

    @Test
    void noActiveEndpointsCompletesWithoutConsumingAnAttempt() throws Exception {
        UUID id = addEvent(TENANT_A, 0, -1);
        addEndpoint(TENANT_A, "https://receiver.test/disabled", false);
        assertEquals(1, dispatcher.dispatchOnce());
        assertEquals("DELIVERED", status(TENANT_A, id));
        assertEquals(0, tenantTx.inTenantTx(TENANT_A, jdbc -> jdbc.sql(
                "SELECT attempt_count FROM outbox_events WHERE id = ?").param(id).query(Integer.class).single()).intValue());
    }

    @Test
    void realHttpDeliveryHoldsNoPoolConnectionOrRowLockAndUsesTheSignedBody() throws Exception {
        UUID id = addEvent(TENANT_A, 0, -1);
        AtomicInteger activeConnections = new AtomicInteger(-1);
        AtomicReference<Throwable> receiverError = new AtomicReference<>();
        AtomicReference<String> body = new AtomicReference<>();
        AtomicReference<String> signature = new AtomicReference<>();
        AtomicReference<String> eventHeader = new AtomicReference<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        try (var receivers = Executors.newVirtualThreadPerTaskExecutor()) {
            server.setExecutor(receivers);
            server.createContext("/accept", exchange -> {
                int response = 200;
                try {
                    activeConnections.set(dataSource.unwrap(HikariDataSource.class)
                            .getHikariPoolMXBean().getActiveConnections());
                    try (Connection connection = superuser()) {
                        connection.setAutoCommit(false);
                        try (var statement = connection.prepareStatement(
                                "SELECT id FROM outbox_events WHERE id = ? FOR UPDATE NOWAIT")) {
                            statement.setObject(1, id);
                            try (var result = statement.executeQuery()) {
                                assertTrue(result.next());
                            }
                        }
                        connection.rollback();
                    }
                    body.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                    signature.set(exchange.getRequestHeaders().getFirst("X-TenantPulse-Signature"));
                    eventHeader.set(exchange.getRequestHeaders().getFirst("X-TenantPulse-Event-Id"));
                } catch (Throwable exception) {
                    receiverError.set(exception);
                    response = 500;
                }
                exchange.sendResponseHeaders(response, -1);
                exchange.close();
            });
            server.start();
            addEndpoint(TENANT_A, "http://127.0.0.1:" + server.getAddress().getPort() + "/accept", true);
            try (var manual = new WebhookDispatcher(repository, cipher, signer, 2000, 1, false,
                    HttpClient.newBuilder().connectTimeout(java.time.Duration.ofSeconds(5)).build(),
                    Clock.fixed(Instant.ofEpochSecond(123), ZoneOffset.UTC), delay -> delay)) {
                assertEquals(1, manual.dispatchOnce());
            }
            assertNull(receiverError.get());
            assertEquals(0, activeConnections.get(), "Hikari connections must be returned before HTTP delivery");
            assertEquals(signer.sign("secret", 123L, body.get()), signature.get());
            assertEquals(id.toString(), eventHeader.get());
            assertEquals("DELIVERED", status(TENANT_A, id));
        } finally {
            server.stop(0);
        }
    }

    private UUID addEvent(UUID tenantId, int attempts, int dueInSeconds) throws SQLException {
        UUID id = UUID.randomUUID();
        try (Connection connection = superuser(); var statement = connection.prepareStatement("""
                INSERT INTO outbox_events (id, tenant_id, event_type, payload_json, attempt_count, next_attempt_at)
                VALUES (?, ?, 'invoice.generated', '{"amount_minor":123}'::jsonb, ?, NOW() + (? * INTERVAL '1 second'))
                """)) {
            statement.setObject(1, id);
            statement.setObject(2, tenantId);
            statement.setInt(3, attempts);
            statement.setInt(4, dueInSeconds);
            statement.executeUpdate();
        }
        return id;
    }

    private UUID addEndpoint(UUID tenantId, String url, boolean active) throws SQLException {
        UUID id = UUID.randomUUID();
        try (Connection connection = superuser(); var statement = connection.prepareStatement(
                "INSERT INTO webhook_endpoints (id, tenant_id, url, signing_secret_enc, active) VALUES (?, ?, ?, ?, ?)")) {
            statement.setObject(1, id);
            statement.setObject(2, tenantId);
            statement.setString(3, url);
            statement.setString(4, cipher.encrypt("secret"));
            statement.setBoolean(5, active);
            statement.executeUpdate();
        }
        return id;
    }

    private void forceDue(UUID tenantId, UUID id) {
        tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                "UPDATE outbox_events SET next_attempt_at = NOW() - INTERVAL '1 second' WHERE id = ?")
                .param(id).update());
    }

    private String status(UUID tenantId, UUID id) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql("SELECT status FROM outbox_events WHERE id = ?")
                .param(id).query(String.class).single());
    }

    private long dlqCount(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql("SELECT COUNT(*) FROM webhook_dlq")
                .query(Long.class).single());
    }

    private static Connection superuser() throws SQLException {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }
}
