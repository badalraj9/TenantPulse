package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;

import org.junit.jupiter.api.Test;

class HmacSignerUnitTest {

    private final HmacSigner signer = new HmacSigner();

    @Test
    void knownHmacVectorHasExactHeaderAndLowercaseHex() {
        // Independently calculated with System.Security.Cryptography.HMACSHA256.
        assertEquals("t=123,v1=28739ce20e2d3d0eb7847a31bca889409d78898aa78efb82e124f99ddd0818a2",
                signer.sign("key", 123L, "{}"));
    }

    @Test
    void timestampWhitespaceAndSecretArePartOfTheSignature() {
        String signature = signer.sign("key", 123L, "{}");
        assertNotEquals(signature, signer.sign("key", 124L, "{}"));
        assertNotEquals(signature, signer.sign("key", 123L, "{ }"));
        assertNotEquals(signature, signer.sign("other-key", 123L, "{}"));
        assertNotEquals(signer.sign("key", 123L, "\u20b9"), signer.sign("key", 123L, "?"));
    }
}
