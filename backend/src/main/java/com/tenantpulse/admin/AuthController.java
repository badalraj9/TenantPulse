package com.tenantpulse.admin;

import com.tenantpulse.tenancy.JwtService;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.GlobalExceptionHandler.UnauthorizedException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/admin/auth")
public class AuthController {

    private final TenantTx tenantTx;
    private final JwtService jwtService;
    private final BCryptPasswordEncoder passwordEncoder = new BCryptPasswordEncoder();

    public AuthController(TenantTx tenantTx, JwtService jwtService) {
        this.tenantTx = tenantTx;
        this.jwtService = jwtService;
    }

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody LoginRequest request) {
        if (request.tenant_id() == null || request.email() == null || request.password() == null) {
            throw new UnauthorizedException("Incomplete credentials");
        }
        return tenantTx.inTenantTx(request.tenant_id(), jdbc -> {
            List<UserAuth> users = jdbc
                    .sql("SELECT password_hash, role FROM users WHERE email = ?")
                    .param(request.email())
                    .query((rs, rowNum) -> new UserAuth(
                            rs.getString("password_hash"), rs.getString("role")))
                    .list();
            if (users.isEmpty() || !passwordEncoder.matches(request.password(), users.get(0).passwordHash())) {
                throw new UnauthorizedException("Invalid credentials");
            }
            Role role = Role.valueOf(users.get(0).role());
            return Map.of(
                    "token", jwtService.issue(request.tenant_id(), request.email(), role),
                    "token_type", "Bearer");
        });
    }

    public record LoginRequest(UUID tenant_id, String email, String password) {
    }

    private record UserAuth(String passwordHash, String role) {
    }
}
