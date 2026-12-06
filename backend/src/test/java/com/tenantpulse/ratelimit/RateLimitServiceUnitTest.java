package com.tenantpulse.ratelimit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class RateLimitServiceUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Mock
    private RedisLuaRateLimiter redisLimiter;

    @Mock
    private RedisCircuitBreaker circuitBreaker;

    @Mock
    private LocalFallbackRateLimiter fallbackLimiter;

    @Test
    void redisSuccessIsNotDegraded() {
        when(circuitBreaker.allowRedisCall()).thenReturn(true);
        when(redisLimiter.check(TENANT, 10, 1, 100L))
                .thenReturn(new RedisLuaRateLimiter.Decision(true, 9, 123L, 99L, 0));
        RateLimitService service = service();

        RateLimitService.Decision decision = service.check(TENANT, 10, 1, 100L);

        assertTrue(decision.allowed());
        assertFalse(decision.degradedLocal());
        assertEquals(123L, decision.resetEpochSec());
        verify(circuitBreaker).recordSuccess();
    }

    @Test
    void openBreakerUsesDegradedLocalFallback() {
        when(circuitBreaker.allowRedisCall()).thenReturn(false);
        when(fallbackLimiter.check(TENANT, 10, 1))
                .thenReturn(new LocalFallbackRateLimiter.Decision(true, 9, 123L));
        RateLimitService service = service();

        RateLimitService.Decision decision = service.check(TENANT, 10, 1, 100L);

        assertTrue(decision.allowed());
        assertTrue(decision.degradedLocal());
        verify(redisLimiter, never()).check(any(), anyInt(), anyInt(), anyLong());
    }

    @Test
    void redisFailureUsesDegradedLocalFallback() {
        when(circuitBreaker.allowRedisCall()).thenReturn(true);
        when(redisLimiter.check(TENANT, 10, 1, 100L))
                .thenThrow(new IllegalStateException("redis down"));
        when(fallbackLimiter.check(TENANT, 10, 1))
                .thenReturn(new LocalFallbackRateLimiter.Decision(false, 0, 123L));
        RateLimitService service = service();

        RateLimitService.Decision decision = service.check(TENANT, 10, 1, 100L);

        assertFalse(decision.allowed());
        assertTrue(decision.degradedLocal());
        assertEquals(1, decision.rejectReason());
        verify(circuitBreaker).recordFailure();
    }

    private RateLimitService service() {
        return new RateLimitService(redisLimiter, circuitBreaker, fallbackLimiter);
    }
}
