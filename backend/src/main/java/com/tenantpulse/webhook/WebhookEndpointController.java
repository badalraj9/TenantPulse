package com.tenantpulse.webhook;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.util.Map;
import java.util.UUID;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.DeleteMapping;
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
@RequestMapping("/admin/webhooks/endpoints")
public class WebhookEndpointController {

    private final RbacGuard rbacGuard;
    private final WebhookEndpointRepository repository;

    public WebhookEndpointController(RbacGuard rbacGuard, WebhookEndpointRepository repository) {
        this.rbacGuard = rbacGuard;
        this.repository = repository;
    }

    public record EndpointRequest(String url, @JsonAlias("signing_secret") String signingSecret, Boolean active) {
    }

    @GetMapping
    public ResponseEntity<?> list(HttpServletRequest request) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        return ResponseEntity.ok(Map.of("endpoints", repository.list(TenantContext.require())));
    }

    @GetMapping("/{id}")
    public ResponseEntity<?> find(HttpServletRequest request, @PathVariable UUID id) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        return ResponseEntity.ok(repository.find(TenantContext.require(), id));
    }

    @PostMapping
    public ResponseEntity<?> create(HttpServletRequest request, @RequestBody(required = false) EndpointRequest body) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        String url = body == null ? null : validUrl(body.url());
        if (url == null || body.signingSecret() == null || body.signingSecret().isBlank()) {
            return invalid("A valid http/https url and a non-blank signing_secret are required");
        }
        return ResponseEntity.status(HttpStatus.CREATED).body(repository.create(
                TenantContext.require(), url, body.signingSecret(), body.active() == null || body.active()));
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> update(HttpServletRequest request, @PathVariable UUID id,
                                    @RequestBody(required = false) EndpointRequest body) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        String url = body == null ? null : validUrl(body.url());
        if (url == null || (body.signingSecret() != null && body.signingSecret().isBlank())) {
            return invalid("A valid http/https url is required; signing_secret must be non-blank when provided");
        }
        return ResponseEntity.ok(repository.update(
                TenantContext.require(), id, url, body.signingSecret(), body.active()));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> delete(HttpServletRequest request, @PathVariable UUID id) {
        rbacGuard.requireRole(request, Role.OWNER, Role.ADMIN);
        repository.delete(TenantContext.require(), id);
        return ResponseEntity.noContent().build();
    }

    @ExceptionHandler(WebhookEndpointRepository.NotFoundException.class)
    public ResponseEntity<ErrorEnvelope> notFound() {
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(ErrorEnvelope.of("WEBHOOK_ENDPOINT_NOT_FOUND", "Webhook endpoint not found"));
    }

    @ExceptionHandler(DuplicateKeyException.class)
    public ResponseEntity<ErrorEnvelope> duplicate() {
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(ErrorEnvelope.of("WEBHOOK_ENDPOINT_EXISTS", "A webhook endpoint with this URL already exists"));
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<ErrorEnvelope> referenced() {
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .body(ErrorEnvelope.of("WEBHOOK_ENDPOINT_IN_USE", "Webhook endpoint is referenced by delivery history"));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class})
    public ResponseEntity<ErrorEnvelope> malformed() {
        return invalid("A valid JSON request and endpoint ID are required");
    }

    private static ResponseEntity<ErrorEnvelope> invalid(String message) {
        return ResponseEntity.badRequest().body(ErrorEnvelope.of("INVALID_WEBHOOK_ENDPOINT", message));
    }

    private static String validUrl(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String trimmed = value.trim();
        try {
            URI uri = URI.create(trimmed);
            if (("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))
                    && uri.getHost() != null && !uri.getHost().isBlank()) {
                return trimmed;
            }
        } catch (IllegalArgumentException ignored) {
            // Keep malformed input and any supplied secret out of error responses.
        }
        return null;
    }
}
