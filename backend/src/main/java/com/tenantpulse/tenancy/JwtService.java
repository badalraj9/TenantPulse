package com.tenantpulse.tenancy;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

@Service
public class JwtService {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Base64.Encoder URL_ENCODER = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder URL_DECODER = Base64.getUrlDecoder();

    private final byte[] secret;
    private final long ttlSeconds;

    public JwtService(@Value("${app.jwt.secret}") String secret,
                      @Value("${app.jwt.ttl-seconds:3600}") long ttlSeconds) {
        this.secret = decodeSecret(secret);
        this.ttlSeconds = ttlSeconds;
    }

    private static byte[] decodeSecret(String value) {
        try {
            byte[] decoded = Base64.getDecoder().decode(value);
            if (decoded.length >= 32) {
                return decoded;
            }
        } catch (IllegalArgumentException ignored) {
            // Not standard Base64; fall through to raw UTF-8 bytes.
        }
        byte[] raw = value.getBytes(StandardCharsets.UTF_8);
        if (raw.length < 32) {
            throw new IllegalArgumentException("JWT_SECRET must be at least 32 bytes");
        }
        return raw;
    }

    public String issue(UUID tenantId, String subject, RbacGuard.Role role) {
        try {
            String header = URL_ENCODER.encodeToString(
                    MAPPER.writeValueAsBytes(Map.of("alg", "HS256", "typ", "JWT")));
            long now = Instant.now().getEpochSecond();
            String payload = URL_ENCODER.encodeToString(
                    MAPPER.writeValueAsBytes(Map.of(
                            "sub", subject,
                            "tenant_id", tenantId.toString(),
                            "role", role.name(),
                            "iat", now,
                            "exp", now + ttlSeconds)));
            String signingInput = header + "." + payload;
            return signingInput + "." + URL_ENCODER.encodeToString(sign(signingInput));
        } catch (Exception e) {
            throw new IllegalStateException("Unable to issue JWT", e);
        }
    }

    public Claims verify(String token) {
        try {
            String[] parts = token.split("\\.", -1);
            if (parts.length != 3) {
                throw new InvalidTokenException();
            }
            byte[] providedSignature = URL_DECODER.decode(parts[2]);
            if (!MessageDigest.isEqual(providedSignature, sign(parts[0] + "." + parts[1]))) {
                throw new InvalidTokenException();
            }
            Map<String, Object> claims = MAPPER.readValue(
                    URL_DECODER.decode(parts[1]), new TypeReference<>() {});
            Number exp = (Number) claims.get("exp");
            if (exp == null || exp.longValue() <= Instant.now().getEpochSecond()) {
                throw new InvalidTokenException();
            }
            UUID tenantId = UUID.fromString((String) claims.get("tenant_id"));
            RbacGuard.Role role = RbacGuard.Role.valueOf((String) claims.get("role"));
            return new Claims(tenantId, (String) claims.get("sub"), role);
        } catch (InvalidTokenException e) {
            throw e;
        } catch (Exception e) {
            throw new InvalidTokenException();
        }
    }

    private byte[] sign(String input) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret, "HmacSHA256"));
        return mac.doFinal(input.getBytes(StandardCharsets.UTF_8));
    }

    public record Claims(UUID tenantId, String subject, RbacGuard.Role role) {
    }

    public static class InvalidTokenException extends RuntimeException {
    }
}
