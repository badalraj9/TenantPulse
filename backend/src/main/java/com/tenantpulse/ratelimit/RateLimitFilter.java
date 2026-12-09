package com.tenantpulse.ratelimit;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.config.RequestLoggingFilter;
import com.tenantpulse.config.TelemetryMetrics;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.slf4j.MDC;
import org.springframework.context.annotation.Lazy;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
@Order(20)
public class RateLimitFilter extends OncePerRequestFilter {

    private final RateLimitService rateLimitService;
    private final TenantLimitsRepository limitsRepository;
    private final TelemetryMetrics metrics;
    private final ObjectMapper mapper = new ObjectMapper();

    public RateLimitFilter(@Lazy RateLimitService rateLimitService, TenantLimitsRepository limitsRepository,
                           TelemetryMetrics metrics) {
        this.rateLimitService = rateLimitService;
        this.limitsRepository = limitsRepository;
        this.metrics = metrics;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !request.getRequestURI().startsWith("/v1/");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        UUID tenantId = TenantContext.get();
        if (tenantId == null) {
            chain.doFilter(request, response);
            return;
        }

        MDC.put("tenant_id", tenantId.toString());
        request.setAttribute(RequestLoggingFilter.TENANT_ID_ATTRIBUTE, tenantId);

        TenantLimits limits = limitsRepository.get(tenantId);
        long started = System.nanoTime();
        RateLimitService.Decision decision = rateLimitService.check(
                tenantId, limits.burstCapacity(), limits.refillPerSec(), limits.monthlyQuota());
        long latencyMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
        metrics.recordDecision(tenantId, latencyMs, !decision.allowed(), limits.monthlyQuota(),
                decision.remainingQuota(), decision.degradedLocal(), Instant.now().getEpochSecond());

        response.setHeader("X-RateLimit-Limit", String.valueOf(limits.burstCapacity()));
        response.setHeader("X-RateLimit-Remaining", String.valueOf(decision.remainingBurst()));
        response.setHeader("X-RateLimit-Reset", String.valueOf(decision.resetEpochSec()));
        if (decision.degradedLocal()) {
            response.setHeader("X-RateLimit-Mode", "degraded-local");
        }

        if (!decision.allowed()) {
            long retryAfter = Math.max(1L, decision.resetEpochSec() - Instant.now().getEpochSecond());
            response.setStatus(429);
            response.setContentType("application/json");
            response.setHeader("Retry-After", String.valueOf(retryAfter));
            mapper.writeValue(response.getOutputStream(),
                    ErrorEnvelope.of("RATE_LIMIT_EXCEEDED", "Rate limit exceeded"));
            return;
        }
        chain.doFilter(request, response);
    }
}
