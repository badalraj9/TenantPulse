package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.tenancy.TenantTx;
import com.tenantpulse.web.GlobalExceptionHandler;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class DlqControllerUnitTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final UUID TENANT = UUID.randomUUID();
    private static final UUID ID = UUID.randomUUID();
    private static final UUID OUTBOX = UUID.randomUUID();
    private static final UUID ENDPOINT = UUID.randomUUID();
    private static final String ROOT = "/admin/webhooks/dlq";
    private static final DlqRepository.Entry ENTRY = new DlqRepository.Entry(ID, OUTBOX, ENDPOINT,
            JSON.createObjectNode().put("original", true), 503, "down", "HTTP 503", "PENDING", Instant.EPOCH);
    private final DlqRepository repository = mock(DlqRepository.class);
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        TenantContext.set(TENANT);
        mvc = MockMvcBuilders.standaloneSetup(new DlqController(new RbacGuard(), repository))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
    }

    @AfterEach
    void clearTenant() {
        TenantContext.clear();
    }

    @Test
    void allThreeRolesCanInspectListAndDetail() throws Exception {
        when(repository.list(TENANT)).thenReturn(List.of(ENTRY));
        when(repository.find(TENANT, ID)).thenReturn(ENTRY);
        for (Role role : Role.values()) {
            mvc.perform(as(get(ROOT), role)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.entries[0].id").value(ID.toString()));
            mvc.perform(as(get(ROOT + "/" + ID), role)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.lastHttpStatus").value(503))
                    .andExpect(jsonPath("$.payloadJson.original").value(true));
        }
        verify(repository, times(3)).list(TENANT);
        verify(repository, times(3)).find(TENANT, ID);
    }

    @Test
    void ownerAndAdminCanEditUsingSnakeOrCamelPayloadNames() throws Exception {
        when(repository.edit(TENANT, ID, "{\"edited\":true}")).thenReturn(ENTRY);
        for (Role role : List.of(Role.OWNER, Role.ADMIN)) {
            for (String field : List.of("payload_json", "payloadJson")) {
                mvc.perform(as(put(ROOT + "/" + ID), role).contentType(MediaType.APPLICATION_JSON)
                                .content("{\"" + field + "\":{\"edited\":true}}"))
                        .andExpect(status().isOk());
            }
        }
        verify(repository, times(4)).edit(TENANT, ID, "{\"edited\":true}");
    }

    @Test
    void ownerAndAdminCanRequestReplayAndReceiveNewOutboxId() throws Exception {
        UUID fresh = UUID.randomUUID();
        DlqRepository.Replay replay = new DlqRepository.Replay(fresh, "PENDING");
        when(repository.replay(TENANT, ID)).thenReturn(replay);
        for (Role role : List.of(Role.OWNER, Role.ADMIN)) {
            mvc.perform(as(post(ROOT + "/" + ID + "/replay"), role)).andExpect(status().isCreated())
                    .andExpect(jsonPath("$.outboxEventId").value(fresh.toString()))
                    .andExpect(jsonPath("$.status").value("PENDING"));
        }
        verify(repository, times(2)).replay(TENANT, ID);
    }

    @Test
    void viewerCannotEditOrReplay() throws Exception {
        mvc.perform(as(put(ROOT + "/" + ID), Role.VIEWER).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"payload_json\":{\"edited\":true}}"))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.error.code").value("FORBIDDEN"));
        mvc.perform(as(post(ROOT + "/" + ID + "/replay"), Role.VIEWER)).andExpect(status().isForbidden());
        verifyNoInteractions(repository);
    }

    @Test
    void missingPayloadAndMalformedJsonReturnBadRequestWithoutMutation() throws Exception {
        for (String body : List.of("", "{}", "{\"payload_json\":}", "not-json", "{\"payload_json\":{broken}}")) {
            mvc.perform(as(put(ROOT + "/" + ID), Role.OWNER).contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.error.code").value("INVALID_WEBHOOK_DLQ"));
        }
        verifyNoInteractions(repository);
    }

    @Test
    void repositoryValidatesJsonBeforeOpeningATransaction() {
        TenantTx transactions = mock(TenantTx.class);
        DlqRepository actualRepository = new DlqRepository(transactions);
        for (String invalid : List.of("", "{broken}", "{} trailing", "{} {}")) {
            assertThrows(DlqRepository.InvalidPayloadException.class,
                    () -> actualRepository.edit(TENANT, ID, invalid));
        }
        verifyNoInteractions(transactions);
    }

    @Test
    void replayedRowsRejectBothEditAndReplayWithConflict() throws Exception {
        when(repository.edit(TENANT, ID, "{}")).thenThrow(new DlqRepository.ConflictException());
        when(repository.replay(TENANT, ID)).thenThrow(new DlqRepository.ConflictException());
        mvc.perform(as(put(ROOT + "/" + ID), Role.ADMIN).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"payload_json\":{}}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.error.code").value("WEBHOOK_DLQ_REPLAYED"));
        mvc.perform(as(post(ROOT + "/" + ID + "/replay"), Role.OWNER))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.error.request_id").exists());
    }

    @Test
    void missingIdsReturnNotFoundForReadEditAndReplay() throws Exception {
        when(repository.find(TENANT, ID)).thenThrow(new DlqRepository.NotFoundException());
        when(repository.edit(TENANT, ID, "{}")).thenThrow(new DlqRepository.NotFoundException());
        when(repository.replay(TENANT, ID)).thenThrow(new DlqRepository.NotFoundException());
        mvc.perform(as(get(ROOT + "/" + ID), Role.VIEWER)).andExpect(status().isNotFound());
        mvc.perform(as(put(ROOT + "/" + ID), Role.ADMIN).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"payloadJson\":{}}"))
                .andExpect(status().isNotFound());
        mvc.perform(as(post(ROOT + "/" + ID + "/replay"), Role.OWNER)).andExpect(status().isNotFound());
    }

    @Test
    void malformedIdAndRepositoryValidationHaveSafeErrorEnvelopes() throws Exception {
        mvc.perform(as(get(ROOT + "/not-a-uuid"), Role.VIEWER)).andExpect(status().isBadRequest());
        when(repository.edit(TENANT, ID, "{}")).thenThrow(new DlqRepository.InvalidPayloadException());
        String body = mvc.perform(as(put(ROOT + "/" + ID), Role.ADMIN).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"payload_json\":{}}"))
                .andExpect(status().isBadRequest()).andReturn().getResponse().getContentAsString();
        assertFalse(body.contains("InvalidPayloadException"));
    }

    private static MockHttpServletRequestBuilder as(MockHttpServletRequestBuilder request, Role role) {
        return request.requestAttr(RbacGuard.ROLE_ATTRIBUTE, role);
    }
}
