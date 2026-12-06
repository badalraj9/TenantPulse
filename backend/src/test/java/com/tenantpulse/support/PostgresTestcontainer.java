package com.tenantpulse.support;

import org.testcontainers.containers.PostgreSQLContainer;

public final class PostgresTestcontainer {

    public static final String RUNTIME_USER = "tenantpulse_app";
    public static final String RUNTIME_PASSWORD = "tenantpulse";

    private PostgresTestcontainer() {
    }

    public static PostgreSQLContainer<?> create() {
        return new PostgreSQLContainer<>("postgres:16-alpine")
                .withDatabaseName("tenantpulse")
                .withUsername("tenantpulse")
                .withPassword("tenantpulse");
    }
}
