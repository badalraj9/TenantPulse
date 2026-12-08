package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tenantpulse.tenancy.RbacGuard;
import com.tenantpulse.tenancy.RbacGuard.Role;
import com.tenantpulse.tenancy.TenantContext;
import com.tenantpulse.web.GlobalExceptionHandler;
import com.tenantpulse.webhook.WebhookEndpointRepository.Endpoint;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class WebhookEndpointControllerUnitTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final UUID TENANT = UUID.randomUUID();
    private static final UUID ID = UUID.randomUUID();
    private static final String ROOT = "/admin/webhooks/endpoints";
    private static final String URL = "https://receiver.test/hook";
    private static final String SECRET = "super-secret-value";
    private static final Endpoint ENDPOINT = new Endpoint(ID, URL, true, Instant.EPOCH);
    private final WebhookEndpointRepository repository = mock(WebhookEndpointRepository.class);
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        TenantContext.set(TENANT);
        mvc = MockMvcBuilders.standaloneSetup(new WebhookEndpointController(new RbacGuard(), repository))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
    }

    @AfterEach
    void clearTenant() {
        TenantContext.clear();
    }

    @Test
    void allThreeRolesCanListAndReadWithoutSecrets() throws Exception {
        when(repository.list(TENANT)).thenReturn(List.of(ENDPOINT));
        when(repository.find(TENANT, ID)).thenReturn(ENDPOINT);
        for (Role role : Role.values()) {
            noSecrets(mvc.perform(as(get(ROOT), role)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.endpoints[0].id").value(ID.toString())).andReturn());
            noSecrets(mvc.perform(as(get(ROOT + "/" + ID), role)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.url").value(URL)).andReturn());
        }
        verify(repository, times(3)).list(TENANT);
        verify(repository, times(3)).find(TENANT, ID);
    }

    @Test
    void createAcceptsSnakeAndCamelSecretNamesAndDefaultsActiveToTrue() throws Exception {
        when(repository.create(TENANT, URL, SECRET, true)).thenReturn(ENDPOINT);
        for (String field : List.of("signing_secret", "signingSecret")) {
            String body = JSON.writeValueAsString(Map.of("url", URL, field, SECRET));
            noSecrets(mvc.perform(as(post(ROOT), Role.OWNER).contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isCreated()).andExpect(jsonPath("$.active").value(true)).andReturn());
        }
        verify(repository, times(2)).create(TENANT, URL, SECRET, true);
    }

    @Test
    void adminCanCreateAnInactiveEndpoint() throws Exception {
        Endpoint inactive = new Endpoint(ID, URL, false, Instant.EPOCH);
        when(repository.create(TENANT, URL, SECRET, false)).thenReturn(inactive);
        String body = JSON.writeValueAsString(Map.of("url", URL, "signing_secret", SECRET, "active", false));
        noSecrets(mvc.perform(as(post(ROOT), Role.ADMIN).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.active").value(false)).andReturn());
    }

    @Test
    void omittedAndNullUpdateSecretArePassedAsPreserveExisting() throws Exception {
        when(repository.update(TENANT, ID, URL, null, null)).thenReturn(ENDPOINT);
        for (String body : List.of("{\"url\":\"" + URL + "\"}",
                "{\"url\":\"" + URL + "\",\"signing_secret\":null}")) {
            noSecrets(mvc.perform(as(put(ROOT + "/" + ID), Role.ADMIN)
                            .contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isOk()).andReturn());
        }
        verify(repository, times(2)).update(TENANT, ID, URL, null, null);
    }

    @Test
    void updateAcceptsRotationAliasesAndExplicitActiveFlag() throws Exception {
        Endpoint inactive = new Endpoint(ID, URL, false, Instant.EPOCH);
        when(repository.update(TENANT, ID, URL, SECRET, false)).thenReturn(inactive);
        for (String field : List.of("signing_secret", "signingSecret")) {
            String body = JSON.writeValueAsString(Map.of("url", URL, field, SECRET, "active", false));
            noSecrets(mvc.perform(as(put(ROOT + "/" + ID), Role.OWNER)
                            .contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.active").value(false)).andReturn());
        }
        verify(repository, times(2)).update(TENANT, ID, URL, SECRET, false);
    }

    @Test
    void invalidUrisAreRejectedBeforeRepositoryCalls() throws Exception {
        for (String url : List.of("", "   ", "ftp://receiver.test/hook", "/relative", "https://", "http://bad host/hook")) {
            String body = JSON.writeValueAsString(Map.of("url", url, "signing_secret", SECRET));
            mvc.perform(as(post(ROOT), Role.OWNER).contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.error.code").value("INVALID_WEBHOOK_ENDPOINT"));
            mvc.perform(as(put(ROOT + "/" + ID), Role.ADMIN).contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isBadRequest());
        }
        verifyNoInteractions(repository);
    }

    @Test
    void missingCreateSecretAndBlankProvidedSecretsAreRejected() throws Exception {
        for (String body : List.of("{}", "{\"url\":\"" + URL + "\"}",
                "{\"url\":\"" + URL + "\",\"signing_secret\":null}",
                "{\"url\":\"" + URL + "\",\"signing_secret\":\"  \"}")) {
            mvc.perform(as(post(ROOT), Role.OWNER).contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isBadRequest());
        }
        mvc.perform(as(put(ROOT + "/" + ID), Role.ADMIN).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"" + URL + "\",\"signing_secret\":\"\"}"))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(repository);
    }

    @Test
    void malformedJsonAndIdsReturnSafeBadRequestErrors() throws Exception {
        MvcResult malformed = mvc.perform(as(post(ROOT), Role.OWNER).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"signing_secret\":\"" + SECRET + "\","))
                .andExpect(status().isBadRequest()).andReturn();
        noSecrets(malformed);
        mvc.perform(as(get(ROOT + "/not-a-uuid"), Role.VIEWER)).andExpect(status().isBadRequest());
        verifyNoInteractions(repository);
    }

    @Test
    void duplicateCreateAndUpdateReturnConflictWithoutDatabaseDetails() throws Exception {
        when(repository.create(TENANT, URL, SECRET, true)).thenThrow(new DuplicateKeyException(SECRET));
        when(repository.update(TENANT, ID, URL, null, null)).thenThrow(new DuplicateKeyException(SECRET));
        String body = JSON.writeValueAsString(Map.of("url", URL, "signing_secret", SECRET));
        noSecrets(mvc.perform(as(post(ROOT), Role.ADMIN).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.error.code").value("WEBHOOK_ENDPOINT_EXISTS"))
                .andReturn());
        noSecrets(mvc.perform(as(put(ROOT + "/" + ID), Role.OWNER).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"" + URL + "\"}"))
                .andExpect(status().isConflict()).andReturn());
    }

    @Test
    void missingIdsReturnNotFoundForReadUpdateAndDelete() throws Exception {
        when(repository.find(TENANT, ID)).thenThrow(new WebhookEndpointRepository.NotFoundException());
        when(repository.update(TENANT, ID, URL, null, null)).thenThrow(new WebhookEndpointRepository.NotFoundException());
        doThrow(new WebhookEndpointRepository.NotFoundException()).when(repository).delete(TENANT, ID);
        mvc.perform(as(get(ROOT + "/" + ID), Role.VIEWER)).andExpect(status().isNotFound());
        mvc.perform(as(put(ROOT + "/" + ID), Role.ADMIN).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"url\":\"" + URL + "\"}"))
                .andExpect(status().isNotFound());
        mvc.perform(as(delete(ROOT + "/" + ID), Role.OWNER)).andExpect(status().isNotFound());
    }

    @Test
    void deleteReturnsNoContentAndReferencedEndpointReturnsConflict() throws Exception {
        mvc.perform(as(delete(ROOT + "/" + ID), Role.ADMIN)).andExpect(status().isNoContent());
        verify(repository).delete(TENANT, ID);
        doThrow(new DataIntegrityViolationException(SECRET)).when(repository).delete(TENANT, ID);
        noSecrets(mvc.perform(as(delete(ROOT + "/" + ID), Role.OWNER)).andExpect(status().isConflict())
                .andExpect(jsonPath("$.error.code").value("WEBHOOK_ENDPOINT_IN_USE")).andReturn());
    }

    @Test
    void viewerCannotCreateUpdateOrDelete() throws Exception {
        String body = JSON.writeValueAsString(Map.of("url", URL, "signing_secret", SECRET));
        mvc.perform(as(post(ROOT), Role.VIEWER).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isForbidden());
        mvc.perform(as(put(ROOT + "/" + ID), Role.VIEWER).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isForbidden());
        mvc.perform(as(delete(ROOT + "/" + ID), Role.VIEWER)).andExpect(status().isForbidden());
        verifyNoInteractions(repository);
    }

    private static MockHttpServletRequestBuilder as(MockHttpServletRequestBuilder request, Role role) {
        return request.requestAttr(RbacGuard.ROLE_ATTRIBUTE, role);
    }

    private static void noSecrets(MvcResult result) throws Exception {
        String body = result.getResponse().getContentAsString();
        JsonNode json = JSON.readTree(body);
        for (String name : List.of("signing_secret", "signingSecret", "signing_secret_enc", "signingSecretEnc")) {
            assertNull(json.findValue(name));
        }
        assertFalse(body.contains(SECRET));
    }
}
