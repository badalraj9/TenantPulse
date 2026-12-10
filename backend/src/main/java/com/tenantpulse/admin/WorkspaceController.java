package com.tenantpulse.admin;

import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/admin/settings")
public class WorkspaceController {

    private static final Set<String> VALID_ROLES = Set.of("OWNER", "ADMIN", "VIEWER");

    private final TenantTx tenantTx;
    private final RbacGuard rbacGuard;

    public WorkspaceController(TenantTx tenantTx, RbacGuard rbacGuard) {
        this.tenantTx = tenantTx;
        this.rbacGuard = rbacGuard;
    }

    public record WorkspaceSummary(String tenant_id, String name, String currency_code,
                                   String plan_type) {
    }

    public record Member(String id, String email, String role) {
    }

    public record UpdateMemberRoleRequest(String role) {
    }

    @GetMapping("/workspace")
    public WorkspaceSummary workspace(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        UUID tenantId = TenantContext.require();
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc
                .sql("SELECT id, name, currency_code, plan_type FROM tenants WHERE id = ?")
                .param(tenantId)
                .query((rs, rowNum) -> new WorkspaceSummary(
                        rs.getObject("id", UUID.class).toString(),
                        rs.getString("name"),
                        rs.getString("currency_code"),
                        rs.getString("plan_type")))
                .single());
    }

    @GetMapping("/members")
    public List<Member> members(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        UUID tenantId = TenantContext.require();
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc
                .sql("SELECT id, email, role FROM users ORDER BY email")
                .query((rs, rowNum) -> new Member(
                        rs.getObject("id", UUID.class).toString(),
                        rs.getString("email"),
                        rs.getString("role")))
                .list());
    }

    @PutMapping("/members/{id}/role")
    public ResponseEntity<?> updateMemberRole(HttpServletRequest request,
                                              @PathVariable UUID id,
                                              @RequestBody UpdateMemberRoleRequest body) {
        rbacGuard.requireRole(request, Role.OWNER);
        String role = body == null ? null : body.role();
        if (role == null || !VALID_ROLES.contains(role)) {
            return ResponseEntity.badRequest()
                    .body(ErrorEnvelope.of("INVALID_ROLE", "role must be OWNER, ADMIN or VIEWER"));
        }

        UUID tenantId = TenantContext.require();
        Member updated = tenantTx.inTenantTx(tenantId, jdbc -> {
            List<String> emails = jdbc
                    .sql("SELECT email FROM users WHERE id = ?")
                    .param(id)
                    .query(String.class)
                    .list();
            if (emails.isEmpty()) {
                return null;
            }
            jdbc.sql("UPDATE users SET role = ? WHERE id = ?")
                    .param(role)
                    .param(id)
                    .update();
            return new Member(id.toString(), emails.get(0), role);
        });

        if (updated == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(ErrorEnvelope.of("MEMBER_NOT_FOUND", "Member not found"));
        }
        return ResponseEntity.ok(updated);
    }
}
