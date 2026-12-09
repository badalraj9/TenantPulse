package com.tenantpulse.ingestion;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

@Component
public class RollupWorker implements ApplicationRunner, DisposableBean, AutoCloseable {

    private static final Logger log = LoggerFactory.getLogger(RollupWorker.class);

    private final RollupRepository repository;
    private final long intervalMs;
    private final boolean enabled;
    private final CountDownLatch stopping = new CountDownLatch(1);
    private final AtomicBoolean stopped = new AtomicBoolean();
    private volatile Thread workerThread;

    public RollupWorker(RollupRepository repository,
                        @Value("${rollup.interval-ms:60000}") long intervalMs,
                        @Value("${rollup.enabled:true}") boolean enabled) {
        this.repository = repository;
        this.intervalMs = intervalMs;
        this.enabled = enabled;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (!enabled) {
            log.info("event=rollup_scheduler_disabled");
            return;
        }
        Thread thread = Thread.ofVirtual().name("tenantpulse-rollup").unstarted(() -> {
            while (awaitNextTick()) {
                try {
                    runOnce();
                } catch (Exception exception) {
                    log.error("event=rollup_cycle_failed message={}", exception.getMessage(), exception);
                }
            }
        });
        workerThread = thread;
        thread.start();
    }

    private boolean awaitNextTick() {
        try {
            return !stopping.await(intervalMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    /** Deterministic single pass; integration tests call this instead of waiting for a tick. */
    public int runOnce() {
        List<UUID> tenants = repository.pendingTenants();
        int rolled = 0;
        for (UUID tenantId : tenants) {
            try {
                rolled += repository.rollupTenant(tenantId);
            } catch (Exception exception) {
                log.error("event=rollup_failed tenant_id={} message={}",
                        tenantId, exception.getMessage(), exception);
            }
        }
        return rolled;
    }

    @Override
    public void destroy() {
        stop();
    }

    @Override
    public void close() {
        stop();
    }

    /** Idempotent: safe to call from both Spring destruction and the shutdown hook. */
    public void stop() {
        if (!stopped.compareAndSet(false, true)) {
            return;
        }
        stopping.countDown();
        Thread thread = workerThread;
        if (thread != null) {
            try {
                thread.join(TimeUnit.SECONDS.toMillis(15));
            } catch (InterruptedException exception) {
                Thread.currentThread().interrupt();
            }
        }
    }
}
