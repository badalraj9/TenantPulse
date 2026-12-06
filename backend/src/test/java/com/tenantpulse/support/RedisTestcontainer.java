package com.tenantpulse.support;

import org.testcontainers.DockerClientFactory;
import org.testcontainers.containers.GenericContainer;

public final class RedisTestcontainer {

    private RedisTestcontainer() {
    }

    public static GenericContainer<?> create() {
        return new GenericContainer<>("redis:7-alpine")
                .withExposedPorts(6379);
    }

    public static void pause(GenericContainer<?> container) {
        DockerClientFactory.instance().client()
                .pauseContainerCmd(container.getContainerId()).exec();
    }

    public static void unpause(GenericContainer<?> container) {
        DockerClientFactory.instance().client()
                .unpauseContainerCmd(container.getContainerId()).exec();
    }
}
