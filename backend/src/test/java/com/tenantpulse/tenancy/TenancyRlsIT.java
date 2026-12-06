package com.tenantpulse.tenancy;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.tenantpulse.support.PostgresTestcontainer;
import java.sql.Connection;
import java.sql.DriverManager;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@SpringBootTest
@ActiveProfiles("integration")
@Testcontainers
class TenancyRlsIT {

    static final UUID TENANT_A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    static final UUID TENANT_B = UUID.fromString("22222222-2222-2222-2222-222222222222");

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
    private JdbcClient jdbcClient;

    @Autowired
    private TenantTx tenantTx;

    @BeforeEach
    void seed() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("gate1-seed.sql"));
        }
    }

    @Test
    void runtimePoolUsesNonSuperuserRole() {
        String currentUser = jdbcClient.sql("SELECT current_user").query(String.class).single();

        assertEquals("tenantpulse_app", currentUser);
    }

    @Test
    void tenantAContextReturnsOnlyTenantARowsOnUnfilteredSelect() {
        List<UUID> tenants = tenantTx.inTenantTx(TENANT_A,
                jdbc -> jdbc.sql("SELECT * FROM tenants").query((rs, rowNum) -> rs.getObject("id", UUID.class)).list());
        List<UUID> users = tenantTx.inTenantTx(TENANT_A,
                jdbc -> jdbc.sql("SELECT * FROM users").query((rs, rowNum) -> rs.getObject("tenant_id", UUID.class)).list());
        List<UUID> keys = tenantTx.inTenantTx(TENANT_A,
                jdbc -> jdbc.sql("SELECT * FROM api_keys").query((rs, rowNum) -> rs.getObject("tenant_id", UUID.class)).list());

        assertTrue(tenants.contains(TENANT_A));
        assertFalse(tenants.contains(TENANT_B));
        assertTrue(users.contains(TENANT_A));
        assertFalse(users.contains(TENANT_B));
        assertTrue(keys.contains(TENANT_A));
        assertFalse(keys.contains(TENANT_B));
    }

    @Test
    void unsetTenantContextFailsClosed() {
        assertEquals(0, jdbcClient.sql("SELECT * FROM tenants").query((rs, rowNum) -> rs.getObject("id", UUID.class)).list().size());
        assertEquals(0, jdbcClient.sql("SELECT * FROM users").query((rs, rowNum) -> rs.getObject("tenant_id", UUID.class)).list().size());
        assertEquals(0, jdbcClient.sql("SELECT * FROM api_keys").query((rs, rowNum) -> rs.getObject("tenant_id", UUID.class)).list().size());
    }

    @Test
    void allV1TablesHaveRowLevelSecurityEnabledAndForced() {
        List<Map<String, Object>> policies = jdbcClient
                .sql("SELECT relname AS table_name, relrowsecurity AS rls, relforcerowsecurity AS force_rls "
                        + "FROM pg_class WHERE relname IN ('tenants', 'users', 'api_keys') "
                        + "AND relnamespace = 'public'::regnamespace")
                .query((rs, rowNum) -> Map.<String, Object>of(
                        "table_name", rs.getString("table_name"),
                        "rls", rs.getBoolean("rls"),
                        "force_rls", rs.getBoolean("force_rls")))
                .list();

        assertEquals(3, policies.size());
        for (Map<String, Object> policy : policies) {
            assertTrue((Boolean) policy.get("rls"), policy.get("table_name") + " missing ENABLE ROW LEVEL SECURITY");
            assertTrue((Boolean) policy.get("force_rls"), policy.get("table_name") + " missing FORCE ROW LEVEL SECURITY");
        }
    }
}
