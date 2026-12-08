package com.tenantpulse.billing;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class InvoicePdfRendererUnitTest {

    private final ObjectMapper mapper = new ObjectMapper();
    private final InvoicePdfRenderer renderer = new InvoicePdfRenderer();

    @Test
    void sameSnapshotRendersBitIdenticalBytes() throws Exception {
        JsonNode snapshot = snapshot(7_500L);

        byte[] first = renderer.render(snapshot);
        byte[] second = renderer.render(mapper.readTree(snapshot.toString()));

        assertArrayEquals(first, second);
        assertTrue(new String(first, 0, 5, StandardCharsets.US_ASCII).startsWith("%PDF"));
        String pdf = new String(first, StandardCharsets.ISO_8859_1);
        assertTrue(pdf.contains("/CreationDate"));
        assertTrue(pdf.contains("/ID"));
    }

    @Test
    void differentSnapshotProducesDifferentBytes() throws Exception {
        byte[] first = renderer.render(snapshot(7_500L));
        byte[] second = renderer.render(snapshot(7_501L));

        assertFalse(java.util.Arrays.equals(first, second));
    }

    private JsonNode snapshot(long totalMinor) throws Exception {
        return mapper.readTree("""
                {"tenant_id":"11111111-1111-1111-1111-111111111111","period":"2026-12",
                 "period_start":"2026-12-01T00:00:00Z","period_end":"2027-01-01T00:00:00Z",
                 "currency_code":"USD","usage_quantity":150,"model":"GRADUATED",
                 "base_minor":0,"usage_minor":%d,"total_minor":%d}
                """.formatted(totalMinor, totalMinor));
    }
}
