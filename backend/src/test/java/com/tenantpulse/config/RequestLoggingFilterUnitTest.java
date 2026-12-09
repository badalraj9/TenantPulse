package com.tenantpulse.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.tenantpulse.tenancy.TenantContext;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class RequestLoggingFilterUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private final TelemetryMetrics metrics = new TelemetryMetrics();
    private final RequestLoggingFilter filter = new RequestLoggingFilter(metrics);

    @AfterEach
    void cleanup() {
        MDC.clear();
        TenantContext.clear();
    }

    @Test
    void assignsRequestIdAndClearsMdcAfterChain() throws Exception {
        MockHttpServletRequest request = request("/v1/events");
        MockHttpServletResponse response = new MockHttpServletResponse();
        AtomicBoolean mdcVisible = new AtomicBoolean();

        filter.doFilter(request, response, (req, res) -> mdcVisible.set(MDC.get("request_id") != null));

        assertTrue(mdcVisible.get());
        assertNull(MDC.get("request_id"));
        assertNull(MDC.get("latency_ms"));
        assertNull(MDC.get("tenant_id"));
        assertNotNull(response.getHeader("X-Request-Id"));
        assertEquals(response.getHeader("X-Request-Id"),
                request.getAttribute(RequestLoggingFilter.REQUEST_ID_ATTRIBUTE));
    }

    @Test
    void sanitizesInvalidInboundRequestId() throws Exception {
        MockHttpServletRequest request = request("/v1/events");
        request.addHeader("X-Request-Id", "bad\nid\u0001");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, (req, res) -> {
        });

        String assigned = response.getHeader("X-Request-Id");
        assertFalse(assigned.contains("\n"));
        assertEquals(assigned, UUID.fromString(assigned).toString());
    }

    @Test
    void capturesTenantPublishedByInnerFilter() throws Exception {
        MockHttpServletRequest request = request("/v1/events");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, (req, res) -> {
            MDC.put("tenant_id", TENANT.toString());
            req.setAttribute(RequestLoggingFilter.TENANT_ID_ATTRIBUTE, TENANT);
        });

        assertEquals(1L, metrics.overview(TENANT).get("requests_total"));
        assertEquals(0L, metrics.overview(UUID.randomUUID()).get("requests_total"));
        assertNull(MDC.get("tenant_id"));
    }

    private static MockHttpServletRequest request(String uri) {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", uri);
        request.setRequestURI(uri);
        return request;
    }
}
