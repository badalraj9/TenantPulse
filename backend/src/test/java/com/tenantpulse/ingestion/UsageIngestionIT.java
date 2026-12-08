package com.tenantpulse.ingestion;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.ratelimit.TenantLimitsRepository;
import com.tenantpulse.support.PostgresTestcontainer;
import com.tenantpulse.support.RedisTestcontainer;
import com.tenantpulse.tenancy.ApiKeyAuthFilter;
import com.tenantpulse.tenancy.JwtService;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.TenantTx;
import io.lettuce.core.RedisClient;
import io.lettuce.core.api.StatefulRedisConnection;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.Statement;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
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
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("rollup-integration")
@Testcontainers
class UsageIngestionIT {

    private static final UUID TENANT_A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID TENANT_B = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final UUID TENANT_B_KEY_ID = UUID.fromString("c3333333-3333-3333-3333-333333333333");
    private static final String SECRET = "abcdefghijklmnopqrstuvwxyz012345";
    private static final String API_KEY_A = "tp_live_ABCD1234_" + SECRET;
    private static final String API_KEY_B = "tp_live_TENANTB1_" + SECRET;
    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Container
    static final PostgreSQLContainer<?> POSTGRES = PostgresTestcontainer.create();

    @Container
    static final GenericContainer<?> REDIS = RedisTestcontainer.create();

    static {
        POSTGRES.start();
        REDIS.start();
    }

    @DynamicPropertySource
    static void configure(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", () -> PostgresTestcontainer.RUNTIME_USER);
        registry.add("spring.datasource.password", () -> PostgresTestcontainer.RUNTIME_PASSWORD);
        registry.add("spring.flyway.url", POSTGRES::getJdbcUrl);
        registry.add("spring.flyway.user", POSTGRES::getUsername);
        registry.add("spring.flyway.password", POSTGRES::getPassword);
        registry.add("app.redis.url", UsageIngestionIT::redisUrl);
        registry.add("app.redis.timeout-ms", () -> 50L);
        registry.add("rollup.enabled", () -> false);
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcClient jdbcClient;

    @Autowired
    private TenantTx tenantTx;

    @Autowired
    private RollupWorker rollupWorker;

    @Autowired
    private TenantLimitsRepository limitsRepository;

    @Autowired
    private JwtService jwtService;

    @BeforeEach
    void seed() throws Exception {
        byte[] salt = "seeded-salt-0001".getBytes(StandardCharsets.UTF_8);
        try (Connection connection = superuser()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("gate1-seed.sql"));
            try (Statement statement = connection.createStatement()) {
                statement.executeUpdate("TRUNCATE usage_events, usage_rollups_hourly, usage_rollups_daily");
                statement.executeUpdate(
                        "UPDATE tenants SET burst_capacity = 100000, refill_per_sec = 100000, "
                                + "monthly_quota = 1000 WHERE id IN ('" + TENANT_A + "', '" + TENANT_B + "')");
            }
            try (PreparedStatement statement = connection.prepareStatement(
                    "INSERT INTO api_keys (id, tenant_id, name, key_prefix, key_hash, salt) "
                            + "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING")) {
                statement.setObject(1, TENANT_B_KEY_ID);
                statement.setObject(2, TENANT_B);
                statement.setString(3, "active-b");
                statement.setString(4, "TENANTB1");
                statement.setBytes(5, ApiKeyAuthFilter.hash(salt, SECRET));
                statement.setBytes(6, salt);
                statement.executeUpdate();
            }
        }
        limitsRepository.evict(TENANT_A);
        limitsRepository.evict(TENANT_B);
        resetRedis();
    }

