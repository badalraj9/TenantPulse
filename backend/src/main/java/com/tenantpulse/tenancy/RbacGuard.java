package com.tenantpulse.tenancy;

import com.tenantpulse.web.GlobalExceptionHandler.ForbiddenException;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Arrays;
import org.springframework.stereotype.Component;

@Component
public class RbacGuard {

    public static final String ROLE_ATTRIBUTE = "tenantpulse.role";

    public enum Role {
        OWNER, ADMIN, VIEWER
    }

    public void requireRole(HttpServletRequest request, Role... allowed) {
        Object raw = request.getAttribute(ROLE_ATTRIBUTE);
        Role role;
        if (raw instanceof Role r) {
            role = r;
        } else if (raw != null) {
            role = Role.valueOf(raw.toString());
        } else {
            role = null;
        }
        if (role == null || Arrays.stream(allowed).noneMatch(candidate -> candidate == role)) {
            throw new ForbiddenException("Insufficient role for this operation");
        }
    }
}
