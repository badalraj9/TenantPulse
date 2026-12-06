package com.tenantpulse.ratelimit;

import java.time.Clock;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.stereotype.Component;

@Component
public class RedisCircuitBreaker {

    static final int FAILURE_THRESHOLD = 3;
    static final long OPEN_DURATION_MS = 15_000L;

    private final Clock clock;
    private final AtomicInteger consecutiveFailures = new AtomicInteger();
    private final AtomicLong openUntilMillis = new AtomicLong();
    private final AtomicBoolean probeInFlight = new AtomicBoolean();

    public RedisCircuitBreaker() {
        this(Clock.systemUTC());
    }

    RedisCircuitBreaker(Clock clock) {
        this.clock = clock;
    }

    public boolean allowRedisCall() {
        long openUntil = openUntilMillis.get();
        if (openUntil == 0L) {
            return true;
        }
        if (clock.millis() >= openUntil) {
            return probeInFlight.compareAndSet(false, true);
        }
        return false;
    }

    public void recordSuccess() {
        probeInFlight.set(false);
        consecutiveFailures.set(0);
        openUntilMillis.set(0L);
    }

    public void recordFailure() {
        boolean wasProbe = probeInFlight.getAndSet(false);
        int failures = consecutiveFailures.incrementAndGet();
        if (wasProbe || failures >= FAILURE_THRESHOLD) {
            openUntilMillis.set(clock.millis() + OPEN_DURATION_MS);
            consecutiveFailures.set(0);
        }
    }

    public boolean isOpen() {
        return openUntilMillis.get() > clock.millis();
    }

    public boolean isProbeInFlight() {
        return probeInFlight.get();
    }
}
