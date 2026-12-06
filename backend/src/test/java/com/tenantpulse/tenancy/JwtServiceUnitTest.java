package com.tenantpulse.tenancy;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.tenantpulse.tenancy.RbacGuard.Role;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class JwtServiceUnitTest {

    private static final String SECRET = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

    private final JwtService service = new JwtService(SECRET, 3600);

    @Test
    void issuedTokenVerifiesWithExpectedClaims() {
        UUID tenantId = UUID.randomUUID();
        String token = service.issue(tenantId, "owner@example.test", Role.OWNER);

        JwtService.Claims claims = service.verify(token);

        assertEquals(tenantId, claims.tenantId());
        assertEquals("owner@example.test", claims.subject());
        assertEquals(Role.OWNER, claims.role());
    }

    @Test
    void tamperedSignatureIsRejected() {
        String token = service.issue(UUID.randomUUID(), "viewer@example.test", Role.VIEWER);
        String[] parts = token.split("\\.", -1);
        char firstSignatureChar = parts[2].charAt(0);
        String tamperedSignature = (firstSignatureChar == 'A' ? "B" : "A") + parts[2].substring(1);
        String tampered = parts[0] + "." + parts[1] + "." + tamperedSignature;

        assertThrows(JwtService.InvalidTokenException.class, () -> service.verify(tampered));
    }

    @Test
    void expiredTokenIsRejected() {
        JwtService expiredService = new JwtService(SECRET, -1);
        String token = expiredService.issue(UUID.randomUUID(), "viewer@example.test", Role.VIEWER);

        assertThrows(JwtService.InvalidTokenException.class, () -> service.verify(token));
    }

    @Test
    void malformedTokenIsRejected() {
        assertThrows(JwtService.InvalidTokenException.class, () -> service.verify("not-a-jwt"));
    }
}
