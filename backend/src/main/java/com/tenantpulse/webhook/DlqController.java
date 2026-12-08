package com.tenantpulse.webhook;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.databind.JsonNode;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

@RestController
@RequestMapping("/admin/webhooks/dlq")
public class DlqController {

    private final RbacGuard rbacGuard;
    private final DlqRepository repository;

    public DlqController(RbacGuard rbacGuard, DlqRepository repository) {
        this.rbacGuard = rbacGuard;
        this.repository = repository;
    }

    public record PayloadRequest(@JsonAlias("payload_json") JsonNode payloadJson) {
    }

    @GetMapping
    public ResponseEntity<?> list(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        return ResponseEntity.ok(Map.of("entries", repository.list(TenantContext.require())));
    }

    @GetMapping("/{id}")
    public ResponseEntity<?> find(HttpServletRequest request, @PathVariable UUID id) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        return ResponseEntity.ok(repository.find(TenantContext.require(), id));
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> edit(HttpServletRequest request, @PathVariable UUID id,
                                  @RequestBody(required = false) PayloadRequest body) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        if (body == null || body.payloadJson() == null) {
            return invalid("payload_json is required and must contain valid JSON");
        }
        return ResponseEntity.ok(repository.edit(TenantContext.require(), id, body.payloadJson().toString()));
    }

    @PostMapping("/{id}/replay")
    public ResponseEntity<?> replay(HttpServletRequest request, @PathVariable UUID id) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        return ResponseEntity.status(HttpStatus.CREATED).body(repository.replay(TenantContext.require(), id));
    }

    @ExceptionHandler(DlqRepository.NotFoundException.class)
    public ResponseEntity<ErrorEnvelope> notFound() {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(ErrorEnvelope.of("WEBHOOK_DLQ_NOT_FOUND", "Webhook DLQ entry not found"));
    }

    @ExceptionHandler(DlqRepository.ConflictException.class)
    public ResponseEntity<ErrorEnvelope> replayed() {
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(ErrorEnvelope.of("WEBHOOK_DLQ_REPLAYED", "Webhook DLQ entry has already been replayed"));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class,
            DlqRepository.InvalidPayloadException.class})
    public ResponseEntity<ErrorEnvelope> malformed() {
        return invalid("A valid JSON payload and DLQ entry ID are required");
    }

    private static ResponseEntity<ErrorEnvelope> invalid(String message) {
        return ResponseEntity.badRequest().body(ErrorEnvelope.of("INVALID_WEBHOOK_DLQ", message));
    }
}
