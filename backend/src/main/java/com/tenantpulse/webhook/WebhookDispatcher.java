package com.tenantpulse.webhook;

import com.tenantpulse.webhook.OutboxRepository.Endpoint;
import com.tenantpulse.webhook.OutboxRepository.Event;
import com.tenantpulse.webhook.OutboxRepository.Failure;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.LongUnaryOperator;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

@Component
public class WebhookDispatcher implements ApplicationRunner, DisposableBean, AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(WebhookDispatcher.class);
    // With five TOTAL attempts only the first four retry delays are used.
    private static final long[] BACKOFF_MULTIPLIERS = {1, 3, 12, 60};
    private final OutboxRepository repository;
    private final SecretCipher cipher;
    private final HmacSigner signer;
    private final HttpClient httpClient;
    private final Clock clock;
    private final long intervalMs;
    private final long baseBackoffMs;
    private final boolean enabled;
    private final LongUnaryOperator jitter;
    private final ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();
    private final CountDownLatch stopping = new CountDownLatch(1);
    private final AtomicBoolean closed = new AtomicBoolean();

    @Autowired
    public WebhookDispatcher(OutboxRepository repository, SecretCipher cipher, HmacSigner signer,
                             @Value("${webhook.dispatcher.poll-interval-ms:2000}") long intervalMs,
                             @Value("${webhook.dispatcher.base-backoff-ms:10000}") long baseBackoffMs,
                             @Value("${webhook.dispatcher.enabled:true}") boolean enabled) {
        this(repository, cipher, signer, intervalMs, baseBackoffMs, enabled,
                HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build(), Clock.systemUTC(),
                delay -> ThreadLocalRandom.current().nextLong(delay - delay / 5, delay + delay / 5 + 1));
    }

    WebhookDispatcher(OutboxRepository repository, SecretCipher cipher, HmacSigner signer,
                      long intervalMs, long baseBackoffMs, boolean enabled, HttpClient httpClient,
                      Clock clock, LongUnaryOperator jitter) {
        if (intervalMs <= 0 || baseBackoffMs <= 0 || baseBackoffMs > Long.MAX_VALUE / 120) {
            throw new IllegalArgumentException("Webhook poll interval and bounded base backoff must be positive");
        }
        this.repository = repository;
        this.cipher = cipher;
        this.signer = signer;
        this.intervalMs = intervalMs;
        this.baseBackoffMs = baseBackoffMs;
        this.enabled = enabled;
        this.httpClient = httpClient;
        this.clock = clock;
        this.jitter = jitter;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (!enabled) {
            log.info("event=webhook_dispatcher_disabled");
            return;
        }
        Thread.ofVirtual().name("tenantpulse-webhooks").start(() -> {
            try {
                while (!stopping.await(intervalMs, TimeUnit.MILLISECONDS)) {
                    try {
                        dispatchOnce();
                    } catch (Exception exception) {
                        log.error("event=webhook_poll_failed error_type={}", exception.getClass().getSimpleName());
                    }
                }
            } catch (InterruptedException exception) {
                Thread.currentThread().interrupt();
            }
        });
    }

    /** Single deterministic pass; the enabled flag controls automatic polling only. */
    public synchronized int dispatchOnce() {
        if (stopping.getCount() == 0) {
            return 0;
        }
        List<Future<Boolean>> deliveries = new ArrayList<>();
        for (var tenantId : repository.pendingTenants()) {
            if (stopping.getCount() == 0) {
                break;
            }
            List<Event> events = repository.claim(tenantId);
            List<Endpoint> endpoints = repository.activeEndpoints(tenantId);
            for (Event event : events) {
                if (stopping.getCount() == 0) {
                    break;
                }
                deliveries.add(workers.submit(() -> deliver(event, endpoints)));
            }
        }
        int completed = 0;
        for (Future<Boolean> delivery : deliveries) {
            try {
                if (delivery.get()) {
                    completed++;
                }
            } catch (InterruptedException exception) {
                Thread.currentThread().interrupt();
                break;
            } catch (ExecutionException exception) {
                // Persistence failure leaves the lease recoverable, with no partial DLQ transition.
                log.error("event=webhook_delivery_cycle_failed error_type={}",
                        exception.getCause().getClass().getSimpleName());
            }
        }
        return completed;
    }

    private boolean deliver(Event event, List<Endpoint> endpoints) throws Exception {
        if (endpoints.isEmpty()) {
            boolean saved = repository.delivered(event, false);
            if (saved) {
                log.info("event=webhook_no_active_endpoints tenant_id={} outbox_event_id={} status=DELIVERED",
                        event.tenantId(), event.id());
            }
            return saved;
        }
        List<Failure> failures = new ArrayList<>();
        // All endpoints run concurrently too: one slow receiver cannot extend a batch lease serially.
        try (ExecutorService endpointsPool = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<Failure>> results = new ArrayList<>();
            for (Endpoint endpoint : endpoints) {
                results.add(endpointsPool.submit(() -> send(event, endpoint)));
            }
            for (Future<Failure> result : results) {
                Failure failure = result.get();
                if (failure != null) {
                    failures.add(failure);
                }
            }
        }
        if (failures.isEmpty()) {
            return repository.delivered(event, true);
        }
        int failedAttempt = event.attemptCount() + 1;
        return repository.failed(event, failures, failedAttempt < 5 ? retryDelayMillis(failedAttempt) : 0L);
    }

    private Failure send(Event event, Endpoint endpoint) {
        try {
            String rawBody = event.rawBody();
            String signature = signer.sign(cipher.decrypt(endpoint.encryptedSecret()), clock.instant().getEpochSecond(), rawBody);
            HttpRequest request = HttpRequest.newBuilder(URI.create(endpoint.url()))
                    .timeout(Duration.ofSeconds(10))
                    .header("Content-Type", "application/json")
                    .header("X-TenantPulse-Signature", signature)
                    .header("X-TenantPulse-Event-Id", event.id().toString())
                    .POST(HttpRequest.BodyPublishers.ofString(rawBody, StandardCharsets.UTF_8)).build();
            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            int status = response.statusCode();
            if (status >= 200 && status < 300) {
                return null;
            }
            return new Failure(endpoint.id(), status, response.body(), "HTTP " + status);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            return new Failure(endpoint.id(), null, null, "Delivery interrupted");
        } catch (IOException exception) {
            return new Failure(endpoint.id(), null, null, exception.getClass().getSimpleName());
        } catch (RuntimeException exception) {
            // Error messages from URI/key parsing may contain sensitive input; persist a type only.
            return new Failure(endpoint.id(), null, null, exception.getClass().getSimpleName());
        }
    }

    long retryDelayMillis(int failedAttempt) {
        if (failedAttempt < 1 || failedAttempt >= 5) {
            throw new IllegalArgumentException("Only attempts 1 through 4 have a retry delay");
        }
        long delay = Math.multiplyExact(baseBackoffMs, BACKOFF_MULTIPLIERS[failedAttempt - 1]);
        long sampled = jitter.applyAsLong(delay);
        return Math.max(delay - delay / 5, Math.min(delay + delay / 5, sampled));
    }

    @Override
    public void destroy() {
        close();
    }

    @Override
    public void close() {
        if (!closed.compareAndSet(false, true)) {
            return;
        }
        stopping.countDown();
        workers.shutdown();
        try {
            if (!workers.awaitTermination(15, TimeUnit.SECONDS)) {
                workers.shutdownNow();
            }
        } catch (InterruptedException exception) {
            workers.shutdownNow();
            Thread.currentThread().interrupt();
        } finally {
            httpClient.shutdownNow();
        }
    }
}
