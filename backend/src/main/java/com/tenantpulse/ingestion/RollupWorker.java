package com.tenantpulse.ingestion;

import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

@Component
public class RollupWorker implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(RollupWorker.class);

    private final RollupRepository repository;
    private final long intervalMs;
    private final boolean enabled;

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
        Thread.ofVirtual().name("tenantpulse-rollup").start(() -> {
            while (!Thread.currentThread().isInterrupted()) {
                try {
                    Thread.sleep(intervalMs);
                    runOnce();
                } catch (InterruptedException exception) {
                    Thread.currentThread().interrupt();
                    break;
                } catch (Exception exception) {
                    log.error("event=rollup_cycle_failed message={}", exception.getMessage(), exception);
                }
            }
        });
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
}
