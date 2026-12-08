package com.tenantpulse.support;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** Actual loopback HTTP receiver; captured data is immutable and safe for concurrent fan-out. */
public final class WebhookTestReceiver implements AutoCloseable {

    private final HttpServer server;
    private final ExecutorService workers = Executors.newVirtualThreadPerTaskExecutor();
    private final ConcurrentLinkedQueue<CapturedRequest> requests = new ConcurrentLinkedQueue<>();
    private final ConcurrentLinkedQueue<Throwable> failures = new ConcurrentLinkedQueue<>();
    private final AtomicInteger requestCount = new AtomicInteger();
    private final AtomicReference<Response> response = new AtomicReference<>(new Response(200, "ok"));
    private final AtomicBoolean closed = new AtomicBoolean();

    public WebhookTestReceiver() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(workers);
        server.createContext("/", this::receive);
        server.start();
    }

    public record CapturedRequest(byte[] rawBody, Map<String, List<String>> headers, String path, String method) {
        public CapturedRequest {
            rawBody = rawBody.clone();
            Map<String, List<String>> snapshot = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
            headers.forEach((name, values) -> snapshot.put(name, List.copyOf(values)));
            headers = Collections.unmodifiableMap(snapshot);
        }

        @Override
        public byte[] rawBody() {
            return rawBody.clone();
        }

        public String header(String name) {
            List<String> values = headers.get(name);
            return values == null ? null : String.join(",", values);
        }
    }

    private record Response(int status, String body) {
    }

    public void respondWith(int status, String body) {
        response.set(new Response(status, body));
    }

    public String url(String path) {
        if (!path.startsWith("/")) {
            throw new IllegalArgumentException("Receiver path must start with /");
        }
        return "http://127.0.0.1:" + server.getAddress().getPort() + path;
    }

    public int requestCount() {
        return requestCount.get();
    }

    public List<CapturedRequest> requests() {
        return List.copyOf(requests);
    }

    public List<Throwable> failures() {
        return List.copyOf(failures);
    }

    private void receive(HttpExchange exchange) throws IOException {
        requestCount.incrementAndGet();
        try {
            requests.add(new CapturedRequest(exchange.getRequestBody().readAllBytes(), exchange.getRequestHeaders(),
                    exchange.getRequestURI().toString(), exchange.getRequestMethod()));
            Response current = response.get();
            byte[] bytes = current.body().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "text/plain; charset=UTF-8");
            exchange.sendResponseHeaders(current.status(), bytes.length);
            exchange.getResponseBody().write(bytes);
        } catch (IOException | RuntimeException exception) {
            failures.add(exception);
            throw exception;
        } finally {
            exchange.close();
        }
    }

    @Override
    public void close() {
        if (closed.compareAndSet(false, true)) {
            server.stop(0);
            workers.shutdownNow();
        }
    }
}
