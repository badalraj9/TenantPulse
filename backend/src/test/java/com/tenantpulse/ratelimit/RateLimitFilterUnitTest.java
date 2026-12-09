package com.tenantpulse.ratelimit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.config.TelemetryMetrics;
import com.tenantpulse.tenancy.TenantContext;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.slf4j.MDC;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

@ExtendWith(MockitoExtension.class)
class RateLimitFilterUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final TenantLimits LIMITS = new TenantLimits(10, 1, 100L);

    @Mock
    private RateLimitService rateLimitService;

    @Mock
    private TenantLimitsRepository limitsRepository;

    private final TelemetryMetrics metrics = new TelemetryMetrics();
    private RateLimitFilter filter;

    @BeforeEach
    void setUp() {
        filter = new RateLimitFilter(rateLimitService, limitsRepository, metrics);
        TenantContext.set(TENANT);
    }

    @AfterEach
    void tearDown() {
        TenantContext.clear();
        MDC.clear();
    }

    @Test
    void allowedRequestSetsHeadersAndContinues() throws Exception {
        when(limitsRepository.get(TENANT)).thenReturn(LIMITS);
        when(rateLimitService.check(TENANT, 10, 1, 100L))
                .thenReturn(new RateLimitService.Decision(true, 9, 123L, 99L, 0, false));
        MockHttpServletResponse response = new MockHttpServletResponse();
        AtomicInteger chainCalls = new AtomicInteger();

        filter.doFilter(request("/v1/events"), response, (req, res) -> chainCalls.incrementAndGet());

        assertEquals(200, response.getStatus());
        assertEquals(1, chainCalls.get());
        assertEquals("10", response.getHeader("X-RateLimit-Limit"));
        assertEquals("9", response.getHeader("X-RateLimit-Remaining"));
        assertEquals("123", response.getHeader("X-RateLimit-Reset"));
        assertNull(response.getHeader("Retry-After"));
        assertNull(response.getHeader("X-RateLimit-Mode"));
    }

    @Test
    void rejectedRequestReturns429WithEnvelopeAndAllHeaders() throws Exception {
        long reset = Instant.now().getEpochSecond() + 60L;
        when(limitsRepository.get(TENANT)).thenReturn(LIMITS);
        when(rateLimitService.check(TENANT, 10, 1, 100L))
                .thenReturn(new RateLimitService.Decision(false, 0, reset, 99L, 1, false));
        MockHttpServletResponse response = new MockHttpServletResponse();
        AtomicInteger chainCalls = new AtomicInteger();

        filter.doFilter(request("/v1/events"), response, (req, res) -> chainCalls.incrementAndGet());

        assertEquals(429, response.getStatus());
        assertEquals(0, chainCalls.get());
        assertTrue(response.getContentType().contains("application/json"));
        int retryAfter = Integer.parseInt(response.getHeader("Retry-After"));
        assertTrue(retryAfter >= 1);
        assertEquals("10", response.getHeader("X-RateLimit-Limit"));
        assertEquals("0", response.getHeader("X-RateLimit-Remaining"));
        assertEquals(String.valueOf(reset), response.getHeader("X-RateLimit-Reset"));
        JsonNode error = new ObjectMapper().readTree(response.getContentAsString()).get("error");
        assertEquals("RATE_LIMIT_EXCEEDED", error.get("code").asText());
        assertTrue(error.get("request_id").asText().length() > 0);
    }

    @Test
    void degradedDecisionSetsModeHeader() throws Exception {
        when(limitsRepository.get(TENANT)).thenReturn(LIMITS);
        when(rateLimitService.check(TENANT, 10, 1, 100L))
                .thenReturn(new RateLimitService.Decision(true, 9, 123L, 99L, 0, true));
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request("/v1/events"), response, (req, res) -> {
        });

        assertEquals("degraded-local", response.getHeader("X-RateLimit-Mode"));
        assertEquals(200, response.getStatus());
    }

    @Test
    void healthzBypassesFilterEntirely() throws Exception {
        TenantContext.clear();
        MockHttpServletResponse response = new MockHttpServletResponse();
        AtomicInteger chainCalls = new AtomicInteger();

        filter.doFilter(request("/healthz"), response, (req, res) -> chainCalls.incrementAndGet());

        assertEquals(1, chainCalls.get());
        verifyNoInteractions(rateLimitService, limitsRepository);
    }

    private static MockHttpServletRequest request(String uri) {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", uri);
        request.setRequestURI(uri);
        return request;
    }
}
