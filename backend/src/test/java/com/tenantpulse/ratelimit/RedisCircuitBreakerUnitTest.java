package com.tenantpulse.ratelimit;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class RedisCircuitBreakerUnitTest {

    @Test
    void opensAfterThreeFailuresAndAllowsExactlyOneProbeAfterFifteenSeconds() {
        MutableClock clock = new MutableClock(1_000L);
        RedisCircuitBreaker breaker = new RedisCircuitBreaker(clock);

        for (int attempt = 0; attempt < 3; attempt++) {
            assertTrue(breaker.allowRedisCall());
            breaker.recordFailure();
        }
        assertFalse(breaker.allowRedisCall());
        assertTrue(breaker.isOpen());

        clock.advance(14_999L);
        assertFalse(breaker.allowRedisCall());

        clock.advance(1L);
        assertTrue(breaker.allowRedisCall());
        assertTrue(breaker.isProbeInFlight());
        assertFalse(breaker.allowRedisCall());

        breaker.recordSuccess();
        assertFalse(breaker.isOpen());
        assertFalse(breaker.isProbeInFlight());
        assertTrue(breaker.allowRedisCall());
    }

    @Test
    void failedHalfOpenProbeReopensForAnotherFifteenSeconds() {
        MutableClock clock = new MutableClock(5_000L);
        RedisCircuitBreaker breaker = new RedisCircuitBreaker(clock);

        for (int attempt = 0; attempt < 3; attempt++) {
            assertTrue(breaker.allowRedisCall());
            breaker.recordFailure();
        }
        clock.advance(15_000L);
        assertTrue(breaker.allowRedisCall());
        breaker.recordFailure();

        assertTrue(breaker.isOpen());
        clock.advance(14_999L);
        assertFalse(breaker.allowRedisCall());
        clock.advance(1L);
        assertTrue(breaker.allowRedisCall());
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
