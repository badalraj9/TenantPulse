package com.tenantpulse.admin;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthController {

    private final JdbcClient jdbcClient;

    public HealthController(JdbcClient jdbcClient) {
        this.jdbcClient = jdbcClient;
    }

    @GetMapping("/healthz")
    public Map<String, Object> health() {
        String postgres = "DOWN";
        try {
            jdbcClient.sql("SELECT 1").query(Integer.class).list().getFirst();
            postgres = "UP";
        } catch (Exception ignored) {
            // Database unreachable; report DOWN in health payload.
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", "UP".equals(postgres) ? "UP" : "DOWN");
        body.put("postgres", postgres);
        body.put("redis", "NOT_CONFIGURED");
        return body;
    }
}
