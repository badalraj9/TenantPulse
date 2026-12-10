package com.tenantpulse.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.web.cors.CorsConfiguration;

class CorsConfigUnitTest {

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
}
