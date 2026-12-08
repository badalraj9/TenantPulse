package com.tenantpulse.billing;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.tenantpulse.billing.AccountRepository.Account;
import com.tenantpulse.billing.AccountRepository.ConflictException;
import com.tenantpulse.tenancy.TenantTx;
import java.sql.ResultSet;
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
class AccountRepositoryUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID ACCOUNT_ID = UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    private static final UUID OTHER_ID = UUID.fromString("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");

    @Mock
    private TenantTx tenantTx;

    @Mock
    private JdbcClient jdbcClient;

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void createRunsTenantScopedInsertAndReturnsId() {
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<UUID> query = mock(JdbcClient.MappedQuerySpec.class);
        useJdbc(jdbc);
        when(jdbc.sql(any())).thenReturn(statement);
        when(statement.param(any())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.single()).thenReturn(ACCOUNT_ID);

        UUID id = new AccountRepository(tenantTx).create(TENANT, "CUSTOM", "Custom", "LIABILITY");

        assertEquals(ACCOUNT_ID, id);
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(jdbc).sql(sql.capture());
        assertTrue(sql.getValue().contains("INSERT INTO accounts"));
        assertTrue(sql.getValue().contains("RETURNING id"));
        ArgumentCaptor<Object> params = ArgumentCaptor.forClass(Object.class);
        verify(statement, org.mockito.Mockito.times(4)).param(params.capture());
        assertEquals(TENANT, params.getAllValues().get(0));
        assertEquals("CUSTOM", params.getAllValues().get(1));
        assertEquals("LIABILITY", params.getAllValues().get(3));
        verify(tenantTx).inTenantTx(eq(TENANT), any());
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void findByIdsBuildsOneParameterizedSelectAndMapsRows() throws Exception {
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<Account> query = mock(JdbcClient.MappedQuerySpec.class);
        ResultSet rs = mock(ResultSet.class);
        when(rs.getObject("id", UUID.class)).thenReturn(ACCOUNT_ID);
        when(rs.getObject("tenant_id", UUID.class)).thenReturn(TENANT);
        when(rs.getString("code")).thenReturn("ACCOUNTS_RECEIVABLE");
        when(rs.getString("name")).thenReturn("Accounts Receivable");
        when(rs.getString("account_type")).thenReturn("ASSET");
        AtomicReference<RowMapper<Account>> mapper = new AtomicReference<>();
        useJdbc(jdbc);
        when(jdbc.sql(any())).thenReturn(statement);
        when(statement.params(anyList())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenAnswer(invocation -> {
            mapper.set(invocation.getArgument(0));
            return query;
        });
        when(query.list()).thenAnswer(invocation -> List.of(mapper.get().mapRow(rs, 0)));

        List<Account> accounts = new AccountRepository(tenantTx)
                .findByIds(TENANT, List.of(ACCOUNT_ID, OTHER_ID));

        assertEquals(1, accounts.size());
        assertEquals("ACCOUNTS_RECEIVABLE", accounts.get(0).code());
        assertEquals(TENANT, accounts.get(0).tenantId());
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(jdbc).sql(sql.capture());
        assertEquals("SELECT id, tenant_id, code, name, account_type FROM accounts WHERE id IN (?, ?)",
                sql.getValue());
        ArgumentCaptor<List> params = ArgumentCaptor.forClass(List.class);
        verify(statement).params(params.capture());
        assertEquals(List.of(ACCOUNT_ID, OTHER_ID), params.getValue());
    }

    @Test
    void findByIdsWithEmptyListDoesNotQuery() {
        assertTrue(new AccountRepository(tenantTx).findByIds(TENANT, List.of()).isEmpty());
        verifyNoInteractions(tenantTx, jdbcClient);
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void findByCodeUsesTenantScopedLookup() {
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<Account> query = mock(JdbcClient.MappedQuerySpec.class);
        useJdbc(jdbc);
        when(jdbc.sql(any())).thenReturn(statement);
        when(statement.param(any())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.single()).thenReturn(new Account(
                ACCOUNT_ID, TENANT, "USAGE_REVENUE", "Usage Revenue", "REVENUE"));

        Account account = new AccountRepository(tenantTx).findByCode(TENANT, "USAGE_REVENUE");

        assertEquals("REVENUE", account.accountType());
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(jdbc).sql(sql.capture());
        assertTrue(sql.getValue().contains("WHERE tenant_id = ? AND code = ?"));
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void deleteRejectsAccountReferencedByLedgerLines() {
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec countStatement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<Long> countQuery = mock(JdbcClient.MappedQuerySpec.class);
        useJdbc(jdbc);
        when(jdbc.sql(contains("SELECT count(*)"))).thenReturn(countStatement);
        when(countStatement.param(any())).thenReturn(countStatement);
        when(countStatement.query(eq(Long.class))).thenReturn(countQuery);
        when(countQuery.single()).thenReturn(2L);

        assertThrows(ConflictException.class,
                () -> new AccountRepository(tenantTx).delete(TENANT, ACCOUNT_ID));

        verify(jdbc, never()).sql(contains("DELETE FROM accounts"));
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void deleteAllowsUnreferencedAccount() {
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec countStatement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<Long> countQuery = mock(JdbcClient.MappedQuerySpec.class);
        JdbcClient.StatementSpec deleteStatement = mock(JdbcClient.StatementSpec.class);
        useJdbc(jdbc);
        when(jdbc.sql(contains("SELECT count(*)"))).thenReturn(countStatement);
        when(countStatement.param(any())).thenReturn(countStatement);
        when(countStatement.query(eq(Long.class))).thenReturn(countQuery);
        when(countQuery.single()).thenReturn(0L);
        when(jdbc.sql(contains("DELETE FROM accounts"))).thenReturn(deleteStatement);
        when(deleteStatement.param(any())).thenReturn(deleteStatement);
        when(deleteStatement.update()).thenReturn(1);

        new AccountRepository(tenantTx).delete(TENANT, ACCOUNT_ID);

        verify(deleteStatement).update();
    }

    private void useJdbc(JdbcClient jdbc) {
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenAnswer(invocation -> {
            Function<JdbcClient, Object> work = invocation.getArgument(1);
            return work.apply(jdbc);
        });
    }
}
