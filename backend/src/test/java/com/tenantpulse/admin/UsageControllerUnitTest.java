package com.tenantpulse.admin;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.tenantpulse.admin.UsageController.EventView;
import com.tenantpulse.admin.UsageController.EventsResponse;
import com.tenantpulse.admin.UsageController.RollupView;
import com.tenantpulse.admin.UsageController.RollupsResponse;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.ErrorEnvelope;
import java.sql.ResultSet;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.mock.web.MockHttpServletRequest;

@ExtendWith(MockitoExtension.class)
class UsageControllerUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final Instant FROM = Instant.parse("2026-12-01T00:00:00Z");
    private static final Instant TO = Instant.parse("2026-12-02T00:00:00Z");

    @Mock
    private TenantTx tenantTx;

    @Mock
    private RbacGuard rbacGuard;

    private UsageController controller;
    private MockHttpServletRequest request;

    @BeforeEach
    void setUp() {
        controller = new UsageController(tenantTx, rbacGuard);
        request = new MockHttpServletRequest();
        TenantContext.set(TENANT);
    }

    @AfterEach
    void tearDown() {
        TenantContext.clear();
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void eventsReturnsMappedRowsWithDefaultFilters() throws Exception {
        JdbcStub jdbc = new JdbcStub();
        inTenantTxUses(jdbc);
        ResultSet rs = eventResultSet();
        jdbc.singleMappedRow(rs);

        ResponseEntity<?> response = controller.events(request, null, null, null, 100);

        assertEquals(200, response.getStatusCode().value());
        EventsResponse body = (EventsResponse) response.getBody();
        assertEquals(1, body.events().size());
        EventView view = body.events().get(0);
        assertEquals("event-1", view.id());
        assertEquals("api.calls", view.metric_name());
        assertEquals(7L, view.quantity());
        assertEquals("2026-12-01T00:00:00Z", view.occurred_at());
        assertEquals("{}", view.metadata());
        assertEquals("2026-12-01T00:01:00Z", view.created_at());

        assertTrue(jdbc.sql.get().contains("FROM usage_events"));
        assertTrue(jdbc.sql.get().contains("ORDER BY occurred_at DESC, id DESC LIMIT ?"));
        assertTrue(!jdbc.sql.get().contains("metric_name = ?"));
        assertEquals(List.of(100), jdbc.params);
        verifyRolesAndTenantTx();
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void eventsAppliesMetricAndHalfOpenTimeRange() {
        JdbcStub jdbc = new JdbcStub();
        inTenantTxUses(jdbc);
        jdbc.emptyRows();

        ResponseEntity<?> response = controller.events(request, "api.calls",
                "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", 25);

        assertEquals(200, response.getStatusCode().value());
        assertEquals(List.of(), ((EventsResponse) response.getBody()).events());
        assertTrue(jdbc.sql.get().contains("AND metric_name = ?"));
        assertTrue(jdbc.sql.get().contains("AND occurred_at >= ?"));
        assertTrue(jdbc.sql.get().contains("AND occurred_at < ?"));
        assertEquals(List.of("api.calls", Timestamp.from(FROM), Timestamp.from(TO), 25), jdbc.params);
        verifyRolesAndTenantTx();
    }

    @Test
    void eventsRejectsInvalidFilters() {
        List<ResponseEntity<?>> responses = List.of(
                controller.events(request, null, null, null, 0),
                controller.events(request, null, null, null, 501),
                controller.events(request, null, "not-a-date", null, 100),
                controller.events(request, null, null, "not-a-date", 100),
                controller.events(request, null, "2026-12-02T00:00:00Z", "2026-12-01T00:00:00Z", 100));

        for (ResponseEntity<?> response : responses) {
            assertEquals(400, response.getStatusCode().value());
            assertEquals("INVALID_USAGE_FILTER", ((ErrorEnvelope) response.getBody()).error().code());
        }
        verifyNoInteractions(tenantTx);
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void rollupsUsesHourlyTableAndColumnForHourGranularity() {
        JdbcStub jdbc = new JdbcStub();
        inTenantTxUses(jdbc);
        jdbc.emptyRows();

        ResponseEntity<?> response = controller.rollups(request, "api.calls", null, null, "hour", 100);

        assertEquals(200, response.getStatusCode().value());
        assertEquals(List.of(), ((RollupsResponse) response.getBody()).rollups());
        assertTrue(jdbc.sql.get().contains("FROM usage_rollups_hourly"));
        assertTrue(jdbc.sql.get().contains("bucket_hour AS bucket"));
        assertTrue(jdbc.sql.get().contains("ORDER BY bucket_hour DESC LIMIT ?"));
        assertEquals(List.of("api.calls", 100), jdbc.params);
        verifyRolesAndTenantTx();
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void rollupsUsesDailyTableWithTimeFiltersAndCaseInsensitiveGranularity() {
        JdbcStub jdbc = new JdbcStub();
        inTenantTxUses(jdbc);
        jdbc.emptyRows();

        ResponseEntity<?> response = controller.rollups(request, null,
                "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", "DAY", 50);

        assertEquals(200, response.getStatusCode().value());
        assertTrue(jdbc.sql.get().contains("FROM usage_rollups_daily"));
        assertTrue(jdbc.sql.get().contains("bucket_day AS bucket"));
        assertTrue(jdbc.sql.get().contains("AND bucket_day >= ?"));
        assertTrue(jdbc.sql.get().contains("AND bucket_day < ?"));
        assertEquals(List.of(Timestamp.from(FROM), Timestamp.from(TO), 50), jdbc.params);
        verifyRolesAndTenantTx();
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void rollupsMapsBucketAndTotal() throws Exception {
        JdbcStub jdbc = new JdbcStub();
        inTenantTxUses(jdbc);
        ResultSet rs = mock(ResultSet.class);
        when(rs.getString("metric_name")).thenReturn("api.calls");
        when(rs.getTimestamp("bucket")).thenReturn(Timestamp.from(FROM));
        when(rs.getLong("total_quantity")).thenReturn(42L);
        jdbc.singleMappedRow(rs);

        ResponseEntity<?> response = controller.rollups(request, null, null, null, "day", 100);

        RollupView view = ((RollupsResponse) response.getBody()).rollups().get(0);
        assertEquals("api.calls", view.metric_name());
        assertEquals("2026-12-01T00:00:00Z", view.bucket());
        assertEquals(42L, view.total_quantity());
    }

    @Test
    void rollupsRejectsMissingOrUnknownGranularity() {
        ResponseEntity<?> missing = controller.rollups(request, null, null, null, null, 100);
        ResponseEntity<?> unknown = controller.rollups(request, null, null, null, "minute", 100);
        ResponseEntity<?> badLimit = controller.rollups(request, null, null, null, "hour", 501);

        for (ResponseEntity<?> response : List.of(missing, unknown, badLimit)) {
            assertEquals(400, response.getStatusCode().value());
            assertEquals("INVALID_USAGE_FILTER", ((ErrorEnvelope) response.getBody()).error().code());
        }
        verifyNoInteractions(tenantTx);
    }

    private void inTenantTxUses(JdbcStub jdbc) {
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenAnswer(invocation -> {
            Function<JdbcClient, Object> work = invocation.getArgument(1);
            return work.apply(jdbc.jdbc);
        });
    }

    private void verifyRolesAndTenantTx() {
        verify(rbacGuard, times(1)).requireRole(request, Role.OWNER, Role.ADMIN, Role.VIEWER);
        verify(tenantTx, times(1)).inTenantTx(eq(TENANT), any());
    }

    private static ResultSet eventResultSet() throws Exception {
        ResultSet rs = mock(ResultSet.class);
        when(rs.getString("id")).thenReturn("event-1");
        when(rs.getString("metric_name")).thenReturn("api.calls");
        when(rs.getLong("quantity")).thenReturn(7L);
        when(rs.getTimestamp("occurred_at")).thenReturn(Timestamp.from(FROM));
        when(rs.getString("metadata")).thenReturn("{}");
        when(rs.getTimestamp("created_at")).thenReturn(Timestamp.from(FROM.plusSeconds(60)));
        return rs;
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static final class JdbcStub {
        final JdbcClient jdbc = mock(JdbcClient.class);
        final JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        final JdbcClient.MappedQuerySpec<Object> query = mock(JdbcClient.MappedQuerySpec.class);
        final java.util.concurrent.atomic.AtomicReference<String> sql =
                new java.util.concurrent.atomic.AtomicReference<>();
        final List<Object> params = new ArrayList<>();
        final java.util.concurrent.atomic.AtomicReference<RowMapper<Object>> mapper =
                new java.util.concurrent.atomic.AtomicReference<>();

        JdbcStub() {
            when(jdbc.sql(anyString())).thenAnswer(invocation -> {
                sql.set(invocation.getArgument(0));
                return statement;
            });
            when(statement.params(any(List.class))).thenAnswer(invocation -> {
                params.addAll((List<Object>) invocation.getArgument(0));
                return statement;
            });
            when(statement.query(any(RowMapper.class))).thenAnswer(invocation -> {
                mapper.set(invocation.getArgument(0));
                return query;
            });
        }

        void emptyRows() {
            when(query.list()).thenReturn(List.of());
        }

        void singleMappedRow(ResultSet rs) throws Exception {
            when(query.list()).thenAnswer(invocation -> Arrays.asList(mapper.get().mapRow(rs, 0)));
        }
    }
}
