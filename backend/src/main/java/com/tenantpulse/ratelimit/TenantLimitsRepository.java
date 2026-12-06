package com.tenantpulse.ratelimit;

import com.tenantpulse.tenancy.TenantTx;
import java.time.Clock;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

@Component
public class TenantLimitsRepository {

    private static final long CACHE_TTL_MS = 5_000L;

    private final TenantTx tenantTx;
    private final Clock clock;
    private final ConcurrentHashMap<UUID, CacheEntry> cache = new ConcurrentHashMap<>();

    @Autowired
    public TenantLimitsRepository(TenantTx tenantTx) {
        this(tenantTx, Clock.systemUTC());
    }

    TenantLimitsRepository(TenantTx tenantTx, Clock clock) {
        this.tenantTx = tenantTx;
        this.clock = clock;
    }

    public TenantLimits get(UUID tenantId) {
        long now = clock.millis();
        CacheEntry cached = cache.get(tenantId);
        if (cached != null && now - cached.cachedAtMillis() < CACHE_TTL_MS) {
            return cached.limits();
        }
        TenantLimits loaded = tenantTx.inTenantTx(tenantId, jdbc -> jdbc
                .sql("SELECT burst_capacity, refill_per_sec, monthly_quota FROM tenants WHERE id = ?")
                .param(tenantId)
                .query((rs, rowNum) -> new TenantLimits(
                        rs.getInt("burst_capacity"),
                        rs.getInt("refill_per_sec"),
                        rs.getLong("monthly_quota")))
                .single());
        cache.put(tenantId, new CacheEntry(loaded, now));
        return loaded;
    }

    public void evict(UUID tenantId) {
        cache.remove(tenantId);
    }

    private record CacheEntry(TenantLimits limits, long cachedAtMillis) {
    }
}
