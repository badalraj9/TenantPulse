package com.tenantpulse.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class TelemetryMetricsUnitTest {

    private static final UUID A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID B = UUID.fromString("22222222-2222-2222-2222-222222222222");

    private final TelemetryMetrics metrics = new TelemetryMetrics();

    @Test
    void emptyOverviewReturnsZeros() {
        Map<String, Object> overview = metrics.overview(A);

        assertEquals(0L, overview.get("requests_per_minute"));
        assertEquals(0L, overview.get("requests_total"));
        @SuppressWarnings("unchecked")
        Map<String, Object> latency = (Map<String, Object>) overview.get("rate_limit_latency_ms");
        assertEquals(0L, latency.get("p50"));
        assertEquals(0L, latency.get("p95"));
        @SuppressWarnings("unchecked")
        Map<String, Object> limits = (Map<String, Object>) overview.get("rate_limit");
        assertEquals(0L, limits.get("hit_rate_bps"));
        assertEquals("redis", ((Map<?, ?>) overview.get("redis")).get("mode"));
    }

    @Test
    void metricsAreTenantScoped() {
        metrics.recordRequest(A, 100L);
        metrics.recordRequest(A, 100L);
        metrics.recordRequest(B, 100L);

        assertEquals(2L, metrics.overview(A).get("requests_total"));
        assertEquals(1L, metrics.overview(B).get("requests_total"));
    }

    @Test
    void latencyRingIsBoundedAndPercentilesAreOrdered() {
        for (int i = 0; i < 2_000; i++) {
            metrics.recordDecision(A, i, false, 100L, 50L, false, 100L);
        }

        @SuppressWarnings("unchecked")
        Map<String, Object> latency =
                (Map<String, Object>) metrics.overview(A).get("rate_limit_latency_ms");
        long p50 = (Long) latency.get("p50");
        long p95 = (Long) latency.get("p95");
        assertTrue(p50 > 0L);
        assertTrue(p95 >= p50);
        assertTrue(p95 <= 1_999L);
    }

    @Test
    void rejectRateAndDegradedModeAreReported() {
        metrics.recordDecision(A, 5L, true, 100L, 0L, true, 100L);
        metrics.recordRequest(A, 100L);

        @SuppressWarnings("unchecked")
        Map<String, Object> limits = (Map<String, Object>) metrics.overview(A).get("rate_limit");
        assertEquals(1L, limits.get("rejected"));
        assertEquals(10_000L, limits.get("hit_rate_bps"));
        @SuppressWarnings("unchecked")
        Map<String, Object> redis = (Map<String, Object>) metrics.overview(A).get("redis");
        assertEquals("degraded-local", redis.get("mode"));
        assertFalse((Boolean) redis.get("healthy"));
        assertEquals(100L, ((Map<?, ?>) metrics.overview(A).get("quota")).get("limit"));
    }

    @Test
    void requestBucketsAreFixedAtSixtySeconds() {
        for (long second = 0L; second < 120L; second++) {
            metrics.recordRequest(A, second);
        }
        assertEquals(60L, metrics.overview(A).get("requests_per_minute"));
    }
}