    @Test
    void runtimePoolIsNonSuperuserAndV2TablesHaveRlsEnabledAndForced() {
        assertEquals("tenantpulse_app", jdbcClient.sql("SELECT current_user").query(String.class).single());

        List<Map<String, Object>> audit = jdbcClient
                .sql("SELECT relname AS table_name, relrowsecurity AS rls, "
                        + "relforcerowsecurity AS force_rls FROM pg_class "
                        + "WHERE relname IN ('usage_events', 'usage_rollups_hourly', 'usage_rollups_daily') "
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
    void duplicateKeysWithinAndAcrossBatchesReturnExactCounts() throws Exception {
        String batch = batch(
                event("dup-1", 2L, "2026-12-01T00:10:00Z"),
                event("dup-2", 3L, "2026-12-01T00:20:00Z"),
                event("dup-1", 99L, "2026-12-01T00:30:00Z"));

        JsonNode first = json(ingest(API_KEY_A, batch));
        assertEquals(2, first.get("accepted").asInt());
        assertEquals(1, first.get("duplicates").asInt());

        JsonNode second = json(ingest(API_KEY_A, batch));
        assertEquals(0, second.get("accepted").asInt());
        assertEquals(3, second.get("duplicates").asInt());

        assertEquals(2L, countEvents(TENANT_A));
    }

    @Test
    void rollupNeverDoubleCountsAndAbsorbsLateEventsIntoUtcBuckets() throws Exception {
        ingest(API_KEY_A, batch(
                event("roll-1", 5L, "2026-12-01T00:10:00Z"),
                event("roll-2", 7L, "2026-12-01T00:20:00Z"),
                event("roll-3", 11L, "2026-12-01T01:10:00Z")));

        assertEquals(3, rollupWorker.runOnce());
        assertEquals(12L, totalFor(rollups(TENANT_A, true), "2026-12-01T00:00:00Z"));
        assertEquals(11L, totalFor(rollups(TENANT_A, true), "2026-12-01T01:00:00Z"));
        assertEquals(23L, dailyTotal(TENANT_A));

        assertEquals(0, rollupWorker.runOnce(), "a second pass must not re-roll already stamped events");
        assertEquals(23L, dailyTotal(TENANT_A));

        ingest(API_KEY_A, batch(event("roll-4", 4L, "2026-12-01T00:30:00Z")));
        assertEquals(1, rollupWorker.runOnce());
        assertEquals(16L, totalFor(rollups(TENANT_A, true), "2026-12-01T00:00:00Z"));
        assertEquals(27L, dailyTotal(TENANT_A));
    }

    @Test
    void sameIdempotencyKeyInAnotherTenantIsAccepted() throws Exception {
        ingest(API_KEY_A, batch(event("shared-key", 6L, "2026-12-01T00:00:00Z")));

        JsonNode tenantB = json(ingest(API_KEY_B, batch(event("shared-key", 9L, "2026-12-01T00:00:00Z"))));

        assertEquals(1, tenantB.get("accepted").asInt());
        assertEquals(0, tenantB.get("duplicates").asInt());
        assertEquals(1L, countEvents(TENANT_A));
        assertEquals(1L, countEvents(TENANT_B));
    }

    @Test
    void tenantRollupsAreIsolatedAndSummaryReflectsCurrentMonth() throws Exception {
        ingest(API_KEY_A, batch(event("iso-a", 5L, "2026-12-01T00:00:00Z")));
        ingest(API_KEY_B, batch(event("iso-b", 100L, "2026-12-01T00:00:00Z")));
        rollupWorker.runOnce();

        assertEquals(5L, dailyTotal(TENANT_A));
        assertEquals(100L, dailyTotal(TENANT_B));

        JsonNode summary = json(mockMvc.perform(get("/v1/usage/summary")
                        .header("Authorization", "Bearer " + API_KEY_A))
                .andExpect(status().isOk())
                .andReturn());

        assertEquals(YearMonth.now(ZoneOffset.UTC).toString(), summary.get("period").asText());
        assertEquals(1000L, summary.get("monthly_quota").asLong());
        assertEquals(5L, summary.get("usage_total").asLong());
        assertEquals(995L, summary.get("remaining_quota").asLong());
    }

    @Test
    void adminUsageEndpointsReturnEventsAndRollupsForViewer() throws Exception {
        ingest(API_KEY_A, batch(event("admin-1", 7L, "2026-12-01T00:00:00Z")));
        rollupWorker.runOnce();
        String jwt = jwtService.issue(TENANT_A, "viewer@a.test", RbacGuard.Role.VIEWER);

        JsonNode events = json(mockMvc.perform(get("/admin/usage/events")
                        .header("Authorization", "Bearer " + jwt)
                        .param("metric_name", "api.calls")
                        .param("limit", "10"))
                .andExpect(status().isOk())
                .andReturn());
        assertEquals(1, events.get("events").size());
        JsonNode event = events.get("events").get(0);
        assertEquals("api.calls", event.get("metric_name").asText());
        assertEquals(7L, event.get("quantity").asLong());

        JsonNode rollups = json(mockMvc.perform(get("/admin/usage/rollups")
                        .header("Authorization", "Bearer " + jwt)
                        .param("granularity", "day")
                        .param("metric_name", "api.calls"))
                .andExpect(status().isOk())
                .andReturn());
        assertEquals(1, rollups.get("rollups").size());
        assertEquals(7L, rollups.get("rollups").get(0).get("total_quantity").asLong());
    }

    private static Connection superuser() throws Exception {
        return DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static String redisUrl() {
        return "redis://" + REDIS.getHost() + ":" + REDIS.getMappedPort(6379);
    }

    private static void resetRedis() {
        try (RedisClient client = RedisClient.create(redisUrl());
             StatefulRedisConnection<String, String> connection = client.connect()) {
            String month = YearMonth.now(ZoneOffset.UTC).toString();
            connection.sync().del(
                    "rl:burst:" + TENANT_A, "rl:quota:" + TENANT_A + ":" + month,
                    "rl:burst:" + TENANT_B, "rl:quota:" + TENANT_B + ":" + month);
        }
    }

    private MvcResult ingest(String apiKey, String body) throws Exception {
        return mockMvc.perform(post("/v1/events")
                        .header("Authorization", "Bearer " + apiKey)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
    }

    private static String batch(String... events) {
        return "{\"events\":[" + String.join(",", events) + "]}";
    }

    private static String event(String key, long quantity, String timestamp) {
        return "{\"idempotency_key\":\"" + key + "\",\"metric_name\":\"api.calls\","
                + "\"quantity\":" + quantity + ",\"timestamp_utc\":\"" + timestamp + "\"}";
    }

    private static JsonNode json(MvcResult result) throws Exception {
        return MAPPER.readTree(result.getResponse().getContentAsString());
    }

    private long countEvents(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId,
                jdbc -> jdbc.sql("SELECT count(*) FROM usage_events").query(Long.class).single());
    }

    private List<RollupRow> rollups(UUID tenantId, boolean hourly) {
        String sql = hourly
                ? "SELECT metric_name, bucket_hour AS bucket, total_quantity FROM usage_rollups_hourly"
                : "SELECT metric_name, bucket_day AS bucket, total_quantity FROM usage_rollups_daily";
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(sql)
                .query((rs, rowNum) -> new RollupRow(
                        rs.getString("metric_name"),
                        rs.getTimestamp("bucket").toInstant().toString(),
                        rs.getLong("total_quantity")))
                .list());
    }

    private long dailyTotal(UUID tenantId) {
        return rollups(tenantId, false).stream().mapToLong(RollupRow::totalQuantity).sum();
    }

    private static long totalFor(List<RollupRow> rows, String bucket) {
        return rows.stream()
                .filter(row -> row.bucket().equals(bucket))
                .mapToLong(RollupRow::totalQuantity)
                .sum();
    }

    private record RollupRow(String metricName, String bucket, long totalQuantity) {
    }
}
