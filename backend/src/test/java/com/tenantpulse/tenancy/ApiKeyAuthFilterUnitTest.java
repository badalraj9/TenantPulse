package com.tenantpulse.tenancy;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class ApiKeyAuthFilterUnitTest {

    @Test
    void saltedSha256ComparisonAcceptsCorrectSecret() {
        byte[] salt = "salt-123456789012".getBytes(StandardCharsets.UTF_8);
        String secret = "abcdefghijklmnopqrstuvwxyz012345";
        byte[] hash = ApiKeyAuthFilter.hash(salt, secret);

        assertTrue(ApiKeyAuthFilter.hashMatches(salt, hash, secret));
    }

    @Test
    void saltedSha256ComparisonRejectsWrongSecretAndMissingHash() {
        byte[] salt = "salt-123456789012".getBytes(StandardCharsets.UTF_8);
        String secret = "abcdefghijklmnopqrstuvwxyz012345";
        byte[] hash = ApiKeyAuthFilter.hash(salt, secret);

        assertFalse(ApiKeyAuthFilter.hashMatches(salt, hash, "wrong-secret"));
        assertFalse(ApiKeyAuthFilter.hashMatches(salt, null, secret));
        assertFalse(ApiKeyAuthFilter.hashMatches("other-salt".getBytes(StandardCharsets.UTF_8), hash, secret));
    }
}
