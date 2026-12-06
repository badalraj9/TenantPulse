package com.tenantpulse.ratelimit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class LocalFallbackRateLimiterUnitTest {

    private static final UUID TENANT_A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID TENANT_B = UUID.fromString("22222222-2222-2222-2222-222222222222");

    @Test
    void consumesBurstThenRefillsDeterministically() {
        MutableClock clock = new MutableClock(1_000L);
        LocalFallbackRateLimiter limiter = new LocalFallbackRateLimiter(clock);

        LocalFallbackRateLimiter.Decision first = limiter.check(TENANT_A, 2, 1);
        assertTrue(first.allowed());
        assertEquals(1, first.remainingBurst());

        LocalFallbackRateLimiter.Decision second = limiter.check(TENANT_A, 2, 1);
        assertTrue(second.allowed());
        assertEquals(0, second.remainingBurst());

        assertFalse(limiter.check(TENANT_A, 2, 1).allowed());

        clock.advance(1_000L);
        LocalFallbackRateLimiter.Decision afterRefill = limiter.check(TENANT_A, 2, 1);
        assertTrue(afterRefill.allowed());
        assertEquals(0, afterRefill.remainingBurst());
    }

    @Test
    void bucketsAreIsolatedPerTenant() {
        LocalFallbackRateLimiter limiter = new LocalFallbackRateLimiter(new MutableClock(1_000L));
        assertTrue(limiter.check(TENANT_A, 2, 0).allowed());
        assertTrue(limiter.check(TENANT_A, 2, 0).allowed());
        assertFalse(limiter.check(TENANT_A, 2, 0).allowed());
        assertTrue(limiter.check(TENANT_B, 2, 0).allowed());
    }

    static final class MutableClock extends Clock {
        private long millis;

        MutableClock(long millis) {
            this.millis = millis;
        }

        void advance(long delta) {
            this.millis += delta;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return Instant.ofEpochMilli(millis);
        }

        @Override
        public long millis() {
            return millis;
        }
    }
}
