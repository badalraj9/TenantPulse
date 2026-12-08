package com.tenantpulse.webhook;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.tenantpulse.webhook.OutboxRepository.Endpoint;
import com.tenantpulse.webhook.OutboxRepository.Event;
import com.tenantpulse.webhook.OutboxRepository.Failure;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import java.util.function.LongUnaryOperator;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatchers;

class WebhookDispatcherUnitTest {

    private static final UUID TENANT = UUID.randomUUID();
    private static final Clock CLOCK = Clock.fixed(Instant.ofEpochSecond(123), ZoneOffset.UTC);
    private final OutboxRepository repository = mock(OutboxRepository.class);
    private final HttpClient client = mock(HttpClient.class);
    private final SecretCipher cipher = new SecretCipher(SecretCipherUnitTest.KEY);
    private final HmacSigner signer = new HmacSigner();

    @Test
    void disabledPollingStillAllowsADeterministicManualPass() {
        when(repository.pendingTenants()).thenReturn(List.of());
        try (var dispatcher = dispatcher(delay -> delay)) {
            dispatcher.run(null);
            verifyNoInteractions(repository);
            assertEquals(0, dispatcher.dispatchOnce());
            verify(repository).pendingTenants();
        }
    }

    @Test
    void successfulRequestUsesTheExactSignedUtf8BodyAndHeaders() throws Exception {
        Event event = event(0);
        configure(event, List.of(endpoint()));
        when(repository.delivered(event, true)).thenReturn(true);
        HttpResponse<String> res = response(204, "");
        when(client.send(any(HttpRequest.class), ArgumentMatchers.<HttpResponse.BodyHandler<String>>any()))
                .thenReturn(res);
        try (var dispatcher = dispatcher(delay -> delay)) {
            assertEquals(1, dispatcher.dispatchOnce());
        }

        ArgumentCaptor<HttpRequest> request = ArgumentCaptor.forClass(HttpRequest.class);
        verify(client).send(request.capture(), ArgumentMatchers.<HttpResponse.BodyHandler<String>>any());
        assertEquals(event.rawBody(), requestBody(request.getValue()));
        assertEquals(signer.sign("secret", 123L, event.rawBody()),
                request.getValue().headers().firstValue("X-TenantPulse-Signature").orElseThrow());
        assertEquals(event.id().toString(),
                request.getValue().headers().firstValue("X-TenantPulse-Event-Id").orElseThrow());
        assertEquals(Duration.ofSeconds(10), request.getValue().timeout().orElseThrow());
        assertEquals("POST", request.getValue().method());
        verify(repository, never()).failed(any(), any(), anyLong());
    }

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void nonSuccessSchedulesRetryWithBoundedFailureDetails() throws Exception {
        Event event = event(0);
        Endpoint endpoint = endpoint();
        configure(event, List.of(endpoint));
        when(repository.failed(eq(event), any(), eq(10_000L))).thenReturn(true);
        HttpResponse<String> res = response(503, "x".repeat(2048));
        when(client.send(any(HttpRequest.class), ArgumentMatchers.<HttpResponse.BodyHandler<String>>any()))
                .thenReturn(res);
        try (var dispatcher = dispatcher(delay -> delay)) {
            assertEquals(1, dispatcher.dispatchOnce());
        }

        ArgumentCaptor<List<Failure>> failures = ArgumentCaptor.forClass((Class) List.class);
        verify(repository).failed(eq(event), failures.capture(), eq(10_000L));
        assertEquals(endpoint.id(), failures.getValue().getFirst().endpointId());
        assertEquals(503, failures.getValue().getFirst().httpStatus());
        assertEquals(1024, failures.getValue().getFirst().responseSnippet().length());
        assertEquals("HTTP 503", failures.getValue().getFirst().error());
        verify(repository, never()).delivered(any(), anyBoolean());
    }

