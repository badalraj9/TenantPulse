package com.tenantpulse.admin;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.tenantpulse.admin.WorkspaceController.Member;
import com.tenantpulse.admin.WorkspaceController.UpdateMemberRoleRequest;
import com.tenantpulse.admin.WorkspaceController.WorkspaceSummary;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.ErrorEnvelope;
import java.util.List;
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
class WorkspaceControllerUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID MEMBER = UUID.fromString("a3333333-3333-3333-3333-333333333333");

    @Mock
    private RbacGuard rbacGuard;

    @Mock
    private TenantTx tenantTx;

    private WorkspaceController controller;
    private MockHttpServletRequest request;

    @BeforeEach
    void setUp() {
        controller = new WorkspaceController(tenantTx, rbacGuard);
        request = new MockHttpServletRequest();
        TenantContext.set(TENANT);
    }

    @AfterEach
    void tearDown() {
        TenantContext.clear();
    }

    @Test
    void workspaceAllowsAllRolesAndReturnsTenantSummary() {
        WorkspaceSummary summary =
                new WorkspaceSummary(TENANT.toString(), "Tenant A", "USD", "STANDARD");
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenReturn(summary);

        assertEquals(summary, controller.workspace(request));
        verify(rbacGuard).requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
    }

    @Test
    void membersAllowAllRolesAndReturnRoster() {
        List<Member> members = List.of(new Member(MEMBER.toString(), "viewer@a.test", "VIEWER"));
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenReturn(members);

        assertEquals(members, controller.members(request));
        verify(rbacGuard).requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
    }

    @Test
    void roleChangeRequiresOwnerOnly() {
        Member updated = new Member(MEMBER.toString(), "viewer@a.test", "ADMIN");
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenReturn(updated);

        assertEquals(200, controller.updateMemberRole(request, MEMBER,
                new UpdateMemberRoleRequest("ADMIN")).getStatusCode().value());
        verify(rbacGuard).requireRole(request, Role.OWNER);
    }

    @Test
    void invalidRoleReturns400WithoutTouchingDatabase() {
        ResponseEntity<?> invalid = controller.updateMemberRole(request, MEMBER,
                new UpdateMemberRoleRequest("SUPERUSER"));
        ResponseEntity<?> missing = controller.updateMemberRole(request, MEMBER,
                new UpdateMemberRoleRequest(null));

        assertEquals(400, invalid.getStatusCode().value());
        assertEquals("INVALID_ROLE", errorCode(invalid));
        assertEquals(400, missing.getStatusCode().value());
        assertEquals("INVALID_ROLE", errorCode(missing));
        verify(tenantTx, never()).inTenantTx(any(), any());
    }

    @Test
    void unknownMemberReturns404() {
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenReturn(null);

        ResponseEntity<?> response = controller.updateMemberRole(request, MEMBER,
                new UpdateMemberRoleRequest("ADMIN"));

        assertEquals(404, response.getStatusCode().value());
        assertEquals("MEMBER_NOT_FOUND", errorCode(response));
    }

    @Test
    void ownerChangesRoleReturns200WithIdEmailAndRole() {
        Member updated = new Member(MEMBER.toString(), "viewer@a.test", "ADMIN");
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenReturn(updated);

        ResponseEntity<?> response = controller.updateMemberRole(request, MEMBER,
                new UpdateMemberRoleRequest("ADMIN"));

        assertEquals(200, response.getStatusCode().value());
        assertEquals(updated, response.getBody());
    }

    private static String errorCode(ResponseEntity<?> response) {
        return ((ErrorEnvelope) response.getBody()).error().code();
    }
}
