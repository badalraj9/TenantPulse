package com.tenantpulse.billing;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.billing.LedgerService.Line;
import com.tenantpulse.support.PostgresTestcontainer;
import com.tenantpulse.tenancy.JwtService;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantTx;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("billing-integration")
@Testcontainers
class BillingIT {

    private static final UUID TENANT_A = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID TENANT_B = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final String GRADUATED_CONFIG =
            "{\"tiers\":[{\"up_to_qty\":100,\"unit_minor\":10},{\"up_to_qty\":null,\"unit_minor\":5}]}";
    private static final ObjectMapper MAPPER = new ObjectMapper();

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
    private JdbcClient jdbcClient;

    @Autowired
    private TenantTx tenantTx;

    @Autowired
    private JwtService jwtService;

    @Autowired
    private LedgerService ledgerService;

    @BeforeEach
    void seed() throws Exception {
        try (Connection connection = superuser()) {
            ScriptUtils.executeSqlScript(connection, new ClassPathResource("gate1-seed.sql"));
            try (Statement statement = connection.createStatement()) {
                statement.executeUpdate("TRUNCATE ledger_lines, journal_entries, invoices, "
                        + "pricing_plans, usage_rollups_daily");
                statement.executeUpdate("DELETE FROM accounts "
                        + "WHERE code NOT IN ('ACCOUNTS_RECEIVABLE', 'USAGE_REVENUE', 'CREDITS_LIABILITY')");
            }
            for (UUID tenantId : List.of(TENANT_A, TENANT_B)) {
                try (PreparedStatement statement = connection.prepareStatement(
                        "INSERT INTO accounts (tenant_id, code, name, account_type) "
                                + "VALUES (?, ?, ?, ?) ON CONFLICT (tenant_id, code) DO NOTHING")) {
                    statement.setObject(1, tenantId);
                    statement.setString(2, "ACCOUNTS_RECEIVABLE");
                    statement.setString(3, "Accounts Receivable");
                    statement.setString(4, "ASSET");
                    statement.executeUpdate();
                    statement.setString(2, "USAGE_REVENUE");
                    statement.setString(3, "Usage Revenue");
                    statement.setString(4, "REVENUE");
                    statement.executeUpdate();
                    statement.setString(2, "CREDITS_LIABILITY");
                    statement.setString(3, "Credits Liability");
                    statement.setString(4, "LIABILITY");
                    statement.executeUpdate();
                }
                try (PreparedStatement statement = connection.prepareStatement(
                        "INSERT INTO pricing_plans (tenant_id, name, model, config_json) "
                                + "VALUES (?, 'standard', 'GRADUATED', ?::jsonb)")) {
                    statement.setObject(1, tenantId);
                    statement.setString(2, GRADUATED_CONFIG);
                    statement.executeUpdate();
                }
                long usage = TENANT_A.equals(tenantId) ? 150L : 20L;
                try (PreparedStatement statement = connection.prepareStatement(
                        "INSERT INTO usage_rollups_daily (tenant_id, metric_name, bucket_day, total_quantity) "
                                + "VALUES (?, 'api.calls', ?, ?)")) {
                    statement.setObject(1, tenantId);
                    statement.setObject(2, monthStart());
                    statement.setLong(3, usage);
                    statement.executeUpdate();
                }
            }
        }
    }

    @Test
    void runtimePoolIsNonSuperuserAndV3TablesHaveRlsEnabledAndForced() {
        assertEquals("tenantpulse_app", jdbcClient.sql("SELECT current_user").query(String.class).single());

        List<Map<String, Object>> audit = jdbcClient
                .sql("SELECT relname AS table_name, relrowsecurity AS rls, "
                        + "relforcerowsecurity AS force_rls FROM pg_class "
                        + "WHERE relname IN ('accounts', 'journal_entries', 'ledger_lines', "
                        + "'pricing_plans', 'invoices') AND relnamespace = 'public'::regnamespace")
                .query((rs, rowNum) -> Map.<String, Object>of(
                        "table_name", rs.getString("table_name"),
                        "rls", rs.getBoolean("rls"),
                        "force_rls", rs.getBoolean("force_rls")))
                .list();

        assertEquals(5, audit.size());
        for (Map<String, Object> table : audit) {
            assertTrue((Boolean) table.get("rls"), table.get("table_name") + " missing ENABLE ROW LEVEL SECURITY");
            assertTrue((Boolean) table.get("force_rls"), table.get("table_name") + " missing FORCE ROW LEVEL SECURITY");
        }
    }

