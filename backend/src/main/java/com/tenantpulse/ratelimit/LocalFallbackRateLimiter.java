package com.tenantpulse.ratelimit;

import java.time.Clock;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;
import org.springframework.stereotype.Component;

@Component
public class LocalFallbackRateLimiter {

    private static final long MILLI_TOKENS_PER_TOKEN = 1_000L;

    private final ConcurrentHashMap<UUID, TokenBucket> buckets = new ConcurrentHashMap<>();
    private final Clock clock;

    public LocalFallbackRateLimiter() {
        this(Clock.systemUTC());
    }

    LocalFallbackRateLimiter(Clock clock) {
        this.clock = clock;
    }

    public Decision check(UUID tenantId, int burstCapacity, int refillPerSec) {
        long now = clock.millis();
        long capacityMilliTokens = (long) burstCapacity * MILLI_TOKENS_PER_TOKEN;
        long refillMilliTokensPerMs = Math.max(refillPerSec, 1);
        TokenBucket bucket = buckets.computeIfAbsent(
                tenantId, ignored -> new TokenBucket(capacityMilliTokens, now));
        return bucket.tryConsume(now, capacityMilliTokens, refillMilliTokensPerMs);
    }

    public record Decision(boolean allowed, long remainingBurst, long resetEpochSec) {
    }

    private static final class TokenBucket {

        private final ReentrantLock lock = new ReentrantLock();
        private long milliTokens;
        private long lastRefillMillis;

        TokenBucket(long capacityMilliTokens, long nowMillis) {
            this.milliTokens = capacityMilliTokens;
            this.lastRefillMillis = nowMillis;
        }

        Decision tryConsume(long nowMillis, long capacityMilliTokens, long refillMilliTokensPerMs) {
            lock.lock();
            try {
                long elapsed = Math.max(0L, nowMillis - lastRefillMillis);
                milliTokens = Math.min(capacityMilliTokens,
                        milliTokens + elapsed * refillMilliTokensPerMs);
                lastRefillMillis = nowMillis;
                boolean allowed = milliTokens >= MILLI_TOKENS_PER_TOKEN;
                if (allowed) {
                    milliTokens -= MILLI_TOKENS_PER_TOKEN;
                }
                long resetEpochSec = (nowMillis
                        + (capacityMilliTokens - milliTokens) / refillMilliTokensPerMs) / 1_000L;
                return new Decision(allowed, milliTokens / MILLI_TOKENS_PER_TOKEN, resetEpochSec);
            } finally {
                lock.unlock();
            }
        }
    }
}
