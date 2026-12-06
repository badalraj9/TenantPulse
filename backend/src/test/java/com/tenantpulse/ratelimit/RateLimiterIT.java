package com.tenantpulse.ratelimit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.tenantpulse.support.RedisTestcontainer;
import io.lettuce.core.RedisClient;
import io.lettuce.core.RedisURI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@Testcontainers
class RateLimiterIT {

    @Container
    static final GenericContainer<?> REDIS = RedisTestcontainer.create();

    private static RedisClient redisClient;
    private static RedisLuaRateLimiter limiter;

    @BeforeAll
    static void createLimiter() {
        redisClient = RedisClient.create(RedisURI.create(
                "redis://" + REDIS.getHost() + ":" + REDIS.getMappedPort(6379)));
        limiter = new RedisLuaRateLimiter(redisClient);
    }

    @AfterAll
    static void closeLimiter() {
        redisClient.shutdown();
    }

    @Test
    void concurrentBurstCallsAllowExactlyCapacity() throws Exception {
        // refill must be > 0: rate_limit.lua initializes a fresh bucket from last_refill_ms = 0,
        // so only a positive refill rate seeds the first bucket at full capacity.
        UUID tenantId = UUID.randomUUID();
        int capacity = 50;
        int threads = 16;
        int callsPerThread = 20;
        AtomicInteger allowed = new AtomicInteger();
        AtomicInteger burstRejected = new AtomicInteger();

        runConcurrently(threads, callsPerThread, () -> {
            RedisLuaRateLimiter.Decision decision = limiter.check(tenantId, capacity, 1, 100_000L);
            if (decision.allowed()) {
                allowed.incrementAndGet();
            }
            if (decision.rejectReason() == 1) {
                burstRejected.incrementAndGet();
            }
        });

        assertEquals(capacity, allowed.get(), "Lua burst check must be atomic under contention");
        assertEquals(threads * callsPerThread - capacity, burstRejected.get());
    }

    @Test
    void concurrentQuotaCallsAllowExactlyMonthlyQuota() throws Exception {
        UUID tenantId = UUID.randomUUID();
        int capacity = 10_000;
        long monthlyQuota = 75L;
        int threads = 16;
        int callsPerThread = 20;
        AtomicInteger allowed = new AtomicInteger();
        AtomicInteger quotaRejected = new AtomicInteger();

        runConcurrently(threads, callsPerThread, () -> {
            RedisLuaRateLimiter.Decision decision = limiter.check(tenantId, capacity, 1, monthlyQuota);
            if (decision.allowed()) {
                allowed.incrementAndGet();
            }
            if (decision.rejectReason() == 2) {
                quotaRejected.incrementAndGet();
            }
        });

        assertEquals(monthlyQuota, allowed.get(), "Lua quota counter must be atomic under contention");
        assertEquals(threads * callsPerThread - monthlyQuota, quotaRejected.get());
    }

    @Test
    void luaDecisionFieldsAreDeterministic() {
        UUID burstTenant = UUID.randomUUID();
        RedisLuaRateLimiter.Decision first = limiter.check(burstTenant, 1, 1, 100L);
        assertTrue(first.allowed());
        assertEquals(0, first.remainingBurst());
        assertEquals(99, first.remainingQuota());
        assertEquals(0, first.rejectReason());
        assertTrue(first.resetEpochSec() >= Instant.now().getEpochSecond());

        RedisLuaRateLimiter.Decision second = limiter.check(burstTenant, 1, 1, 100L);
        assertFalse(second.allowed());
        assertEquals(1, second.rejectReason());

        UUID quotaTenant = UUID.randomUUID();
        assertTrue(limiter.check(quotaTenant, 100, 1, 1L).allowed());
        RedisLuaRateLimiter.Decision quotaRejected = limiter.check(quotaTenant, 100, 1, 1L);
        assertFalse(quotaRejected.allowed());
        assertEquals(2, quotaRejected.rejectReason());
    }

    @Test
    void scriptCacheFlushRecoversWithoutDoubleCounting() {
        UUID tenantId = UUID.randomUUID();
        assertEquals(2L, limiter.check(tenantId, 100, 1, 3L).remainingQuota());
        assertEquals(1L, limiter.check(tenantId, 100, 1, 3L).remainingQuota());
        try (var connection = redisClient.connect()) {
            connection.sync().scriptFlush();
        }
        RedisLuaRateLimiter.Decision recovered = limiter.check(tenantId, 100, 1, 3L);
        assertTrue(recovered.allowed());
        assertEquals(0L, recovered.remainingQuota());
        RedisLuaRateLimiter.Decision rejected = limiter.check(tenantId, 100, 1, 3L);
        assertFalse(rejected.allowed());
        assertEquals(2, rejected.rejectReason());
    }

    @Test
    void p95LatencyUnderConcurrentLoadIsBelowTwoMilliseconds() throws Exception {
        UUID tenantId = UUID.randomUUID();
        // Warm Redis and the Lua cache before measuring the original concurrent load.
        for (int i = 0; i < 500; i++) {
            limiter.check(tenantId, 10_000_000, 10_000_000, 10_000_000L);
        }
        runConcurrently(8, 50, () ->
                limiter.check(tenantId, 10_000_000, 10_000_000, 10_000_000L));

        ConcurrentLinkedQueue<Long> latenciesNanos = new ConcurrentLinkedQueue<>();
        runConcurrently(8, 250, () -> {
            long start = System.nanoTime();
            limiter.check(tenantId, 10_000_000, 10_000_000, 10_000_000L);
            latenciesNanos.add(System.nanoTime() - start);
        });

        List<Long> sorted = new ArrayList<>(latenciesNanos);
        assertEquals(2_000, sorted.size());
        sorted.sort(Long::compareTo);
        long p50Nanos = sorted.get(999);
        long p95Nanos = sorted.get(1_899);
        System.out.printf("Gate 2 limiter latency: p50=%.3f ms, p95=%.3f ms%n",
                p50Nanos / 1_000_000.0, p95Nanos / 1_000_000.0);
        assertTrue(p95Nanos < 2_000_000L,
                "p95 Redis Lua evaluation must stay below 2.0 ms under concurrent load, was "
                        + p95Nanos / 1_000_000.0 + " ms");
    }

    private static void runConcurrently(int threads, int callsPerThread, Runnable task) throws Exception {
        ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
        try {
            List<Future<?>> futures = new ArrayList<>();
            for (int t = 0; t < threads; t++) {
                futures.add(executor.submit(() -> {
                    for (int i = 0; i < callsPerThread; i++) {
                        task.run();
                    }
                }));
            }
            for (Future<?> future : futures) {
                future.get();
            }
        } finally {
            executor.shutdown();
        }
    }
}
