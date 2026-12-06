package com.tenantpulse.ratelimit;

import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Lazy;
import org.springframework.stereotype.Component;

@Component
public class RateLimitService {

    private static final Logger log = LoggerFactory.getLogger(RateLimitService.class);

    private final RedisLuaRateLimiter redisLimiter;
    private final RedisCircuitBreaker circuitBreaker;
    private final LocalFallbackRateLimiter fallbackLimiter;

    public RateLimitService(@Lazy RedisLuaRateLimiter redisLimiter,
                            RedisCircuitBreaker circuitBreaker,
                            LocalFallbackRateLimiter fallbackLimiter) {
        this.redisLimiter = redisLimiter;
        this.circuitBreaker = circuitBreaker;
        this.fallbackLimiter = fallbackLimiter;
    }

    public Decision check(UUID tenantId, int burstCapacity, int refillPerSec, long monthlyQuota) {
        if (circuitBreaker.allowRedisCall()) {
            try {
                RedisLuaRateLimiter.Decision decision =
                        redisLimiter.check(tenantId, burstCapacity, refillPerSec, monthlyQuota);
                circuitBreaker.recordSuccess();
                return new Decision(
                        decision.allowed(), decision.remainingBurst(), decision.resetEpochSec(),
                        decision.remainingQuota(), decision.rejectReason(), false);
            } catch (RuntimeException exception) {
                circuitBreaker.recordFailure();
                log.warn("event=rate_limit_degraded tenant_id={} reason=redis_error mode=degraded-local message={}",
                        tenantId, exception.getMessage());
            }
        } else {
            log.warn("event=rate_limit_degraded tenant_id={} reason=breaker_open mode=degraded-local", tenantId);
        }

        LocalFallbackRateLimiter.Decision fallback =
                fallbackLimiter.check(tenantId, burstCapacity, refillPerSec);
        return new Decision(
                fallback.allowed(), fallback.remainingBurst(), fallback.resetEpochSec(),
                monthlyQuota, fallback.allowed() ? 0 : 1, true);
    }

    public record Decision(boolean allowed, long remainingBurst, long resetEpochSec,
                           long remainingQuota, int rejectReason, boolean degradedLocal) {
    }
}
