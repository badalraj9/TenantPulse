package com.tenantpulse.ingestion;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.tenantpulse.ingestion.EventController.IngestResponse;
import com.tenantpulse.ingestion.EventController.UsageSummary;
import com.tenantpulse.ingestion.EventRepository.Event;
import com.tenantpulse.ingestion.EventRepository.UsageTotals;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.ErrorEnvelope;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;

@ExtendWith(MockitoExtension.class)
class EventControllerUnitTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID ID_1 = UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    private static final UUID ID_2 = UUID.fromString("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");

    private final ObjectMapper mapper = new ObjectMapper();

    @Mock
    private EventRepository repository;

    private EventController controller;

    @BeforeEach
    void setUp() {
        controller = new EventController(repository);
        TenantContext.set(TENANT);
    }

    @AfterEach
    void tearDown() {
        TenantContext.clear();
    }

    @Test
    void validBatchReturnsAcceptedAndDuplicateCounts() throws Exception {
        String json = """
                {"events":[
                  {"idempotency_key":"k1","metric_name":"api.calls","quantity":2,
                   "timestamp_utc":"2026-12-01T00:00:00Z"},
                  {"idempotency_key":"k2","metric_name":"api.calls","quantity":0,
                   "timestamp_utc":"2026-12-01T01:00:00Z","metadata":{"tier":"free"}},
                  {"idempotency_key":"k3","metric_name":"api.calls","quantity":5,
                   "timestamp_utc":"2026-12-01T02:00:00Z"}
                ]}
                """;
        when(repository.insert(eq(TENANT), anyList())).thenReturn(List.of(ID_1, ID_2));

        ResponseEntity<?> response = controller.ingest(mapper.readTree(json));

        assertEquals(200, response.getStatusCode().value());
        assertEquals(new IngestResponse(2, 1), response.getBody());

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<Event>> events = ArgumentCaptor.forClass(List.class);
        verify(repository).insert(eq(TENANT), events.capture());
        assertEquals(3, events.getValue().size());
        assertEquals("{}", events.getValue().get(0).metadata());
        assertEquals("{\"tier\":\"free\"}", events.getValue().get(1).metadata());
        assertEquals(2L, events.getValue().get(0).quantity());
        assertEquals(Timestamp.from(Instant.parse("2026-12-01T02:00:00Z")),
                events.getValue().get(2).occurredAt());
    }

    @Test
    void batchLargerThan500IsRejected() throws Exception {
        ArrayNode events = mapper.createArrayNode();
        for (int i = 0; i < 501; i++) {
            ObjectNode event = events.addObject();
            event.put("idempotency_key", "k" + i);
            event.put("metric_name", "api.calls");
            event.put("quantity", 1);
            event.put("timestamp_utc", "2026-12-01T00:00:00Z");
        }
        ObjectNode body = mapper.createObjectNode();
        body.set("events", events);

        ResponseEntity<?> response = controller.ingest(body);

        assertEquals(400, response.getStatusCode().value());
        assertEquals("INVALID_EVENTS", ((ErrorEnvelope) response.getBody()).error().code());
        verifyNoInteractions(repository);
    }

    @Test
    void blankKeyNegativeQuantityAndMissingTimestampAreRejected() throws Exception {
        for (String json : List.of(
                "{\"events\":[{\"idempotency_key\":\" \",\"metric_name\":\"api.calls\",\"quantity\":1,"
                        + "\"timestamp_utc\":\"2026-12-01T00:00:00Z\"}]}",
                "{\"events\":[{\"idempotency_key\":\"k\",\"metric_name\":\"api.calls\",\"quantity\":-1,"
                        + "\"timestamp_utc\":\"2026-12-01T00:00:00Z\"}]}",
                "{\"events\":[{\"idempotency_key\":\"k\",\"metric_name\":\"api.calls\",\"quantity\":1}]}",
                "{\"events\":[]}")) {
            ResponseEntity<?> response = controller.ingest(mapper.readTree(json));
            assertEquals(400, response.getStatusCode().value(), json);
            assertEquals("INVALID_EVENTS", ((ErrorEnvelope) response.getBody()).error().code());
        }
        verifyNoInteractions(repository);
    }

    @Test
    void summaryReturnsUtcPeriodAndClampsRemainingQuota() {
        YearMonth period = YearMonth.now(ZoneOffset.UTC);
        when(repository.totals(eq(TENANT), eq(period)))
                .thenReturn(new UsageTotals(100L, 250L));

        UsageSummary summary = controller.summary();

        assertEquals(period.toString(), summary.period());
        assertEquals(100L, summary.monthly_quota());
        assertEquals(250L, summary.usage_total());
        assertEquals(0L, summary.remaining_quota());
    }

    @Test
    void summaryKeepsPositiveRemainingQuota() {
        YearMonth period = YearMonth.now(ZoneOffset.UTC);
        when(repository.totals(eq(TENANT), eq(period)))
                .thenReturn(new UsageTotals(100L, 0L));

        assertEquals(100L, controller.summary().remaining_quota());
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void repositoryBuildsOneMultiRowInsertStatement() {
        TenantTx tenantTx = mock(TenantTx.class);
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<UUID> query = mock(JdbcClient.MappedQuerySpec.class);
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenAnswer(invocation -> {
            Function<JdbcClient, Object> work = invocation.getArgument(1);
            return work.apply(jdbc);
        });
        when(jdbc.sql(anyString())).thenReturn(statement);
        when(statement.params(any(Object[].class))).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.list()).thenReturn(List.of(ID_1, ID_2));

        List<Event> events = List.of(
                new Event("k1", "api.calls", 1L, Timestamp.from(Instant.parse("2026-12-01T00:00:00Z")), "{}"),
                new Event("k2", "api.calls", 2L, Timestamp.from(Instant.parse("2026-12-01T01:00:00Z")), "{}"));
        List<UUID> ids = new EventRepository(tenantTx).insert(TENANT, events);

        assertEquals(List.of(ID_1, ID_2), ids);
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(jdbc).sql(sql.capture());
        assertEquals(1, count(sql.getValue(), " VALUES "));
        assertEquals(2, count(sql.getValue(), "?::jsonb"));
        assertTrue(sql.getValue().contains(
                "ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id"));

        ArgumentCaptor<Object[]> params = ArgumentCaptor.forClass(Object[].class);
        verify(statement).params(params.capture());
        assertEquals(12, params.getValue().length);
        assertEquals(TENANT, params.getValue()[0]);
        assertEquals("k2", params.getValue()[7]);
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void repositoryTotalsQueryUsesCoalesceAndMonthBounds() {
        TenantTx tenantTx = mock(TenantTx.class);
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec<UsageTotals> query = mock(JdbcClient.MappedQuerySpec.class);
        when(tenantTx.inTenantTx(eq(TENANT), any())).thenAnswer(invocation -> {
            Function<JdbcClient, Object> work = invocation.getArgument(1);
            return work.apply(jdbc);
        });
        when(jdbc.sql(anyString())).thenReturn(statement);
        when(statement.param(any())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(query);
        when(query.single()).thenReturn(new UsageTotals(100L, 0L));

        UsageTotals totals = new EventRepository(tenantTx).totals(TENANT, YearMonth.of(2026, 12));

        assertNotNull(totals);
        assertEquals(0L, totals.usage_total());
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(jdbc).sql(sql.capture());
        assertTrue(sql.getValue().contains("COALESCE(SUM(d.total_quantity), 0)"));
        assertTrue(sql.getValue().contains("d.bucket_day >= ? AND d.bucket_day < ?"));

        ArgumentCaptor<Object> params = ArgumentCaptor.forClass(Object.class);
        verify(statement, org.mockito.Mockito.times(3)).param(params.capture());
        assertEquals(Timestamp.from(YearMonth.of(2026, 12).atDay(1)
                .atStartOfDay(ZoneOffset.UTC).toInstant()), params.getAllValues().get(0));
        assertEquals(TENANT, params.getAllValues().get(2));
    }

    private static int count(String value, String needle) {
        int count = 0;
        int index = value.indexOf(needle);
        while (index >= 0) {
            count++;
            index = value.indexOf(needle, index + needle.length());
        }
        return count;
    }
}
