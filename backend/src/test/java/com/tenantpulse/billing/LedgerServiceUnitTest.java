package com.tenantpulse.billing;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.tenantpulse.billing.AccountRepository.Account;
import com.tenantpulse.billing.LedgerService.Line;
import com.tenantpulse.tenancy.TenantTx;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;

@ExtendWith(MockitoExtension.class)
class LedgerServiceUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID OTHER_TENANT = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final UUID ACC_A = UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    private static final UUID ACC_B = UUID.fromString("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
    private static final UUID ENTRY_ID = UUID.fromString("cccccccc-cccc-cccc-cccc-cccccccccccc");

    @Mock
    private TenantTx tenantTx;

    @Mock
    private JdbcClient jdbcClient;

    @Mock
    private AccountRepository accountRepository;

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void postInsertsOneBalancedEntryAndMultiRowLines() {
        JdbcClient jdbc = mock(JdbcClient.class);
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenAnswer(invocation -> {
            Function<JdbcClient, Object> work = invocation.getArgument(1);
            return work.apply(jdbc);
        });
        when(accountRepository.findByIds(eq(TENANT), anyList()))
                .thenReturn(List.of(account(ACC_A, TENANT), account(ACC_B, TENANT)));
        Inserts inserts = stubInserts(jdbc);

        UUID id = new LedgerService(tenantTx, jdbcClient, accountRepository)
                .post(TENANT, "INVOICE", balancedLines(700L));

        assertEquals(ENTRY_ID, id);
        verify(tenantTx, times(1)).inTenantTx(eq(TENANT), any());
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(jdbc, times(2)).sql(sql.capture());
        String lineSql = sql.getAllValues().stream()
                .filter(value -> value.contains("INSERT INTO ledger_lines"))
                .findFirst().orElseThrow();
        assertEquals(1, count(lineSql, " VALUES "));
        assertEquals(2, count(lineSql, "(?, ?, ?, ?, ?)"));
        assertFalse(lineSql.contains("ON CONFLICT"));

        ArgumentCaptor<Object[]> params = ArgumentCaptor.forClass(Object[].class);
        verify(inserts.lineStatement).params(params.capture());
        assertEquals(10, params.getValue().length);
        assertEquals(TENANT, params.getValue()[0]);
        assertEquals(ENTRY_ID, params.getValue()[1]);
        assertEquals(ACC_A, params.getValue()[2]);
        assertEquals(700L, params.getValue()[3]);
        assertEquals(0L, params.getValue()[4]);
        assertEquals(700L, params.getValue()[9]);
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void postInCurrentTxJoinsTheCallerTransaction() {
        when(accountRepository.findByIds(eq(TENANT), anyList()))
                .thenReturn(List.of(account(ACC_A, TENANT), account(ACC_B, TENANT)));
        Inserts inserts = stubInserts(jdbcClient);

        UUID id = new LedgerService(tenantTx, jdbcClient, accountRepository)
                .postInCurrentTx(TENANT, "REVERSAL", reversalLines(700L));

        assertEquals(ENTRY_ID, id);
        verifyNoInteractions(tenantTx);
        ArgumentCaptor<Object[]> params = ArgumentCaptor.forClass(Object[].class);
        verify(inserts.lineStatement).params(params.capture());
        assertEquals(0L, params.getValue()[3]);
        assertEquals(700L, params.getValue()[4]);
    }

    @Test
    void overflowingTotalsFailBeforeAnyDatabaseWork() {
        List<Line> lines = List.of(
                new Line(ACC_A, Long.MAX_VALUE, 0L),
                new Line(ACC_B, 0L, Long.MAX_VALUE),
                new Line(ACC_A, 1L, 0L));

        assertThrows(ArithmeticException.class,
                () -> new LedgerService(tenantTx, jdbcClient, accountRepository)
                        .postInCurrentTx(TENANT, "X", lines));

        verifyNoInteractions(jdbcClient, accountRepository, tenantTx);
    }

    @Test
    void invalidLineSetsFailBeforeAnyDatabaseWork() {
        List<List<Line>> invalid = Arrays.asList(
                null,
                List.of(),
                List.of(new Line(ACC_A, 1L, 0L)),
                List.of(new Line(ACC_A, -1L, 0L), new Line(ACC_B, 0L, 1L)),
                List.of(new Line(null, 1L, 0L), new Line(ACC_B, 0L, 1L)),
                List.of(new Line(ACC_A, 0L, 0L), new Line(ACC_B, 0L, 0L)),
                List.of(new Line(ACC_A, 1L, 1L), new Line(ACC_B, 0L, 0L)),
                List.of(new Line(ACC_A, 700L, 0L), new Line(ACC_B, 0L, 800L)));

        for (List<Line> lines : invalid) {
            assertThrows(IllegalArgumentException.class,
                    () -> new LedgerService(tenantTx, jdbcClient, accountRepository)
                            .postInCurrentTx(TENANT, "X", lines));
        }
        verifyNoInteractions(jdbcClient, accountRepository, tenantTx);
    }

    @Test
    void foreignOrMissingAccountsFailBeforeWriting() {
        when(accountRepository.findByIds(eq(TENANT), anyList()))
                .thenReturn(List.of(account(ACC_A, OTHER_TENANT), account(ACC_B, TENANT)));
        LedgerService service = new LedgerService(tenantTx, jdbcClient, accountRepository);

        assertThrows(IllegalArgumentException.class,
                () -> service.postInCurrentTx(TENANT, "X", balancedLines(700L)));

        verifyNoInteractions(jdbcClient);
    }

    private static List<Line> balancedLines(long amount) {
        return List.of(new Line(ACC_A, amount, 0L), new Line(ACC_B, 0L, amount));
    }

    private static List<Line> reversalLines(long amount) {
        return List.of(new Line(ACC_A, 0L, amount), new Line(ACC_B, amount, 0L));
    }

    private static Account account(UUID id, UUID tenantId) {
        return new Account(id, tenantId, "code-" + id, "name", "ASSET");
    }

    private static int count(String value, String needle) {
        int count = 0;
        int index = value.indexOf(needle);
        while (index >= 0) {
            count++;
            index = value.indexOf(needle, index + needle.length());
        }
        return count;
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static Inserts stubInserts(JdbcClient jdbc) {
        JdbcClient.StatementSpec entryStatement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.StatementSpec lineStatement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<UUID> entryQuery = mock(JdbcClient.MappedQuerySpec.class);
        when(jdbc.sql(contains("INSERT INTO journal_entries"))).thenReturn(entryStatement);
        when(jdbc.sql(contains("INSERT INTO ledger_lines"))).thenReturn(lineStatement);
        when(entryStatement.param(any())).thenReturn(entryStatement);
        when(entryStatement.query(any(RowMapper.class))).thenReturn(entryQuery);
        when(entryQuery.single()).thenReturn(ENTRY_ID);
        when(lineStatement.params(any(Object[].class))).thenReturn(lineStatement);
        when(lineStatement.update()).thenReturn(1);
        return new Inserts(entryStatement, lineStatement);
    }

    private record Inserts(JdbcClient.StatementSpec entryStatement, JdbcClient.StatementSpec lineStatement) {
    }
}