    @Test
    void ioErrorsAndTimeoutsAreFailuresWithoutLeakingExceptionText() throws Exception {
        Event event = event(1);
        Endpoint endpoint = endpoint();
        configure(event, List.of(endpoint));
        when(repository.failed(eq(event), any(), eq(30_000L))).thenReturn(true);
        when(client.send(any(HttpRequest.class), ArgumentMatchers.<HttpResponse.BodyHandler<String>>any()))
                .thenThrow(new IOException("secret-material"), new HttpTimeoutException("secret-material"));
        try (var dispatcher = dispatcher(delay -> delay)) {
            assertEquals(1, dispatcher.dispatchOnce());
            assertEquals(1, dispatcher.dispatchOnce());
        }
        verify(repository).failed(eq(event), eq(List.of(new Failure(
                endpoint.id(), null, null, "IOException"))), eq(30_000L));
        verify(repository).failed(eq(event), eq(List.of(new Failure(
                endpoint.id(), null, null, "HttpTimeoutException"))), eq(30_000L));
    }

    @Test
    void fifthFailedAttemptDoesNotScheduleASixthDelivery() throws Exception {
        Event event = event(4);
        configure(event, List.of(endpoint()));
        when(repository.failed(eq(event), any(), eq(0L))).thenReturn(true);
        HttpResponse<String> res = response(500, "failed");
        when(client.send(any(HttpRequest.class), ArgumentMatchers.<HttpResponse.BodyHandler<String>>any()))
                .thenReturn(res);
        try (var dispatcher = dispatcher(delay -> delay)) {
            assertEquals(1, dispatcher.dispatchOnce());
            assertThrows(IllegalArgumentException.class, () -> dispatcher.retryDelayMillis(5));
        }
        verify(repository).failed(eq(event), any(), eq(0L));
    }

    @Test
    void noActiveEndpointsMarksDeliveredWithoutAnHttpAttempt() {
        Event event = event(0);
        configure(event, List.of());
        when(repository.delivered(event, false)).thenReturn(true);
        try (var dispatcher = dispatcher(delay -> delay)) {
            assertEquals(1, dispatcher.dispatchOnce());
        }
        verify(repository).delivered(event, false);
        // close() calls shutdownNow(), but no HTTP send is permitted.
        try {
            verify(client, never()).send(any(HttpRequest.class), ArgumentMatchers.<HttpResponse.BodyHandler<String>>any());
        } catch (IOException | InterruptedException exception) {
            throw new AssertionError(exception);
        }
    }

    @Test
    void endpointsRunConcurrentlyOnVirtualThreadsAndPartialFailureRetriesTheEvent() throws Exception {
        Event event = event(0);
        Endpoint first = endpoint();
        Endpoint second = endpoint();
        configure(event, List.of(first, second));
        CountDownLatch started = new CountDownLatch(2);
        when(repository.failed(eq(event), any(), eq(10_000L))).thenReturn(true);
        when(client.send(any(HttpRequest.class), ArgumentMatchers.<HttpResponse.BodyHandler<String>>any()))
                .thenAnswer(invocation -> {
                    assertTrue(Thread.currentThread().isVirtual());
                    started.countDown();
                    assertTrue(started.await(5, TimeUnit.SECONDS), "endpoint deliveries must overlap");
                    HttpRequest request = invocation.getArgument(0);
                    return response(request.uri().equals(java.net.URI.create(first.url())) ? 200 : 502, "body");
                });
        try (var dispatcher = dispatcher(delay -> delay)) {
            assertEquals(1, dispatcher.dispatchOnce());
        }
        verify(repository).failed(eq(event), eq(List.of(new Failure(second.id(), 502, "body", "HTTP 502"))), eq(10_000L));
        verify(repository, never()).delivered(any(), anyBoolean());
    }

