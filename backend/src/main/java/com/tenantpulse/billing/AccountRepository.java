package com.tenantpulse.billing;

import com.tenantpulse.tenancy.TenantTx;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
public class AccountRepository {

    private final TenantTx tenantTx;

    public AccountRepository(TenantTx tenantTx) {
        this.tenantTx = tenantTx;
    }

    public UUID create(UUID tenantId, String code, String name, String accountType) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                        "INSERT INTO accounts (tenant_id, code, name, account_type) "
                                + "VALUES (?, ?, ?, ?) RETURNING id")
                .param(tenantId)
                .param(code)
                .param(name)
                .param(accountType)
                .query((rs, rowNum) -> rs.getObject("id", UUID.class))
                .single());
    }

    public List<Account> findByIds(UUID tenantId, List<UUID> ids) {
        if (ids.isEmpty()) {
            return List.of();
        }
        StringBuilder sql = new StringBuilder(
                "SELECT id, tenant_id, code, name, account_type FROM accounts WHERE id IN (");
        for (int i = 0; i < ids.size(); i++) {
            if (i > 0) {
                sql.append(", ");
            }
            sql.append('?');
        }
        sql.append(')');
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(sql.toString())
                .params(ids)
                .query((rs, rowNum) -> new Account(
                        rs.getObject("id", UUID.class),
                        rs.getObject("tenant_id", UUID.class),
                        rs.getString("code"),
                        rs.getString("name"),
                        rs.getString("account_type")))
                .list());
    }

    public Account findByCode(UUID tenantId, String code) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                        "SELECT id, tenant_id, code, name, account_type FROM accounts "
                                + "WHERE tenant_id = ? AND code = ?")
                .param(tenantId)
                .param(code)
                .query((rs, rowNum) -> new Account(
                        rs.getObject("id", UUID.class),
                        rs.getObject("tenant_id", UUID.class),
                        rs.getString("code"),
                        rs.getString("name"),
                        rs.getString("account_type")))
                .single());
    }

    /** Accounts referenced by ledger lines are immutable. */
    public void delete(UUID tenantId, UUID accountId) {
        tenantTx.inTenantTx(tenantId, jdbc -> {
            Long references = jdbc.sql("SELECT count(*) FROM ledger_lines WHERE account_id = ?")
                    .param(accountId)
                    .query(Long.class)
                    .single();
            if (references != null && references > 0) {
                throw new ConflictException("Account " + accountId + " is referenced by ledger lines");
            }
            jdbc.sql("DELETE FROM accounts WHERE id = ? AND tenant_id = ?")
                    .param(accountId)
                    .param(tenantId)
                    .update();
            return null;
        });
    }

    public record Account(UUID id, UUID tenantId, String code, String name, String accountType) {
    }

    public static class ConflictException extends RuntimeException {
        public ConflictException(String message) {
            super(message);
        }
    }
}
