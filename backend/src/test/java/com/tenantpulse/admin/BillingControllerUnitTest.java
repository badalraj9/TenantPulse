package com.tenantpulse.admin;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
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
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

@ExtendWith(MockitoExtension.class)
class BillingControllerUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID INVOICE_ID = UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");

    @Mock
    private RbacGuard rbacGuard;

    @Mock
    private TenantTx tenantTx;

    @Mock
    private InvoiceService invoiceService;

    @Mock
    private InvoicePdfRenderer renderer;

    private BillingController controller;
    private MockHttpServletRequest request;

    @BeforeEach
    void setUp() {
        controller = new BillingController(rbacGuard, tenantTx, invoiceService, renderer);
        request = new MockHttpServletRequest();
        TenantContext.set(TENANT);
    }

    @AfterEach
    void tearDown() {
        TenantContext.clear();
    }

    @Test
    void generateIsOwnerAndAdminOnlyAndReturnsCreated() throws Exception {
        Invoice invoice = new Invoice(INVOICE_ID, snapshot(), 500L);
        when(invoiceService.generate(eq(TENANT), any())).thenReturn(invoice);

        ResponseEntity<?> response = controller.generate(request, new BillingController.GenerateRequest("2026-12"));

        assertEquals(201, response.getStatusCode().value());
        assertEquals(invoice, response.getBody());
        verify(rbacGuard).requireRole(request, Role.OWNER, Role.ADMIN);
    }

    @Test
    void generateMapsValidationNotFoundAndDuplicateErrors() {
        when(invoiceService.generate(eq(TENANT), any()))
                .thenThrow(new InvalidPricingException("bad tier"))
                .thenThrow(new NotFoundException("No pricing plan configured"))
                .thenThrow(new DuplicateKeyException("duplicate"));

        ResponseEntity<?> invalid = controller.generate(request, new BillingController.GenerateRequest("2026-13"));
        ResponseEntity<?> badPricing = controller.generate(request, new BillingController.GenerateRequest("2026-12"));
        ResponseEntity<?> missing = controller.generate(request, new BillingController.GenerateRequest("2026-12"));
        ResponseEntity<?> duplicate = controller.generate(request, new BillingController.GenerateRequest("2026-12"));

        assertEquals(400, invalid.getStatusCode().value());
        assertEquals("INVALID_INVOICE", ((ErrorEnvelope) invalid.getBody()).error().code());
        assertEquals(400, badPricing.getStatusCode().value());
        assertEquals(404, missing.getStatusCode().value());
        assertEquals("NOT_FOUND", ((ErrorEnvelope) missing.getBody()).error().code());
        assertEquals(409, duplicate.getStatusCode().value());
        assertEquals("INVOICE_EXISTS", ((ErrorEnvelope) duplicate.getBody()).error().code());
    }

    @Test
    void readEndpointsAllowAllThreeRoles() {
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenReturn(List.of());

        ResponseEntity<?> ledger = controller.ledger(request);
        assertEquals(200, ledger.getStatusCode().value());
        verify(rbacGuard).requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);

        when(invoiceService.list(TENANT)).thenReturn(List.of());
        ResponseEntity<?> invoices = controller.invoices(request);
        assertEquals(200, invoices.getStatusCode().value());

        verify(rbacGuard, org.mockito.Mockito.times(2))
                .requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
    }

    @Test
    void pdfReturnsApplicationPdfWithInlineFilename() throws Exception {
        byte[] pdf = "%PDF-1.7".getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        when(invoiceService.findById(TENANT, INVOICE_ID))
                .thenReturn(new Invoice(INVOICE_ID, snapshot(), 500L));
        when(renderer.render(any())).thenReturn(pdf);

        ResponseEntity<?> response = controller.pdf(request, INVOICE_ID);

        assertEquals(200, response.getStatusCode().value());
        assertEquals("application/pdf", response.getHeaders().getContentType().toString());
        assertEquals("inline; filename=\"invoice-" + INVOICE_ID + ".pdf\"",
                response.getHeaders().getFirst("Content-Disposition"));
        assertArrayEquals(pdf, (byte[]) response.getBody());
        verify(rbacGuard).requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
    }

    @Test
    void pdfMissingInvoiceReturns404() {
        when(invoiceService.findById(TENANT, INVOICE_ID))
                .thenThrow(new NotFoundException("Invoice not found"));

        ResponseEntity<?> response = controller.pdf(request, INVOICE_ID);

        assertEquals(404, response.getStatusCode().value());
        assertEquals("NOT_FOUND", ((ErrorEnvelope) response.getBody()).error().code());
    }

    private static com.fasterxml.jackson.databind.JsonNode snapshot() throws Exception {
        return new ObjectMapper().readTree("{\"tenant_id\":\"" + TENANT + "\",\"period\":\"2026-12\","
                + "\"total_minor\":500,\"model\":\"FLAT\"}");
    }
}