    @Test
    void defaultBackoffScaleAndJitterBoundsAreEnforced() {
        try (var lower = dispatcher(delay -> Long.MIN_VALUE);
             var upper = dispatcher(delay -> Long.MAX_VALUE)) {
            long[] nominal = {10_000, 30_000, 120_000, 600_000};
            for (int attempt = 1; attempt <= 4; attempt++) {
                assertEquals(nominal[attempt - 1] * 4 / 5, lower.retryDelayMillis(attempt));
                assertEquals(nominal[attempt - 1] * 6 / 5, upper.retryDelayMillis(attempt));
            }
        }
    }

    @Test
    void closeDrainsInFlightDeliveryAndPreventsNewClaims() throws Exception {
        Event event = event(0);
        configure(event, List.of(endpoint()));
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        when(repository.delivered(event, true)).thenReturn(true);
        when(client.send(any(HttpRequest.class), ArgumentMatchers.<HttpResponse.BodyHandler<String>>any()))
                .thenAnswer(invocation -> {
                    started.countDown();
                    assertTrue(release.await(5, TimeUnit.SECONDS));
                    return response(200, "ok");
                });
        var dispatcher = dispatcher(delay -> delay);
        try (var callers = Executors.newVirtualThreadPerTaskExecutor()) {
            var pass = callers.submit(dispatcher::dispatchOnce);
            assertTrue(started.await(5, TimeUnit.SECONDS));
            var closing = callers.submit(dispatcher::close);
            assertFalse(pass.isDone());
            release.countDown();
            closing.get(5, TimeUnit.SECONDS);
            assertEquals(1, pass.get(5, TimeUnit.SECONDS));
            assertEquals(0, dispatcher.dispatchOnce());
            verify(repository).pendingTenants();
            verify(repository).delivered(event, true);
        } finally {
            release.countDown();
            dispatcher.close();
        }
    }

    @Test
    void dlqFieldsAreBoundedEvenForNonHttpErrors() {
        Failure failure = new Failure(UUID.randomUUID(), null, "x".repeat(2000), "y".repeat(900));
        assertEquals(1024, failure.responseSnippet().length());
        assertEquals(512, failure.error().length());
    }

    private WebhookDispatcher dispatcher(LongUnaryOperator jitter) {
        return new WebhookDispatcher(repository, cipher, signer, 2000, 10_000, false, client, CLOCK, jitter);
    }

    private void configure(Event event, List<Endpoint> endpoints) {
        when(repository.pendingTenants()).thenReturn(List.of(TENANT));
        when(repository.claim(TENANT)).thenReturn(List.of(event));
        when(repository.activeEndpoints(TENANT)).thenReturn(endpoints);
    }

    private static Event event(int failedAttempts) {
        return new Event(UUID.randomUUID(), TENANT, "invoice.generated", "{\"message\":\"\u20b9\"}",
                failedAttempts, Instant.now().plusSeconds(30));
    }

    private Endpoint endpoint() {
        UUID id = UUID.randomUUID();
        return new Endpoint(id, "https://receiver.test/" + id, cipher.encrypt("secret"));
    }

    @SuppressWarnings("unchecked")
    private static HttpResponse<String> response(int status, String body) {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(status);
        when(response.body()).thenReturn(body);
        return response;
    }

    private static String requestBody(HttpRequest request) throws Exception {
        CompletableFuture<String> result = new CompletableFuture<>();
        request.bodyPublisher().orElseThrow().subscribe(new Flow.Subscriber<>() {
            private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();

            @Override
            public void onSubscribe(Flow.Subscription subscription) {
                subscription.request(Long.MAX_VALUE);
            }

            @Override
            public void onNext(ByteBuffer item) {
                byte[] chunk = new byte[item.remaining()];
                item.get(chunk);
                bytes.writeBytes(chunk);
            }

            @Override
            public void onError(Throwable throwable) {
                result.completeExceptionally(throwable);
            }

            @Override
            public void onComplete() {
                result.complete(bytes.toString(StandardCharsets.UTF_8));
            }
        });
        return result.get(5, TimeUnit.SECONDS);
    }
}
