package com.tenantpulse.admin;

import com.tenantpulse.ratelimit.TenantLimits;
import com.tenantpulse.ratelimit.TenantLimitsRepository;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.http.HttpServletRequest;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/admin/settings/limits")
public class LimitsController {

    private final TenantTx tenantTx;
    private final RbacGuard rbacGuard;
    private final TenantLimitsRepository limitsRepository;

    public LimitsController(TenantTx tenantTx, RbacGuard rbacGuard,
                            TenantLimitsRepository limitsRepository) {
        this.tenantTx = tenantTx;
        this.rbacGuard = rbacGuard;
        this.limitsRepository = limitsRepository;
    }

    @GetMapping
    public TenantLimits get(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        UUID tenantId = TenantContext.require();
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc
                .sql("SELECT burst_capacity, refill_per_sec, monthly_quota FROM tenants WHERE id = ?")
                .param(tenantId)
                .query((rs, rowNum) -> new TenantLimits(
                        rs.getInt("burst_capacity"),
                        rs.getInt("refill_per_sec"),
                        rs.getLong("monthly_quota")))
                .single());
    }

    @PutMapping
    public ResponseEntity<?> put(HttpServletRequest request, @RequestBody TenantLimits limits) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        if (limits.burstCapacity() <= 0 || limits.refillPerSec() <= 0 || limits.monthlyQuota() <= 0) {
            return ResponseEntity.badRequest().body(ErrorEnvelope.of(
                    "INVALID_LIMITS",
                    "burstCapacity, refillPerSec and monthlyQuota must be positive"));
        }
        UUID tenantId = TenantContext.require();
        tenantTx.inTenantTx(tenantId, jdbc -> {
            jdbc.sql("UPDATE tenants SET burst_capacity = ?, refill_per_sec = ?, monthly_quota = ? WHERE id = ?")
                    .param(limits.burstCapacity())
                    .param(limits.refillPerSec())
                    .param(limits.monthlyQuota())
                    .param(tenantId)
                    .update();
            return null;
        });
        limitsRepository.evict(tenantId);
        return ResponseEntity.ok(limits);
    }
}
