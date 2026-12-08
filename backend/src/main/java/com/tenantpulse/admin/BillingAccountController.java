package com.tenantpulse.admin;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.tenantpulse.billing.AccountRepository;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/admin/billing")
public class BillingAccountController {

    private static final List<String> ACCOUNT_TYPES = List.of("ASSET", "REVENUE", "LIABILITY");

    private final RbacGuard rbacGuard;
    private final AccountRepository accountRepository;

    public BillingAccountController(RbacGuard rbacGuard, AccountRepository accountRepository) {
        this.rbacGuard = rbacGuard;
        this.accountRepository = accountRepository;
    }

    @PostMapping("/accounts")
    public ResponseEntity<?> create(HttpServletRequest request, @RequestBody AccountRequest body) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        if (body == null || isBlank(body.code()) || isBlank(body.name())
                || body.accountType() == null || !ACCOUNT_TYPES.contains(body.accountType())) {
            return ResponseEntity.badRequest().body(ErrorEnvelope.of(
                    "INVALID_ACCOUNT", "code, name and a valid account_type are required"));
        }

        String code = body.code().trim();
        String name = body.name().trim();
        UUID tenantId = TenantContext.require();
        try {
            UUID id = accountRepository.create(tenantId, code, name, body.accountType());
            return ResponseEntity.status(HttpStatus.CREATED)
                    .body(new AccountResponse(id, code, name, body.accountType()));
        } catch (DuplicateKeyException exception) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(ErrorEnvelope.of(
                    "ACCOUNT_EXISTS", "An account with code '" + code + "' already exists"));
        }
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    public record AccountRequest(String code, String name,
                                 @JsonAlias("account_type") String accountType) {
    }

    public record AccountResponse(UUID id, String code, String name, String accountType) {
    }
}
