package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.BeanCreationException;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;

class SecretCipherUnitTest {

    static final String KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    private final SecretCipher cipher = new SecretCipher(KEY);

    @Test
    void roundTripUsesTwelveByteIvAndSixteenByteTag() {
        String plaintext = "webhook-secret-\u20b9";
        String encrypted = cipher.encrypt(plaintext);
        assertEquals(plaintext, cipher.decrypt(encrypted));
        assertEquals(12 + plaintext.getBytes(StandardCharsets.UTF_8).length + 16,
                Base64.getDecoder().decode(encrypted).length);
        assertNotEquals(plaintext, encrypted);
    }

    @Test
    void eachEncryptionUsesAnIndependentRandomIv() {
        String first = cipher.encrypt("same-secret");
        String second = cipher.encrypt("same-secret");
        assertNotEquals(first.substring(0, 16), second.substring(0, 16));
        assertEquals(cipher.decrypt(first), cipher.decrypt(second));
    }

    @Test
    void alteredIvCiphertextOrTagCannotDecrypt() {
        byte[] encoded = Base64.getDecoder().decode(cipher.encrypt("secret"));
        for (int offset : new int[]{0, 12, encoded.length - 1}) {
            byte[] tampered = encoded.clone();
            tampered[offset] ^= 1;
            assertThrows(IllegalArgumentException.class,
                    () -> cipher.decrypt(Base64.getEncoder().encodeToString(tampered)));
        }
    }

    @Test
    void wrongKeyAndMalformedCiphertextsFailWithoutExposingInput() {
        SecretCipher wrongKey = new SecretCipher(Base64.getEncoder().encodeToString(new byte[32]));
        String encrypted = cipher.encrypt("never-expose-this-secret");
        assertEquals("Invalid encrypted webhook secret", assertThrows(IllegalArgumentException.class,
                () -> wrongKey.decrypt(encrypted)).getMessage());
        for (String invalid : new String[]{"", "!", "c2hvcnQ="}) {
            assertEquals("Invalid encrypted webhook secret", assertThrows(IllegalArgumentException.class,
                    () -> cipher.decrypt(invalid)).getMessage());
        }
    }

    @Test
    void invalidKeysAreRejectedBeforeAnyEncryption() {
        for (String invalid : new String[]{"", "!", Base64.getEncoder().encodeToString(new byte[31]),
                Base64.getEncoder().encodeToString(new byte[33])}) {
            assertEquals("WEBHOOK_ENCRYPTION_KEY must be Base64 encoding of 32 bytes",
                    assertThrows(IllegalArgumentException.class, () -> new SecretCipher(invalid)).getMessage());
        }
    }

    @Test
    void missingKeyFailsDuringSpringStartup() {
        try (var context = new AnnotationConfigApplicationContext()) {
            context.register(SecretCipher.class);
            BeanCreationException failure = assertThrows(BeanCreationException.class, context::refresh);
            assertTrue(failure.getMostSpecificCause().getMessage().contains("WEBHOOK_ENCRYPTION_KEY"));
        }
    }
}
