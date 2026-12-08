package com.tenantpulse.billing;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.tenantpulse.billing.AccountRepository.Account;
import com.tenantpulse.billing.InvoiceService.Invoice;
import com.tenantpulse.billing.InvoiceService.NotFoundException;
import com.tenantpulse.billing.PricingCalculator.Result;
import com.tenantpulse.tenancy.TenantTx;
import java.time.YearMonth;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;

@ExtendWith(MockitoExtension.class)
class InvoiceServiceUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID INVOICE_ID = UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    private static final UUID AR_ID = UUID.fromString("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
    private static final UUID REVENUE_ID = UUID.fromString("cccccccc-cccc-cccc-cccc-cccccccccccc");
    private static final YearMonth PERIOD = YearMonth.of(2026, 12);

    @Mock
    private TenantTx tenantTx;

    @Mock
    private JdbcClient jdbcClient;

    @Mock
    private PricingCalculator pricing;

    @Mock
    private AccountRepository accounts;

    @Mock
    private LedgerService ledger;

    private InvoiceService service;

    @BeforeEach
    void setUp() {
        service = new InvoiceService(tenantTx, jdbcClient, pricing, accounts, ledger);
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void positiveTotalPostsBalancedReceivableAndRevenueEntry() {
        JdbcClient jdbc = mock(JdbcClient.class);
        useJdbc(jdbc);
        stubPlan(jdbc, Optional.of(new InvoiceService.Plan("FLAT", "{\"base_minor\":500}")));
        stubSingle(jdbc, "FROM tenants","USD");
        stubSingle(jdbc, "SUM(total_quantity)",100L);
        stubSingleByMapper(jdbc, "INSERT INTO invoices",INVOICE_ID);
        when(pricing.calculate(eq("FLAT"), any(), eq(100L))).thenReturn(new Result(500L, 0L, 500L));
        when(accounts.findByCode(TENANT, "ACCOUNTS_RECEIVABLE"))
                .thenReturn(new Account(AR_ID, TENANT, "ACCOUNTS_RECEIVABLE", "AR", "ASSET"));
        when(accounts.findByCode(TENANT, "USAGE_REVENUE"))
                .thenReturn(new Account(REVENUE_ID, TENANT, "USAGE_REVENUE", "Revenue", "REVENUE"));

        Invoice invoice = service.generate(TENANT, PERIOD);

        assertEquals(INVOICE_ID, invoice.id());
        assertEquals(500L, invoice.totalMinor());
        assertEquals(500L, invoice.snapshot().get("total_minor").asLong());
        assertEquals("USD", invoice.snapshot().get("currency_code").asText());
        assertEquals("FLAT", invoice.snapshot().get("model").asText());

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<LedgerService.Line>> lines = ArgumentCaptor.forClass(List.class);
        verify(ledger).postInCurrentTx(eq(TENANT), eq("invoice.generated"), lines.capture());
        assertEquals(2, lines.getValue().size());
        assertEquals(AR_ID, lines.getValue().get(0).accountId());
        assertEquals(500L, lines.getValue().get(0).debitMinor());
        assertEquals(REVENUE_ID, lines.getValue().get(1).accountId());
        assertEquals(500L, lines.getValue().get(1).creditMinor());
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void zeroTotalInvoiceIsPersistedWithoutLedgerPosting() {
        JdbcClient jdbc = mock(JdbcClient.class);
        useJdbc(jdbc);
        stubPlan(jdbc, Optional.of(new InvoiceService.Plan("FLAT", "{}")));
        stubSingle(jdbc, "FROM tenants","INR");
        stubSingle(jdbc, "SUM(total_quantity)",0L);
        stubSingleByMapper(jdbc, "INSERT INTO invoices",INVOICE_ID);
        when(pricing.calculate(eq("FLAT"), any(), eq(0L))).thenReturn(new Result(0L, 0L, 0L));

        Invoice invoice = service.generate(TENANT, PERIOD);

        assertEquals(0L, invoice.totalMinor());
        assertEquals(0L, invoice.snapshot().get("total_minor").asLong());
        verify(ledger, never()).postInCurrentTx(any(), any(), anyList());
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void duplicatePeriodIsPropagatedForControllerConflictMapping() {
        JdbcClient jdbc = mock(JdbcClient.class);
        useJdbc(jdbc);
        stubPlan(jdbc, Optional.of(new InvoiceService.Plan("FLAT", "{}")));
        stubSingle(jdbc, "FROM tenants","USD");
        stubSingle(jdbc, "SUM(total_quantity)",0L);
        JdbcClient.StatementSpec insert = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<UUID> query = mock(JdbcClient.MappedQuerySpec.class);
        when(jdbc.sql(contains("INSERT INTO invoices"))).thenReturn(insert);
        when(insert.param(any())).thenReturn(insert);
        when(insert.query(any(RowMapper.class))).thenReturn(query);
        when(query.single()).thenThrow(new DuplicateKeyException("duplicate"));
        when(pricing.calculate(eq("FLAT"), any(), eq(0L))).thenReturn(new Result(0L, 0L, 0L));

        assertThrows(DuplicateKeyException.class, () -> service.generate(TENANT, PERIOD));

        verify(ledger, never()).postInCurrentTx(any(), any(), anyList());
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void missingPricingPlanThrowsNotFound() {
        JdbcClient jdbc = mock(JdbcClient.class);
        useJdbc(jdbc);
        stubPlan(jdbc, Optional.empty());

        assertThrows(NotFoundException.class, () -> service.generate(TENANT, PERIOD));
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void missingInvoiceThrowsNotFound() {
        JdbcClient jdbc = mock(JdbcClient.class);
        useJdbc(jdbc);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<Invoice> query = mock(JdbcClient.MappedQuerySpec.class);
        when(jdbc.sql(contains("FROM invoices"))).thenReturn(statement);
        when(statement.param(any())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.optional()).thenReturn(Optional.empty());

        assertThrows(NotFoundException.class, () -> service.findById(TENANT, INVOICE_ID));
    }

    private void useJdbc(JdbcClient jdbc) {
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenAnswer(invocation -> {
            Function<JdbcClient, Object> work = invocation.getArgument(1);
            return work.apply(jdbc);
        });
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static void stubPlan(JdbcClient jdbc, Optional<InvoiceService.Plan> plan) {
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<InvoiceService.Plan> query = mock(JdbcClient.MappedQuerySpec.class);
        when(jdbc.sql(contains("FROM pricing_plans"))).thenReturn(statement);
        when(statement.param(any())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.optional()).thenReturn(plan);
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static void stubSingleByMapper(JdbcClient jdbc, String fragment, Object value) {
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<Object> query = mock(JdbcClient.MappedQuerySpec.class);
        when(jdbc.sql(contains(fragment))).thenReturn(statement);
        when(statement.param(any())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.single()).thenReturn(value);
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static void stubSingle(JdbcClient jdbc, String fragment, Object value) {
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<Object> query = mock(JdbcClient.MappedQuerySpec.class);
        when(jdbc.sql(contains(fragment))).thenReturn(statement);
        when(statement.param(any())).thenReturn(statement);
        when(statement.query(any(Class.class))).thenReturn(query);
        when(query.single()).thenReturn(value);
    }
}
