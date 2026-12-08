package com.tenantpulse.billing;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Calendar;
import java.util.HexFormat;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.openpdf.text.Document;
import org.openpdf.text.Paragraph;
import org.openpdf.text.pdf.PdfDate;
import org.openpdf.text.pdf.PdfWriter;
import org.springframework.stereotype.Component;

@Component
public class InvoicePdfRenderer {

    private static final Pattern TRAILER_ID =
            Pattern.compile("(/ID\\s*\\[\\s*<)([0-9A-Fa-f]+)(>\\s*<)([0-9A-Fa-f]+)(>\\s*\\])");

    public byte[] render(JsonNode snapshot) {
        try (ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            Document document = new Document();
            PdfWriter writer = PdfWriter.getInstance(document, output);
            writer.setPdfVersion(PdfWriter.VERSION_1_7);
            document.addProducer("tenantpulse");
            // OpenPDF otherwise embeds the wall clock; pin both dates for bit-identical output.
            document.addCreationDate(new PdfDate(fixedDate()));
            document.addModificationDate(new PdfDate(fixedDate()));
            document.open();
            document.add(new Paragraph("Invoice " + field(snapshot, "period")));
            document.add(new Paragraph("Tenant: " + field(snapshot, "tenant_id")));
            document.add(new Paragraph("Period: " + field(snapshot, "period_start")
                    + " to " + field(snapshot, "period_end")));
            document.add(new Paragraph("Currency: " + field(snapshot, "currency_code")));
            document.add(new Paragraph("Usage quantity: " + field(snapshot, "usage_quantity")));
            document.add(new Paragraph("Pricing model: " + field(snapshot, "model")));
            document.add(new Paragraph("Base (minor units): " + field(snapshot, "base_minor")));
            document.add(new Paragraph("Usage (minor units): " + field(snapshot, "usage_minor")));
            document.add(new Paragraph("Total (minor units): " + field(snapshot, "total_minor")));
            document.close();
            return normalizeTrailerId(output.toByteArray(), snapshot);
        } catch (Exception exception) {
            throw new IllegalStateException("Unable to render invoice PDF", exception);
        }
    }

    private static String field(JsonNode snapshot, String name) {
        JsonNode value = snapshot.get(name);
        return value == null || value.isNull() ? "" : value.asText();
    }

    private static Calendar fixedDate() {
        Calendar calendar = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        calendar.setTimeInMillis(0L);
        return calendar;
    }

    /** Pin OpenPDF's wall-clock dates and random trailer /ID to snapshot-derived values. */
    private static byte[] normalizeTrailerId(byte[] pdf, JsonNode snapshot) throws Exception {
        String content = new String(pdf, StandardCharsets.ISO_8859_1)
                .replaceAll("/CreationDate\\([^)]*\\)", "/CreationDate(D:19700101000000Z)")
                .replaceAll("/ModDate\\([^)]*\\)", "/ModDate(D:19700101000000Z)");
        Matcher matcher = TRAILER_ID.matcher(content);
        if (!matcher.find()) {
            return pdf;
        }
        byte[] digest = MessageDigest.getInstance("SHA-256")
                .digest(snapshot.toString().getBytes(StandardCharsets.UTF_8));
        String id = HexFormat.of().formatHex(digest).substring(0, 32).toUpperCase();
        String normalized = matcher.replaceFirst(match ->
                match.group(1) + id + match.group(3) + id + match.group(5));
        return normalized.getBytes(StandardCharsets.ISO_8859_1);
    }
}
