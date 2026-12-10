package com.tenantpulse.admin;

import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.hasItems;
import static org.hamcrest.Matchers.not;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.tenantpulse.support.PostgresTestcontainer;
import com.tenantpulse.tenancy.JwtService;
import com.tenantpulse.tenancy.RbacGuard.Role;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("integration")
@Testcontainers
class WorkspaceSettingsIT {

    private static final UUID TENANT_A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID MEMBER_A = UUID.fromString("a3333333-3333-3333-3333-333333333333");
    private static final UUID MEMBER_B = UUID.fromString("b1111111-1111-1111-1111-111111111111");

    @Container
    static final PostgreSQLContainer<?> POSTGRES = PostgresTestcontainer.create();

    static {
        POSTGRES.start();
    }

    @DynamicPropertySource
    static void configure(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", () -> PostgresTestcontainer.RUNTIME_USER);
        registry.add("spring.datasource.password", () -> PostgresTestcontainer.RUNTIME_PASSWORD);
        registry.add("spring.flyway.url", POSTGRES::getJdbcUrl);
        registry.add("spring.flyway.user", POSTGRES::getUsername);
        registry.add("spring.flyway.password", POSTGRES::getPassword);
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @BeforeEach
    void seed() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("gate1-seed.sql"));
            try (Statement statement = connection.createStatement()) {
                statement.executeUpdate(
                        "UPDATE users SET role = 'VIEWER' WHERE id = 'a3333333-3333-3333-3333-333333333333'");
            }
        }
    }

    private String bearer(Role role) {
        return "Bearer " + jwtService.issue(TENANT_A, "operator@a.test", role);
    }

    @Test
    void workspaceIsTenantScopedAndReadableByAllRoles() throws Exception {
        for (Role role : Role.values()) {
            mockMvc.perform(get("/admin/settings/workspace")
                            .header("Authorization", bearer(role)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.tenant_id").value(TENANT_A.toString()))
                    .andExpect(jsonPath("$.name").value("Tenant A"))
                    .andExpect(jsonPath("$.currency_code").value("USD"))
                    .andExpect(jsonPath("$.plan_type").value("STANDARD"));
        }
    }

    @Test
    void membersAreTenantIsolatedAndReadableByAllRoles() throws Exception {
        for (Role role : Role.values()) {
            mockMvc.perform(get("/admin/settings/members")
                            .header("Authorization", bearer(role)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.length()").value(3))
                    .andExpect(jsonPath("$[*].email",
                            hasItems("owner@a.test", "admin@a.test", "viewer@a.test")))
                    .andExpect(jsonPath("$[*].email", not(hasItem("user@b.test"))));
        }
    }

    @Test
    void adminAndViewerCannotChangeRole() throws Exception {
        for (Role role : List.of(Role.ADMIN, Role.VIEWER)) {
            mockMvc.perform(put("/admin/settings/members/{id}/role", MEMBER_A)
                            .header("Authorization", bearer(role))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"role\":\"ADMIN\"}"))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.error.code").value("FORBIDDEN"));
        }
    }

    @Test
    void invalidRoleReturns400() throws Exception {
        mockMvc.perform(put("/admin/settings/members/{id}/role", MEMBER_A)
                        .header("Authorization", bearer(Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"role\":\"SUPERUSER\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ROLE"));
    }

    @Test
    void unknownAndCrossTenantMembersReturn404() throws Exception {
        for (UUID id : List.of(UUID.randomUUID(), MEMBER_B)) {
            mockMvc.perform(put("/admin/settings/members/{id}/role", id)
                            .header("Authorization", bearer(Role.OWNER))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"role\":\"ADMIN\"}"))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.error.code").value("MEMBER_NOT_FOUND"));
        }
    }

    @Test
    void ownerChangesRoleReturns200AndPersists() throws Exception {
        mockMvc.perform(put("/admin/settings/members/{id}/role", MEMBER_A)
                        .header("Authorization", bearer(Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"role\":\"ADMIN\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(MEMBER_A.toString()))
                .andExpect(jsonPath("$.email").value("viewer@a.test"))
                .andExpect(jsonPath("$.role").value("ADMIN"));

        try (Connection connection = DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
             PreparedStatement statement =
                     connection.prepareStatement("SELECT role FROM users WHERE id = ?")) {
            statement.setObject(1, MEMBER_A);
            try (ResultSet result = statement.executeQuery()) {
                assertTrue(result.next());
                assertEquals("ADMIN", result.getString(1));
            }
        }
    }
}
