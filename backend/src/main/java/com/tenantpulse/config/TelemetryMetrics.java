package com.tenantpulse.config;

import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.stereotype.Component;

/** Bounded, tenant-scoped in-process metrics. Integer math only. */
@Component
public class TelemetryMetrics {

    private static final int LATENCY_SAMPLES = 1024;
    private static final int BUCKETS = 60;
    private static final int MAX_TENANTS = 256;

    private final ConcurrentHashMap<UUID, TenantStats> tenants = new ConcurrentHashMap<>();
    private final AtomicBoolean degraded = new AtomicBoolean();

    public void recordRequest(UUID tenantId, long epochSec) {
        TenantStats stats = stats(tenantId);
        if (stats != null) {
            stats.recordRequest(epochSec);
        }
    }

    public void recordDecision(UUID tenantId, long latencyMs, boolean rejected,
                               long quotaLimit, long quotaRemaining, boolean degradedLocal, long epochSec) {
        degraded.set(degradedLocal);
        TenantStats stats = stats(tenantId);
        if (stats != null) {
            stats.recordDecision(latencyMs, rejected, quotaLimit, quotaRemaining, epochSec);
        }
    }

    public void setDegraded(boolean value) {
        degraded.set(value);
    }

    public Map<String, Object> overview(UUID tenantId) {
        TenantStats stats = tenantId == null ? null : tenants.get(tenantId);
        Snapshot snapshot = stats == null ? Snapshot.EMPTY : stats.snapshot();
        boolean degradedMode = degraded.get();

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("requests_per_minute", snapshot.requestsPerMinute());
        body.put("requests_total", snapshot.requestsTotal());
        body.put("rate_limit_latency_ms", Map.of("p50", snapshot.p50(), "p95", snapshot.p95()));
        body.put("quota", Map.of("limit", snapshot.quotaLimit(), "remaining", snapshot.quotaRemaining()));
        body.put("rate_limit", Map.of(
                "rejected", snapshot.rejected(),
                "hit_rate_bps", snapshot.hitRateBps()));
        body.put("redis", Map.of(
                "mode", degradedMode ? "degraded-local" : "redis",
                "healthy", !degradedMode));
        return body;
    }

    private TenantStats stats(UUID tenantId) {
        if (tenantId == null) {
            return null;
        }
        TenantStats existing = tenants.get(tenantId);
        if (existing != null) {
            return existing;
        }
        if (tenants.size() >= MAX_TENANTS) {
            return null;
        }
        return tenants.computeIfAbsent(tenantId, ignored -> new TenantStats());
    }

    private record Snapshot(long requestsPerMinute, long requestsTotal, long p50, long p95,
                            long quotaLimit, long quotaRemaining, long rejected, long hitRateBps) {
        private static final Snapshot EMPTY = new Snapshot(0L, 0L, 0L, 0L, 0L, 0L, 0L, 0L);
    }

    private static final class TenantStats {

        private final long[] latency = new long[LATENCY_SAMPLES];
        private final long[] buckets = new long[BUCKETS];
        private int latencyCount;
        private int latencyCursor;
        private long currentSecond;
        private long requestsTotal;
        private long rejected;
        private long quotaLimit;
        private long quotaRemaining;

        synchronized void recordRequest(long epochSec) {
            rollBuckets(epochSec);
            requestsTotal++;
            buckets[(int) Math.floorMod(epochSec, BUCKETS)]++;
        }

        synchronized void recordDecision(long latencyMs, boolean rejected,
                                         long quotaLimit, long quotaRemaining, long epochSec) {
            rollBuckets(epochSec);
            this.latency[this.latencyCursor] = Math.max(0L, latencyMs);
            this.latencyCursor = (this.latencyCursor + 1) % LATENCY_SAMPLES;
            this.latencyCount = Math.min(this.latencyCount + 1, LATENCY_SAMPLES);
            if (rejected) {
                this.rejected++;
            }
            this.quotaLimit = quotaLimit;
            this.quotaRemaining = quotaRemaining;
        }

        synchronized Snapshot snapshot() {
            long perMinute = 0L;
            for (long bucket : buckets) {
                perMinute += bucket;
            }
            long p50 = 0L;
            long p95 = 0L;
            if (latencyCount > 0) {
                long[] sorted = Arrays.copyOf(latency, latencyCount);
                Arrays.sort(sorted);
                p50 = sorted[(int) ((long) (latencyCount - 1) * 50L / 100L)];
                p95 = sorted[(int) ((long) (latencyCount - 1) * 95L / 100L)];
            }
            long hitRateBps = requestsTotal == 0L ? 0L
                    : Math.min(10_000L, rejected * 10_000L / requestsTotal);
            return new Snapshot(perMinute, requestsTotal, p50, p95,
                    quotaLimit, quotaRemaining, rejected, hitRateBps);
        }

        private void rollBuckets(long epochSec) {
            if (epochSec <= currentSecond) {
                return;
            }
            if (currentSecond == 0L) {
                currentSecond = epochSec;
                return;
            }
            long elapsed = Math.min(epochSec - currentSecond, BUCKETS);
            for (long offset = 1L; offset <= elapsed; offset++) {
                buckets[(int) Math.floorMod(currentSecond + offset, BUCKETS)] = 0L;
            }
            currentSecond = epochSec;
        }
    }
}
