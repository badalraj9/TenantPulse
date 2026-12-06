package com.tenantpulse.tenancy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.web.ErrorEnvelope;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
public class JwtAuthFilter extends OncePerRequestFilter {

    private final JwtService jwtService;
    private final ObjectMapper mapper = new ObjectMapper();

    public JwtAuthFilter(JwtService jwtService) {
        this.jwtService = jwtService;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String uri = request.getRequestURI();
        return !uri.startsWith("/admin/") || uri.equals("/admin/auth/login");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String authorization = request.getHeader("Authorization");
        if (authorization == null || !authorization.startsWith("Bearer ")) {
            writeError(response, 401, "UNAUTHORIZED", "Missing bearer token");
            return;
        }
        try {
            JwtService.Claims claims = jwtService.verify(authorization.substring(7));
            TenantContext.set(claims.tenantId());
            request.setAttribute(RbacGuard.ROLE_ATTRIBUTE, claims.role());
            chain.doFilter(request, response);
        } catch (JwtService.InvalidTokenException exception) {
            writeError(response, 401, "UNAUTHORIZED", "Invalid bearer token");
        } finally {
            TenantContext.clear();
        }
    }

    private void writeError(HttpServletResponse response, int status, String code, String message)
            throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        mapper.writeValue(response.getOutputStream(), ErrorEnvelope.of(code, message));
    }
}
