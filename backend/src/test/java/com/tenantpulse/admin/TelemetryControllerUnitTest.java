package com.tenantpulse.admin;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.verify;

import com.tenantpulse.config.TelemetryMetrics;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

@ExtendWith(MockitoExtension.class)
class TelemetryControllerUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Mock
    private RbacGuard rbacGuard;

    private final TelemetryMetrics metrics = new TelemetryMetrics();
    private TelemetryController controller;

    @BeforeEach
    void setUp() {
        controller = new TelemetryController(rbacGuard, metrics);
    }

    @AfterEach
    void cleanup() {
        TenantContext.clear();
    }

    @Test
    void viewerReadsTenantScopedOverview() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setAttribute(RbacGuard.ROLE_ATTRIBUTE, Role.VIEWER.name());
        TenantContext.set(TENANT);
        metrics.recordRequest(TENANT, 100L);

        ResponseEntity<Map<String, Object>> response = controller.overview(request);

        assertEquals(200, response.getStatusCode().value());
        assertEquals(1L, response.getBody().get("requests_total"));
        verify(rbacGuard).requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
    }

    @Test
    void missingTenantContextFailsClosed() {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setAttribute(RbacGuard.ROLE_ATTRIBUTE, Role.OWNER.name());
        TenantContext.clear();

        assertThrows(IllegalStateException.class, () -> controller.overview(request));
    }
}
