package com.tenantpulse.admin;

import com.tenantpulse.billing.InvoicePdfRenderer;
import com.tenantpulse.billing.InvoiceService;
import com.tenantpulse.billing.InvoiceService.Invoice;
import com.tenantpulse.billing.InvoiceService.NotFoundException;
import com.tenantpulse.billing.PricingCalculator.InvalidPricingException;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.http.HttpServletRequest;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/admin/billing")
public class BillingController {

    private final RbacGuard rbacGuard;
    private final TenantTx tenantTx;
    private final InvoiceService invoiceService;
    private final InvoicePdfRenderer renderer;

    public BillingController(RbacGuard rbacGuard, TenantTx tenantTx,
                             InvoiceService invoiceService, InvoicePdfRenderer renderer) {
        this.rbacGuard = rbacGuard;
        this.tenantTx = tenantTx;
        this.invoiceService = invoiceService;
        this.renderer = renderer;
    }

    @GetMapping("/ledger")
    public ResponseEntity<?> ledger(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        UUID tenantId = TenantContext.require();
        List<LedgerRow> rows = tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                        "SELECT j.id AS entry_id, j.entry_type, j.occurred_at, "
                                + "a.code AS account_code, l.debit_minor, l.credit_minor "
                                + "FROM journal_entries j "
                                + "JOIN ledger_lines l ON l.entry_id = j.id "
                                + "LEFT JOIN accounts a ON a.id = l.account_id "
                                + "ORDER BY j.occurred_at DESC, j.id DESC, l.id DESC")
                .query((rs, rowNum) -> new LedgerRow(
                        rs.getObject("entry_id", UUID.class),
                        rs.getString("entry_type"),
                        rs.getTimestamp("occurred_at").toInstant().toString(),
                        rs.getString("account_code"),
                        rs.getLong("debit_minor"),
                        rs.getLong("credit_minor")))
                .list());
        return ResponseEntity.ok(Map.of("entries", rows));
    }

    @GetMapping("/invoices")
    public ResponseEntity<?> invoices(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        UUID tenantId = TenantContext.require();
        return ResponseEntity.ok(Map.of("invoices", invoiceService.list(tenantId)));
    }

    @PostMapping("/invoices/generate")
    public ResponseEntity<?> generate(HttpServletRequest request,
                                      @RequestBody(required = false) GenerateRequest body) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        YearMonth period;
        try {
            period = body == null || body.period() == null || body.period().isBlank()
                    ? YearMonth.now(ZoneOffset.UTC)
                    : YearMonth.parse(body.period());
        } catch (DateTimeParseException exception) {
            return badRequest("period must be YYYY-MM");
        }

        UUID tenantId = TenantContext.require();
        try {
            Invoice invoice = invoiceService.generate(tenantId, period);
            return ResponseEntity.status(HttpStatus.CREATED).body(invoice);
        } catch (InvalidPricingException exception) {
            return badRequest(exception.getMessage());
        } catch (NotFoundException exception) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(ErrorEnvelope.of("NOT_FOUND", exception.getMessage()));
        } catch (DuplicateKeyException exception) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                    .body(ErrorEnvelope.of("INVOICE_EXISTS", "An invoice already exists for this period"));
        }
    }

    @GetMapping("/invoices/{id}/pdf")
    public ResponseEntity<?> pdf(HttpServletRequest request, @PathVariable UUID id) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        UUID tenantId = TenantContext.require();
        try {
            byte[] pdf = renderer.render(invoiceService.findById(tenantId, id).snapshot());
            return ResponseEntity.ok()
                    .contentType(MediaType.APPLICATION_PDF)
                    .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"invoice-" + id + ".pdf\"")
                    .body(pdf);
        } catch (NotFoundException exception) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(ErrorEnvelope.of("NOT_FOUND", exception.getMessage()));
        }
    }

    private static ResponseEntity<ErrorEnvelope> badRequest(String message) {
        return ResponseEntity.badRequest().body(ErrorEnvelope.of("INVALID_INVOICE", message));
    }

    public record GenerateRequest(String period) {
    }

    public record LedgerRow(UUID entry_id, String entry_type, String occurred_at,
                            String account_code, long debit_minor, long credit_minor) {
    }
}
