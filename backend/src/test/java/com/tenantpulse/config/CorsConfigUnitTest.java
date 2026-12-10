package com.tenantpulse.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.filter.CorsFilter;

class CorsConfigUnitTest {

    private static final String VERCEL_ORIGIN = "https://tenant-pulse-zeta.vercel.app";
    private static final String UNLISTED_ORIGIN = "https://not-allowed.example.com";

    @Test
    void parsesOriginsAndAppliesExplicitAllowLists() {
        CorsConfig config = new CorsConfig(
                "https://console.example.com, https://preview.example.com");

        assertEquals(
                List.of("https://console.example.com", "https://preview.example.com"),
                config.allowedOrigins());

        CorsConfiguration cors = config.corsConfiguration();
        assertEquals(config.allowedOrigins(), cors.getAllowedOriginPatterns());
        assertEquals(
                List.of("GET", "POST", "PUT", "DELETE", "OPTIONS"),
                cors.getAllowedMethods());
        assertEquals(
                List.of("Authorization", "Content-Type", "Accept"),
                cors.getAllowedHeaders());
        assertEquals(
                List.of(
                        "Retry-After",
                        "X-RateLimit-Limit",
                        "X-RateLimit-Remaining",
                        "X-RateLimit-Reset",
                        "X-RateLimit-Mode"),
                cors.getExposedHeaders());
        assertEquals(3600L, cors.getMaxAge());
    }

    @Test
    void emptyEnvironmentRegistersNoCorsMapping() {
        CorsConfig config = new CorsConfig("  , ");

        assertTrue(config.allowedOrigins().isEmpty());
        assertTrue(config.corsConfigurationSource().getCorsConfigurations().isEmpty());
    }

    @Test
    void corsFilterIsRegisteredAtHighestPrecedence() {
        CorsConfig config = new CorsConfig(VERCEL_ORIGIN);

        FilterRegistrationBean<CorsFilter> registration = config.corsFilterRegistration();

        assertEquals(Ordered.HIGHEST_PRECEDENCE, registration.getOrder());
        assertNotNull(registration.getFilter());
    }

    @Test
    void unauthenticatedPreflightFromAllowedOriginIsAnswered() throws Exception {
        CorsFilter filter = new CorsConfig(VERCEL_ORIGIN).corsFilter();
        MockHttpServletRequest request = preflight(VERCEL_ORIGIN);
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, new MockFilterChain());

        assertEquals(200, response.getStatus());
        assertEquals(VERCEL_ORIGIN, response.getHeader("Access-Control-Allow-Origin"));
        assertEquals("GET,POST,PUT,DELETE,OPTIONS",
                response.getHeader("Access-Control-Allow-Methods"));
        assertNotNull(response.getHeader("Access-Control-Allow-Headers"));
        String exposed = response.getHeader("Access-Control-Expose-Headers");
        assertNotNull(exposed);
        assertTrue(exposed.contains("Retry-After"));
        assertTrue(exposed.contains("X-RateLimit-Limit"));
        assertTrue(exposed.contains("X-RateLimit-Remaining"));
        assertTrue(exposed.contains("X-RateLimit-Reset"));
    }

    @Test
    void preflightFromUnlistedOriginIsRejected() throws Exception {
        CorsFilter filter = new CorsConfig(VERCEL_ORIGIN).corsFilter();
        MockHttpServletRequest request = preflight(UNLISTED_ORIGIN);
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, new MockFilterChain());

        assertEquals(403, response.getStatus());
        assertNull(response.getHeader("Access-Control-Allow-Origin"));
    }

    private static MockHttpServletRequest preflight(String origin) {
        MockHttpServletRequest request = new MockHttpServletRequest("OPTIONS",
                "/admin/telemetry/overview");
        request.addHeader("Origin", origin);
        request.addHeader("Access-Control-Request-Method", "GET");
        request.addHeader("Access-Control-Request-Headers", "authorization");
        return request;
    }
}
