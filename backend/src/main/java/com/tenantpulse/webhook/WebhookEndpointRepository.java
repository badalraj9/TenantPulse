package com.tenantpulse.webhook;

import com.tenantpulse.tenancy.TenantTx;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

@Repository
public class WebhookEndpointRepository {

    // Read/response mapping deliberately excludes both plaintext and encrypted secrets.
    private static final String COLUMNS = "id, url, active, created_at";
    private static final RowMapper<Endpoint> MAPPER = (rs, rowNum) -> new Endpoint(
            rs.getObject("id", UUID.class), rs.getString("url"), rs.getBoolean("active"),
            rs.getTimestamp("created_at").toInstant());
    private final TenantTx tenantTx;
    private final SecretCipher cipher;

    public WebhookEndpointRepository(TenantTx tenantTx, SecretCipher cipher) {
        this.tenantTx = tenantTx;
        this.cipher = cipher;
    }

    public record Endpoint(UUID id, String url, boolean active, Instant createdAt) {
    }

    public static class NotFoundException extends RuntimeException {
        public NotFoundException() {
            super("Webhook endpoint not found");
        }
    }

    public List<Endpoint> list(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                "SELECT " + COLUMNS + " FROM webhook_endpoints ORDER BY created_at DESC, id")
                .query(MAPPER).list());
    }

    public Endpoint find(UUID tenantId, UUID id) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                "SELECT " + COLUMNS + " FROM webhook_endpoints WHERE id = ?")
                .param(id).query(MAPPER).optional().orElseThrow(NotFoundException::new));
    }

    public Endpoint create(UUID tenantId, String url, String signingSecret, boolean active) {
        String encrypted = cipher.encrypt(signingSecret);
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                "INSERT INTO webhook_endpoints (tenant_id, url, signing_secret_enc, active) "
                        + "VALUES (?, ?, ?, ?) RETURNING " + COLUMNS)
                .param(tenantId).param(url).param(encrypted).param(active).query(MAPPER).single());
    }

    public Endpoint update(UUID tenantId, UUID id, String url, String signingSecret, Boolean active) {
        String encrypted = signingSecret == null ? null : cipher.encrypt(signingSecret);
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                "UPDATE webhook_endpoints SET url = ?, "
                        + "signing_secret_enc = COALESCE(?, signing_secret_enc), active = COALESCE(?, active) "
                        + "WHERE id = ? RETURNING " + COLUMNS)
                .param(url).param(encrypted).param(active).param(id)
                .query(MAPPER).optional().orElseThrow(NotFoundException::new));
    }

    public void delete(UUID tenantId, UUID id) {
        tenantTx.inTenantTx(tenantId, jdbc -> {
            if (jdbc.sql("DELETE FROM webhook_endpoints WHERE id = ?").param(id).update() == 0) {
                throw new NotFoundException();
            }
            return null;
        });
    }
}
