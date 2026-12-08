package com.tenantpulse.billing;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.tenantpulse.billing.AccountRepository.Account;
import com.tenantpulse.billing.PricingCalculator.Result;
import com.tenantpulse.tenancy.TenantTx;
import java.sql.Timestamp;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

@Service
public class InvoiceService {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String INVOICE_COLUMNS =
            "id, period_start, period_end, currency_code, total_minor, status, snapshot_json";

    private final TenantTx tenantTx;
    private final JdbcClient jdbcClient;
    private final PricingCalculator pricing;
    private final AccountRepository accounts;
    private final LedgerService ledger;

    public InvoiceService(TenantTx tenantTx, JdbcClient jdbcClient, PricingCalculator pricing,
                          AccountRepository accounts, LedgerService ledger) {
        this.tenantTx = tenantTx;
        this.jdbcClient = jdbcClient;
        this.pricing = pricing;
        this.accounts = accounts;
        this.ledger = ledger;
    }

    public record Invoice(UUID id, JsonNode snapshot, long totalMinor) {
    }

    public static class NotFoundException extends RuntimeException {
        public NotFoundException(String message) {
            super(message);
        }
    }

    public Invoice generate(UUID tenantId, YearMonth period) {
        return tenantTx.inTenantTx(tenantId, jdbc -> {
            Plan plan = jdbc.sql("SELECT model, config_json::text AS config_json FROM pricing_plans "
                            + "WHERE tenant_id = ? ORDER BY created_at, id LIMIT 1")
                    .param(tenantId)
                    .query((rs, rowNum) -> new Plan(rs.getString("model"), rs.getString("config_json")))
                    .optional()
                    .orElseThrow(() -> new NotFoundException("No pricing plan configured"));

            Timestamp start = Timestamp.from(period.atDay(1).atStartOfDay(ZoneOffset.UTC).toInstant());
            Timestamp end = Timestamp.from(period.plusMonths(1).atDay(1).atStartOfDay(ZoneOffset.UTC).toInstant());
            String currency = jdbc.sql("SELECT currency_code FROM tenants WHERE id = ?")
                    .param(tenantId)
                    .query(String.class)
                    .single();
            long usage = jdbc.sql("SELECT COALESCE(SUM(total_quantity), 0) FROM usage_rollups_daily "
                            + "WHERE tenant_id = ? AND bucket_day >= ? AND bucket_day < ?")
                    .param(tenantId)
                    .param(start)
                    .param(end)
                    .query(Long.class)
                    .single();

            JsonNode config;
            try {
                config = MAPPER.readTree(plan.configJson());
            } catch (Exception exception) {
                throw new PricingCalculator.InvalidPricingException("pricing_config is not valid JSON");
            }
            Result result = pricing.calculate(plan.model(), config, usage);

            ObjectNode snapshot = MAPPER.createObjectNode();
            snapshot.put("tenant_id", tenantId.toString());
            snapshot.put("period", period.toString());
            snapshot.put("period_start", start.toInstant().toString());
            snapshot.put("period_end", end.toInstant().toString());
            snapshot.put("currency_code", currency);
            snapshot.put("usage_quantity", usage);
            snapshot.put("model", plan.model());
            snapshot.set("pricing_config", config);
            snapshot.put("base_minor", result.baseMinor());
            snapshot.put("usage_minor", result.usageMinor());
            snapshot.put("total_minor", result.totalMinor());

            UUID invoiceId = jdbc.sql("INSERT INTO invoices "
                            + "(tenant_id, period_start, period_end, currency_code, total_minor, snapshot_json) "
                            + "VALUES (?, ?, ?, ?, ?, ?::jsonb) RETURNING id")
                    .param(tenantId)
                    .param(start)
                    .param(end)
                    .param(currency)
                    .param(result.totalMinor())
                    .param(snapshot.toString())
                    .query((rs, rowNum) -> rs.getObject("id", UUID.class))
                    .single();

            if (result.totalMinor() > 0) {
                Account receivable = accounts.findByCode(tenantId, "ACCOUNTS_RECEIVABLE");
                Account revenue = accounts.findByCode(tenantId, "USAGE_REVENUE");
                ledger.postInCurrentTx(tenantId, "invoice.generated", List.of(
                        new LedgerService.Line(receivable.id(), result.totalMinor(), 0L),
                        new LedgerService.Line(revenue.id(), 0L, result.totalMinor())));
            }
            return new Invoice(invoiceId, snapshot, result.totalMinor());
        });
    }

    public Invoice findById(UUID tenantId, UUID invoiceId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                        "SELECT " + INVOICE_COLUMNS + " FROM invoices WHERE id = ?")
                .param(invoiceId)
                .query((rs, rowNum) -> toInvoice(
                        rs.getObject("id", UUID.class), rs.getString("snapshot_json"), rs.getLong("total_minor")))
                .optional()
                .orElseThrow(() -> new NotFoundException("Invoice not found")));
    }

    public List<Invoice> list(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                        "SELECT " + INVOICE_COLUMNS + " FROM invoices ORDER BY period_start DESC, id DESC")
                .query((rs, rowNum) -> toInvoice(
                        rs.getObject("id", UUID.class), rs.getString("snapshot_json"), rs.getLong("total_minor")))
                .list());
    }

    private static Invoice toInvoice(UUID id, String snapshotJson, long totalMinor) {
        try {
            return new Invoice(id, MAPPER.readTree(snapshotJson), totalMinor);
        } catch (Exception exception) {
            throw new IllegalStateException("Stored invoice snapshot is not valid JSON", exception);
        }
    }

    record Plan(String model, String configJson) {
    }
}
