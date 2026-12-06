package com.tenantpulse.tenancy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.Timestamp;
import java.util.List;
import java.util.UUID;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
@Order(10)
public class ApiKeyAuthFilter extends OncePerRequestFilter {

    private static final String KEY_PREFIX = "tp_live_";

    private final JdbcClient jdbcClient;
    private final ObjectMapper mapper = new ObjectMapper();

    public ApiKeyAuthFilter(JdbcClient jdbcClient) {
        this.jdbcClient = jdbcClient;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !request.getRequestURI().startsWith("/v1/");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String authorization = request.getHeader("Authorization");
        if (authorization == null || !authorization.startsWith("Bearer ")) {
            writeError(response, 401, "UNAUTHORIZED", "Missing API key");
            return;
        }
        String key = authorization.substring(7);
        if (!key.startsWith(KEY_PREFIX)) {
            writeError(response, 401, "UNAUTHORIZED", "Invalid API key format");
            return;
        }
        String[] parts = key.split("_", -1);
        if (parts.length != 4 || parts[2].length() != 8 || parts[3].isEmpty()) {
            writeError(response, 401, "UNAUTHORIZED", "Invalid API key format");
            return;
        }
        List<KeyRecord> matches = jdbcClient
                .sql("SELECT tenant_id, key_hash, salt, revoked_at FROM lookup_api_key(?)")
                .param(parts[2])
                .query((rs, rowNum) -> new KeyRecord(
                        rs.getObject("tenant_id", UUID.class),
                        rs.getBytes("key_hash"),
                        rs.getBytes("salt"),
                        rs.getTimestamp("revoked_at")))
                .list();
        if (matches.size() != 1 || matches.get(0).revokedAt() != null
                || !hashMatches(matches.get(0).salt(), matches.get(0).keyHash(), parts[3])) {
            writeError(response, 401, "UNAUTHORIZED", "Invalid API key");
            return;
        }
        TenantContext.set(matches.get(0).tenantId());
        try {
            chain.doFilter(request, response);
        } finally {
            TenantContext.clear();
        }
    }

    public static byte[] hash(byte[] salt, String secret) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update(salt);
            return digest.digest(secret.getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    public static boolean hashMatches(byte[] salt, byte[] expectedHash, String secret) {
        return expectedHash != null && MessageDigest.isEqual(expectedHash, hash(salt, secret));
    }

    private void writeError(HttpServletResponse response, int status, String code, String message)
            throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        mapper.writeValue(response.getOutputStream(), ErrorEnvelope.of(code, message));
    }

    private record KeyRecord(UUID tenantId, byte[] keyHash, byte[] salt, Timestamp revokedAt) {
    }
}
