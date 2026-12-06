package com.tenantpulse.admin;

import com.tenantpulse.tenancy.ApiKeyAuthFilter;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import jakarta.servlet.http.HttpServletRequest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/admin/settings/api-keys")
public class SettingsController {

    private static final String BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    private static final SecureRandom RANDOM = new SecureRandom();

    private final TenantTx tenantTx;
    private final RbacGuard rbacGuard;

    public SettingsController(TenantTx tenantTx, RbacGuard rbacGuard) {
        this.tenantTx = tenantTx;
        this.rbacGuard = rbacGuard;
    }

    @GetMapping
    public List<Map<String, Object>> list(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        return tenantTx.inTenantTx(TenantContext.require(), jdbc -> jdbc
                .sql("SELECT id, name, key_prefix, revoked_at, created_at FROM api_keys ORDER BY created_at DESC")
                .query((rs, rowNum) -> {
                    Map<String, Object> row = new HashMap<>();
                    row.put("id", rs.getObject("id", UUID.class).toString());
                    row.put("name", rs.getString("name"));
                    row.put("key_prefix", rs.getString("key_prefix"));
                    row.put("revoked_at", rs.getTimestamp("revoked_at") == null
                            ? null : rs.getTimestamp("revoked_at").toInstant().toString());
                    row.put("created_at", rs.getTimestamp("created_at").toInstant().toString());
                    return row;
                })
                .list());
    }

    @PostMapping
    public Map<String, Object> create(HttpServletRequest request, @RequestBody CreateKeyRequest body) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        UUID tenantId = TenantContext.require();
        String prefix = randomBase62(8);
        String secret = randomBase62(32);
        byte[] salt = new byte[16];
        RANDOM.nextBytes(salt);
        byte[] hash = ApiKeyAuthFilter.hash(salt, secret);
        UUID id = UUID.randomUUID();
        tenantTx.inTenantTx(tenantId, jdbc -> {
            jdbc.sql("INSERT INTO api_keys (id, tenant_id, name, key_prefix, key_hash, salt, created_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, now())")
                    .param(id)
                    .param(tenantId)
                    .param(body.name())
                    .param(prefix)
                    .param(hash)
                    .param(salt)
                    .update();
            return null;
        });
        return Map.of(
                "id", id.toString(),
                "prefix", prefix,
                "key", "tp_live_" + prefix + "_" + secret);
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> revoke(HttpServletRequest request, @PathVariable UUID id) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        tenantTx.inTenantTx(TenantContext.require(), jdbc -> {
            jdbc.sql("UPDATE api_keys SET revoked_at = now() WHERE id = ?")
                    .param(id)
                    .update();
            return null;
        });
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }

    private static String randomBase62(int length) {
        StringBuilder value = new StringBuilder(length);
        for (int i = 0; i < length; i++) {
            value.append(BASE62.charAt(RANDOM.nextInt(BASE62.length())));
        }
        return value.toString();
    }

    public record CreateKeyRequest(String name) {
    }
}
