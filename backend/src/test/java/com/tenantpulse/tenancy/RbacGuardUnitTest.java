package com.tenantpulse.tenancy;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.web.GlobalExceptionHandler.ForbiddenException;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class RbacGuardUnitTest {

    private final RbacGuard guard = new RbacGuard();

    @Test
    void ownerAndAdminPassSecretsEndpoint() {
        assertDoesNotThrow(() -> guard.requireRole(requestWith(Role.OWNER), Role.OWNER, Role.ADMIN));
        assertDoesNotThrow(() -> guard.requireRole(requestWith(Role.ADMIN), Role.OWNER, Role.ADMIN));
    }

    @Test
    void viewerIsForbiddenOnSecretsEndpoint() {
        assertThrows(ForbiddenException.class,
                () -> guard.requireRole(requestWith(Role.VIEWER), Role.OWNER, Role.ADMIN));
    }

    @Test
    void adminIsForbiddenOnOwnerOnlyEndpoint() {
        assertThrows(ForbiddenException.class,
                () -> guard.requireRole(requestWith(Role.ADMIN), Role.OWNER));
    }

    @Test
    void missingRoleIsForbidden() {
        assertThrows(ForbiddenException.class,
                () -> guard.requireRole(new MockHttpServletRequest(), Role.OWNER, Role.ADMIN, Role.VIEWER));
    }

    private static MockHttpServletRequest requestWith(Role role) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setAttribute(RbacGuard.ROLE_ATTRIBUTE, role);
        return request;
    }
}