    @Test
    void systemAccountsAndCustomAccountContract() throws Exception {
        List<String> codes = tenantTx.inTenantTx(TENANT_A, jdbc -> jdbc.sql(
                        "SELECT code FROM accounts ORDER BY code")
                .query(String.class).list());
        assertTrue(codes.containsAll(List.of("ACCOUNTS_RECEIVABLE", "USAGE_REVENUE", "CREDITS_LIABILITY")));

        String body = "{\"code\":\"CUSTOM_A\",\"name\":\"Custom\",\"account_type\":\"LIABILITY\"}";
        MvcResult created = mockMvc.perform(post("/admin/billing/accounts")
                        .header("Authorization", bearer(TENANT_A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated())
                .andReturn();
        assertEquals("CUSTOM_A", json(created).get("code").asText());

        mockMvc.perform(post("/admin/billing/accounts")
                        .header("Authorization", bearer(TENANT_A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isConflict());
        mockMvc.perform(post("/admin/billing/accounts")
                        .header("Authorization", bearer(TENANT_A, Role.VIEWER))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"X\",\"name\":\"X\",\"account_type\":\"ASSET\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/admin/billing/accounts")
                        .header("Authorization", bearer(TENANT_A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"\",\"name\":\"X\",\"account_type\":\"ASSET\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void invoiceGenerationPostsBalancedLedgerAndRejectsDuplicatePeriod() throws Exception {
        MvcResult first = generate(TENANT_A, Role.OWNER);
        JsonNode invoice = json(first);
        long total = invoice.get("snapshot").get("total_minor").asLong();
        assertEquals(1_250L, total);
        assertEquals(150L, invoice.get("snapshot").get("usage_quantity").asLong());

        List<Map<String, Object>> lines = ledgerLines(TENANT_A);
        assertEquals(2, lines.size());
        assertEquals(total, lines.stream().mapToLong(row -> (Long) row.get("debit")).sum());
        assertEquals(total, lines.stream().mapToLong(row -> (Long) row.get("credit")).sum());
        assertTrue(lines.stream().anyMatch(row -> "ACCOUNTS_RECEIVABLE".equals(row.get("code"))));
        assertTrue(lines.stream().anyMatch(row -> "USAGE_REVENUE".equals(row.get("code"))));

        // A second run for the same period must conflict on UNIQUE (tenant_id, period_start, period_end).
        mockMvc.perform(post("/admin/billing/invoices/generate")
                        .header("Authorization", bearer(TENANT_A, Role.ADMIN))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"period\":\"" + YearMonth.now(ZoneOffset.UTC) + "\"}"))
                .andExpect(status().isConflict());

        MvcResult ledger = mockMvc.perform(get("/admin/billing/ledger")
                        .header("Authorization", bearer(TENANT_A, Role.VIEWER)))
                .andExpect(status().isOk())
                .andReturn();
        assertTrue(json(ledger).get("entries").size() > 0);
    }

    @Test
    void zeroTotalInvoicePersistsWithoutJournalEntry() throws Exception {
        try (Connection connection = superuser(); Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM usage_rollups_daily WHERE tenant_id = '" + TENANT_A + "'");
        }

        JsonNode invoice = json(generate(TENANT_A, Role.OWNER));

        assertEquals(0L, invoice.get("snapshot").get("total_minor").asLong());
        assertEquals(1L, count(TENANT_A, "invoices"));
        assertEquals(0L, count(TENANT_A, "journal_entries"));
    }

    @Test
    void missingPlanReturnsNotFound() throws Exception {
        try (Connection connection = superuser(); Statement statement = connection.createStatement()) {
            statement.executeUpdate("DELETE FROM pricing_plans WHERE tenant_id = '" + TENANT_A + "'");
        }

        mockMvc.perform(post("/admin/billing/invoices/generate")
                        .header("Authorization", bearer(TENANT_A, Role.OWNER))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"period\":\"" + YearMonth.now(ZoneOffset.UTC) + "\"}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void ledgerRowsAreImmutableAndBalanceIsEnforcedAtCommit() throws Exception {
        generate(TENANT_A, Role.OWNER);

        try (Connection connection = superuser(); Statement statement = connection.createStatement()) {
            assertThrows(SQLException.class,
                    () -> statement.executeUpdate("UPDATE journal_entries SET entry_type = 'FORGED'"));
            assertThrows(SQLException.class,
                    () -> statement.executeUpdate("DELETE FROM journal_entries"));
            assertThrows(SQLException.class,
                    () -> statement.executeUpdate("UPDATE ledger_lines SET debit_minor = 1"));
        }

        UUID ar = accountId(TENANT_A, "ACCOUNTS_RECEIVABLE");
        UUID revenue = accountId(TENANT_A, "USAGE_REVENUE");
        assertCommitFails("INSERT INTO journal_entries (tenant_id, entry_type) VALUES ('" + TENANT_A + "', 'BAD')",
                ar, 100L, 0L, TENANT_A);
        assertCommitFails("INSERT INTO journal_entries (tenant_id, entry_type) VALUES ('" + TENANT_A + "', 'EMPTY')",
                null, 0L, 0L, TENANT_A);
        assertCommitFails("INSERT INTO journal_entries (tenant_id, entry_type) VALUES ('" + TENANT_A + "', 'CROSS')",
                revenue, 1L, 0L, TENANT_B);
    }

    @Test
    void pdfIsDeterministicAndCrossTenantAccessIsBlocked() throws Exception {
        String invoiceId = json(generate(TENANT_A, Role.OWNER)).get("id").asText();

        MvcResult first = pdf(TENANT_A, Role.VIEWER, invoiceId);
        MvcResult second = pdf(TENANT_A, Role.ADMIN, invoiceId);
        assertArrayEquals(first.getResponse().getContentAsByteArray(), second.getResponse().getContentAsByteArray());
        assertEquals("application/pdf", first.getResponse().getContentType());
        assertEquals("inline; filename=\"invoice-" + invoiceId + ".pdf\"",
                first.getResponse().getHeader("Content-Disposition"));

        mockMvc.perform(get("/admin/billing/invoices/" + invoiceId + "/pdf")
                        .header("Authorization", bearer(TENANT_B, Role.OWNER)))
                .andExpect(status().isNotFound());

        MvcResult invoicesB = mockMvc.perform(get("/admin/billing/invoices")
                        .header("Authorization", bearer(TENANT_B, Role.VIEWER)))
                .andExpect(status().isOk())
                .andReturn();
        assertEquals(0, json(invoicesB).get("invoices").size());

        MvcResult ledgerB = mockMvc.perform(get("/admin/billing/ledger")
                        .header("Authorization", bearer(TENANT_B, Role.VIEWER)))
                .andExpect(status().isOk())
                .andReturn();
        assertEquals(0, json(ledgerB).get("entries").size());

        generate(TENANT_B, Role.OWNER);
        String invoiceB = json(mockMvc.perform(get("/admin/billing/invoices")
                        .header("Authorization", bearer(TENANT_B, Role.VIEWER)))
                        .andReturn()).get("invoices").get(0).get("id").asText();
        assertFalse(java.util.Arrays.equals(first.getResponse().getContentAsByteArray(),
                pdf(TENANT_B, Role.VIEWER, invoiceB).getResponse().getContentAsByteArray()));
    }

    @Test
    void parallelPostingsProduceNoLedgerDrift() throws Exception {
        UUID ar = accountId(TENANT_A, "ACCOUNTS_RECEIVABLE");
        UUID revenue = accountId(TENANT_A, "USAGE_REVENUE");
        ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
        try {
            List<Future<?>> futures = new ArrayList<>();
            for (int thread = 0; thread < 8; thread++) {
                futures.add(executor.submit(() -> {
                    for (int i = 0; i < 10; i++) {
                        ledgerService.post(TENANT_A, "parallel.post", List.of(
                                new Line(ar, 1L, 0L), new Line(revenue, 0L, 1L)));
                    }
                    return null;
                }));
            }
            for (Future<?> future : futures) {
                future.get();
            }
        } finally {
            executor.shutdown();
        }

        assertEquals(80L, count(TENANT_A, "journal_entries"));
        assertEquals(160L, count(TENANT_A, "ledger_lines"));
        assertEquals(0L, tenantTx.<Long>inTenantTx(TENANT_A, jdbc -> jdbc.sql(
                        "SELECT count(*) FROM (SELECT entry_id FROM ledger_lines "
                                + "GROUP BY entry_id HAVING sum(debit_minor) <> sum(credit_minor)) unbalanced")
                .query(Long.class).single()));
        assertFalse(tenantTx.inTenantTx(TENANT_B,
                jdbc -> jdbc.sql("SELECT count(*) FROM journal_entries").query(Long.class).single()) > 0);
    }

    private void assertCommitFails(String entryInsert, UUID accountId, long debit,
                                   long credit, UUID lineTenant) throws Exception {
        try (Connection connection = superuser()) {
            connection.setAutoCommit(false);
            try (Statement statement = connection.createStatement()) {
                statement.executeUpdate(entryInsert);
                UUID entryId;
                try (var rs = statement.executeQuery(
                        "SELECT id FROM journal_entries ORDER BY created_at DESC, id DESC LIMIT 1")) {
                    rs.next();
                    entryId = UUID.fromString(rs.getString(1));
                }
                if (accountId != null) {
                    statement.executeUpdate("INSERT INTO ledger_lines "
                            + "(tenant_id, entry_id, account_id, debit_minor, credit_minor) VALUES ('"
                            + lineTenant + "', '" + entryId + "', '" + accountId + "', "
                            + debit + ", " + credit + ")");
                }
                assertThrows(SQLException.class, connection::commit);
            } finally {
                connection.rollback();
            }
        }
    }

    private static Connection superuser() throws Exception {
        return DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static Timestamp monthStart() {
        return Timestamp.from(YearMonth.now(ZoneOffset.UTC).atDay(1)
                .atStartOfDay(ZoneOffset.UTC).toInstant());
    }

    private String bearer(UUID tenantId, Role role) {
        return "Bearer " + jwtService.issue(tenantId, "user@test", role);
    }

    private MvcResult generate(UUID tenantId, Role role) throws Exception {
        return mockMvc.perform(post("/admin/billing/invoices/generate")
                        .header("Authorization", bearer(tenantId, role))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"period\":\"" + YearMonth.now(ZoneOffset.UTC) + "\"}"))
                .andExpect(status().isCreated())
                .andReturn();
    }

    private MvcResult pdf(UUID tenantId, Role role, String invoiceId) throws Exception {
        return mockMvc.perform(get("/admin/billing/invoices/" + invoiceId + "/pdf")
                        .header("Authorization", bearer(tenantId, role)))
                .andExpect(status().isOk())
                .andReturn();
    }

    private static JsonNode json(MvcResult result) throws Exception {
        return MAPPER.readTree(result.getResponse().getContentAsString());
    }

    private long count(UUID tenantId, String table) {
        return tenantTx.inTenantTx(tenantId,
                jdbc -> jdbc.sql("SELECT count(*) FROM " + table).query(Long.class).single());
    }

    private List<Map<String, Object>> ledgerLines(UUID tenantId) {
        return tenantTx.inTenantTx(tenantId, jdbc -> jdbc.sql(
                        "SELECT l.entry_id, a.code, l.debit_minor AS debit, l.credit_minor AS credit "
                                + "FROM ledger_lines l LEFT JOIN accounts a ON a.id = l.account_id")
                .query((rs, rowNum) -> Map.<String, Object>of(
                        "entry", rs.getObject("entry_id", UUID.class),
                        "code", rs.getString("code"),
                        "debit", rs.getLong("debit"),
                        "credit", rs.getLong("credit")))
                .list());
    }

    private UUID accountId(UUID tenantId, String code) {
        try (Connection connection = superuser();
             PreparedStatement statement = connection.prepareStatement(
                     "SELECT id FROM accounts WHERE tenant_id = ? AND code = ?")) {
            statement.setObject(1, tenantId);
            statement.setString(2, code);
            var rs = statement.executeQuery();
            rs.next();
            return UUID.fromString(rs.getString(1));
        } catch (Exception exception) {
            throw new IllegalStateException("Unable to resolve account " + code, exception);
        }
    }
}
