package com.tenantpulse.ratelimit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.tenantpulse.support.PostgresTestcontainer;
import com.tenantpulse.support.RedisTestcontainer;
import io.lettuce.core.RedisClient;
import io.lettuce.core.api.StatefulRedisConnection;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("ratelimit-integration")
@Testcontainers
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
@Import(RateLimitFilterIT.Gate2EventsController.class)
class RateLimitFilterIT {

    private static final UUID TENANT_A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final String API_KEY = "tp_live_ABCD1234_abcdefghijklmnopqrstuvwxyz012345";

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
        registry.add("app.redis.url", RateLimitFilterIT::redisUrl);
        registry.add("app.redis.timeout-ms", () -> 50L);
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private TenantLimitsRepository limitsRepository;

    @Autowired
    private RedisCircuitBreaker circuitBreaker;

    @BeforeEach
    void seed() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("gate1-seed.sql"));
        }
        resetRedisState();
    }

    @Test
    @Order(1)
    void headersAnd429EnvelopeAreReturned() throws Exception {
        // refill_per_sec must be > 0 so the Lua bucket starts at full capacity; 1/sec keeps counts deterministic.
        setLimits(2, 1, 100L);

        request().andExpect(status().isOk())
                .andExpect(header().string("X-RateLimit-Limit", "2"))
                .andExpect(header().string("X-RateLimit-Remaining", "1"))
                .andExpect(header().exists("X-RateLimit-Reset"))
                .andExpect(header().doesNotExist("X-RateLimit-Mode"));

        request().andExpect(status().isOk())
                .andExpect(header().string("X-RateLimit-Remaining", "0"));

        MvcResult rejected = request()
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string("X-RateLimit-Limit", "2"))
                .andExpect(header().string("X-RateLimit-Remaining", "0"))
                .andExpect(header().exists("X-RateLimit-Reset"))
                .andExpect(jsonPath("$.error.code").value("RATE_LIMIT_EXCEEDED"))
                .andExpect(jsonPath("$.error.request_id").exists())
                .andReturn();

        String retryAfter = rejected.getResponse().getHeader("Retry-After");
        assertTrue(retryAfter != null && Long.parseLong(retryAfter) >= 1L,
                "Retry-After must be a positive integer, was " + retryAfter);
    }

    @Test
    @Order(2)
    void concurrentHttpRequestsConsumeMonthlyQuotaAtomically() throws Exception {
        setLimits(1_000, 1, 20L);
        AtomicInteger allowed = new AtomicInteger();
        AtomicInteger rejected = new AtomicInteger();

        runConcurrently(20, 2, () -> {
            int status = request().andReturn().getResponse().getStatus();
            if (status == 429) {
                rejected.incrementAndGet();
            } else {
                assertNotEquals(500, status, "rate-limited requests must never return 500");
                allowed.incrementAndGet();
            }
        });

        assertEquals(20, allowed.get(), "exactly the monthly quota must be allowed under concurrent HTTP load");
        assertEquals(20, rejected.get());
        assertEquals(20L, quotaUsed());
    }

    @Test
    @Order(3)
    void pausedRedisSwitchesToDegradedLocalAndEmitsWarning() throws Exception {
        setLimits(5, 1, 100L);
        request().andExpect(status().isOk());

        Logger logger = (Logger) LoggerFactory.getLogger(RateLimitService.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            RedisTestcontainer.pause(REDIS);
            for (int i = 0; i < 4; i++) {
                MvcResult result = request()
                        .andExpect(header().string("X-RateLimit-Mode", "degraded-local"))
                        .andReturn();
                assertNotEquals(500, result.getResponse().getStatus(),
                        "Redis outage must not produce a server error");
            }

            assertFalse(circuitBreaker.allowRedisCall(),
                    "three Redis failures must open the circuit breaker for 15 seconds");
            assertTrue(appender.list.stream().anyMatch(event -> event.getLevel() == Level.WARN
                            && event.getFormattedMessage().contains("event=rate_limit_degraded")
                            && event.getFormattedMessage().contains("mode=degraded-local")),
                    "degraded mode must emit a structured warning");
        } finally {
            RedisTestcontainer.unpause(REDIS);
            logger.detachAppender(appender);
            appender.stop();
        }
    }

    private ResultActions request() throws Exception {
        return mockMvc.perform(get("/v1/events")
                .header("Authorization", "Bearer " + API_KEY));
    }

    private void setLimits(int burstCapacity, int refillPerSec, long monthlyQuota) throws Exception {
        try (Connection connection = DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
             PreparedStatement statement = connection.prepareStatement(
                     "UPDATE tenants SET burst_capacity = ?, refill_per_sec = ?, monthly_quota = ? WHERE id = ?")) {
            statement.setInt(1, burstCapacity);
            statement.setInt(2, refillPerSec);
            statement.setLong(3, monthlyQuota);
            statement.setObject(4, TENANT_A);
            statement.executeUpdate();
        }
        limitsRepository.evict(TENANT_A);
    }

    private static void resetRedisState() {
        try (RedisClient client = RedisClient.create(redisUrl());
             StatefulRedisConnection<String, String> connection = client.connect()) {
            connection.sync().del(
                    "rl:burst:" + TENANT_A,
                    "rl:quota:" + TENANT_A + ":" + YearMonth.now(ZoneOffset.UTC));
        }
    }

    private static long quotaUsed() {
        try (RedisClient client = RedisClient.create(redisUrl());
             StatefulRedisConnection<String, String> connection = client.connect()) {
            String value = connection.sync().get(
                    "rl:quota:" + TENANT_A + ":" + YearMonth.now(ZoneOffset.UTC));
            return value == null ? 0L : Long.parseLong(value);
        }
    }

    private static String redisUrl() {
        return "redis://" + REDIS.getHost() + ":" + REDIS.getMappedPort(6379);
    }

    private static void runConcurrently(int threads, int callsPerThread, ThrowingRunnable task) throws Exception {
        ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
        try {
            List<Future<?>> futures = new ArrayList<>();
            for (int t = 0; t < threads; t++) {
                futures.add(executor.submit(() -> {
                    for (int i = 0; i < callsPerThread; i++) {
                        task.run();
                    }
                    return null;
                }));
            }
            for (Future<?> future : futures) {
                future.get();
            }
        } finally {
            executor.shutdown();
        }
    }

    @FunctionalInterface
    private interface ThrowingRunnable {
        void run() throws Exception;
    }

    @RestController
    static class Gate2EventsController {
        @GetMapping("/v1/events")
        ResponseEntity<Void> events() {
            return ResponseEntity.ok().build();
        }
    }
}
