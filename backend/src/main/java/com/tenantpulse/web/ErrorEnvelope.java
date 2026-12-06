package com.tenantpulse.web;

import java.util.UUID;

public record ErrorEnvelope(Error error) {

    public record Error(String code, String message, String request_id) {
    }

    public static ErrorEnvelope of(String code, String message) {
        return new ErrorEnvelope(new Error(code, message, UUID.randomUUID().toString()));
    }
}
