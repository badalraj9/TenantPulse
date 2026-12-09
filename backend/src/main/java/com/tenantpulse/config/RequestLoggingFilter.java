package com.tenantpulse.config;

import com.tenantpulse.tenancy.TenantContext;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Outermost filter: assigns request id, publishes MDC fields and emits one access log line. */
@Component
@Order(0)
public class RequestLoggingFilter extends OncePerRequestFilter {

    public static final String REQUEST_ID_ATTRIBUTE = "tenantpulse.request_id";
    public static final String TENANT_ID_ATTRIBUTE = "tenantpulse.tenant_id";

    private static final Logger log = LoggerFactory.getLogger(RequestLoggingFilter.class);
    private static final Pattern SAFE_REQUEST_ID = Pattern.compile("[A-Za-z0-9._:-]{1,64}");

    private final TelemetryMetrics metrics;

    public RequestLoggingFilter(TelemetryMetrics metrics) {
        this.metrics = metrics;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        long started = System.nanoTime();
        String requestId = sanitize(request.getHeader("X-Request-Id"));
        request.setAttribute(REQUEST_ID_ATTRIBUTE, requestId);
        response.setHeader("X-Request-Id", requestId);
        MDC.put("request_id", requestId);
        try {
            chain.doFilter(request, response);
        } finally {
            UUID tenantId = tenant(request);
            if (tenantId != null) {
                MDC.put("tenant_id", tenantId.toString());
            }
            MDC.put("latency_ms", String.valueOf(
                    TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)));
            log.info("event=request_completed method={} path={} status={}",
                    request.getMethod(), request.getRequestURI(), response.getStatus());
            metrics.recordRequest(tenantId, Instant.now().getEpochSecond());
            MDC.clear();
        }
    }

    private static UUID tenant(HttpServletRequest request) {
        Object attribute = request.getAttribute(TENANT_ID_ATTRIBUTE);
        if (attribute instanceof UUID uuid) {
            return uuid;
        }
        String fromMdc = MDC.get("tenant_id");
        if (fromMdc != null && !fromMdc.isBlank()) {
            try {
                return UUID.fromString(fromMdc);
            } catch (IllegalArgumentException ignored) {
                // Fall through to the thread-local context.
            }
        }
        return TenantContext.get();
    }

    private static String sanitize(String raw) {
        if (raw == null || !SAFE_REQUEST_ID.matcher(raw).matches()) {
            return UUID.randomUUID().toString();
        }
        return raw;
    }
}
