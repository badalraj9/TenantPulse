package com.tenantpulse.ingestion;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.tenantpulse.tenancy.TenantTx;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;

@ExtendWith(MockitoExtension.class)
class RollupWorkerUnitTest {

    private static final UUID TENANT_1 = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID TENANT_2 = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final UUID TENANT_3 = UUID.fromString("33333333-3333-3333-3333-333333333333");
    private static final UUID ID_1 = UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    private static final UUID ID_2 = UUID.fromString("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");

    @Mock
    private RollupRepository repository;

    @Test
    void runOnceAggregatesEveryTenantAndReportsTotal() {
        when(repository.pendingTenants()).thenReturn(List.of(TENANT_1, TENANT_2));
        when(repository.rollupTenant(TENANT_1)).thenReturn(3);
        when(repository.rollupTenant(TENANT_2)).thenReturn(2);

        assertEquals(5, new RollupWorker(repository, 60_000L, false).runOnce());

        verify(repository).pendingTenants();
        verify(repository).rollupTenant(TENANT_1);
        verify(repository).rollupTenant(TENANT_2);
    }

    @Test
    void runOnceContinuesAfterOneTenantFails() {
        when(repository.pendingTenants()).thenReturn(List.of(TENANT_1, TENANT_2, TENANT_3));
        when(repository.rollupTenant(TENANT_1)).thenThrow(new RuntimeException("tenant 1 down"));
        when(repository.rollupTenant(TENANT_2)).thenReturn(4);
        when(repository.rollupTenant(TENANT_3)).thenReturn(1);

        assertEquals(5, new RollupWorker(repository, 60_000L, false).runOnce());

        verify(repository).rollupTenant(TENANT_3);
    }

    @Test
    void runOnceWithNoPendingTenantsDoesNothing() {
        when(repository.pendingTenants()).thenReturn(List.of());

        assertEquals(0, new RollupWorker(repository, 60_000L, false).runOnce());

        verify(repository, times(0)).rollupTenant(any());
    }

    @Test
    void pendingTenantDiscoveryFailsFastOutsidePerTenantLoop() {
        when(repository.pendingTenants()).thenThrow(new RuntimeException("db down"));

        assertThrows(RuntimeException.class,
                () -> new RollupWorker(repository, 60_000L, false).runOnce());

        verify(repository).pendingTenants();
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void pendingTenantsCallsDefinerFunctionWithoutTenantContext() {
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<UUID> query = mock(JdbcClient.MappedQuerySpec.class);
        when(jdbc.sql(anyString())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.list()).thenReturn(List.of(TENANT_1, TENANT_2));

        List<UUID> tenants = new RollupRepository(jdbc, mock(TenantTx.class)).pendingTenants();

        assertEquals(List.of(TENANT_1, TENANT_2), tenants);
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(jdbc).sql(sql.capture());
        assertEquals("SELECT tenant_id FROM pending_rollup_tenants()", sql.getValue());
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void rollupTenantClaimsAggregatesAndStampsInOneTransaction() {
        TenantTx tenantTx = mock(TenantTx.class);
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<UUID> query = mock(JdbcClient.MappedQuerySpec.class);
        AtomicReference<String> sql = new AtomicReference<>();
        when(tenantTx.inTenantTx(eq(TENANT_1), any())).thenAnswer(invocation -> {
            Function<JdbcClient, Object> work = invocation.getArgument(1);
            return work.apply(jdbc);
        });
        when(jdbc.sql(anyString())).thenAnswer(invocation -> {
            sql.set(invocation.getArgument(0));
            return statement;
        });
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.list()).thenReturn(List.of(ID_1, ID_2));

        assertEquals(2, new RollupRepository(mock(JdbcClient.class), tenantTx).rollupTenant(TENANT_1));

        verify(tenantTx, times(1)).inTenantTx(eq(TENANT_1), any());
        verify(jdbc, times(1)).sql(anyString());
        String statementSql = sql.get();
        assertTrue(statementSql.contains("claimed AS MATERIALIZED"));
        assertTrue(statementSql.contains("FOR UPDATE SKIP LOCKED"));
        assertTrue(statementSql.contains("LIMIT 5000"));
        assertTrue(statementSql.contains("date_trunc('hour', occurred_at AT TIME ZONE 'UTC')"
                + " AT TIME ZONE 'UTC'"));
        assertTrue(statementSql.contains("date_trunc('day', occurred_at AT TIME ZONE 'UTC')"
                + " AT TIME ZONE 'UTC'"));
        assertTrue(statementSql.contains("SUM(quantity)::bigint"));
        assertTrue(statementSql.contains("ON CONFLICT (tenant_id, metric_name, bucket_hour)"));
        assertTrue(statementSql.contains("ON CONFLICT (tenant_id, metric_name, bucket_day)"));
        assertTrue(statementSql.contains("UPDATE usage_events SET rolled_up_at = now()"));
        assertTrue(statementSql.contains("WHERE id IN (SELECT id FROM claimed)"));
        assertTrue(statementSql.contains("RETURNING id"));
    }
}
