package com.tenantpulse.tenancy;

import java.util.UUID;
import java.util.function.Function;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Component
public class TenantTx {

    private final TransactionTemplate transactionTemplate;
    private final JdbcClient jdbcClient;

    public TenantTx(PlatformTransactionManager transactionManager, JdbcClient jdbcClient) {
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.jdbcClient = jdbcClient;
    }

    public <T> T inTenantTx(UUID tenantId, Function<JdbcClient, T> work) {
        return transactionTemplate.execute(status -> {
            jdbcClient.sql("SELECT set_config('app.current_tenant_id', ?, true)")
                      .param(tenantId.toString())
                      .query(String.class)
                      .single();
            UUID previous = TenantContext.get();
            TenantContext.set(tenantId);
            try {
                return work.apply(jdbcClient);
            } finally {
                if (previous == null) {
                    TenantContext.clear();
                } else {
                    TenantContext.set(previous);
                }
            }
        });
    }
}
