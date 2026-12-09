package com.tenantpulse.admin;

import com.tenantpulse.config.TelemetryMetrics;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/admin/telemetry")
public class TelemetryController {

    private final RbacGuard rbacGuard;
    private final TelemetryMetrics metrics;

    public TelemetryController(RbacGuard rbacGuard, TelemetryMetrics metrics) {
        this.rbacGuard = rbacGuard;
        this.metrics = metrics;
    }

    @GetMapping("/overview")
    public ResponseEntity<Map<String, Object>> overview(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        UUID tenantId = TenantContext.require();
        return ResponseEntity.ok(metrics.overview(tenantId));
    }
}
