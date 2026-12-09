package com.tenantpulse.config;

import com.tenantpulse.ingestion.RollupWorker;
import com.tenantpulse.webhook.WebhookDispatcher;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.stereotype.Component;

/** Final shutdown stage: stop workers, then emit the last structured log line. */
@Component
public class GracefulShutdownHook implements DisposableBean {

    private static final Logger log = LoggerFactory.getLogger(GracefulShutdownHook.class);

    private final RollupWorker rollupWorker;
    private final WebhookDispatcher webhookDispatcher;
    private final AtomicBoolean completed = new AtomicBoolean();

    public GracefulShutdownHook(RollupWorker rollupWorker, WebhookDispatcher webhookDispatcher) {
        this.rollupWorker = rollupWorker;
        this.webhookDispatcher = webhookDispatcher;
    }

    @Override
    public void destroy() {
        if (!completed.compareAndSet(false, true)) {
            return;
        }
        try {
            rollupWorker.stop();
        } catch (RuntimeException exception) {
            log.warn("event=rollup_shutdown_failed message={}", exception.getMessage());
        }
        try {
            webhookDispatcher.close();
        } catch (RuntimeException exception) {
            log.warn("event=webhook_shutdown_failed message={}", exception.getMessage());
        }
        log.info("event=shutdown_complete");
    }
}
