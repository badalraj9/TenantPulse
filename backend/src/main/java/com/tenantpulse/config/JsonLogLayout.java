package com.tenantpulse.config;

import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.classic.spi.IThrowableProxy;
import ch.qos.logback.classic.spi.StackTraceElementProxy;
import ch.qos.logback.core.LayoutBase;
import java.time.Instant;
import java.util.Map;

/** Strict NDJSON layout: exactly one escaped JSON object per line on stdout. */
public class JsonLogLayout extends LayoutBase<ILoggingEvent> {

    @Override
    public String getContentType() {
        return "application/json";
    }

    @Override
    public String doLayout(ILoggingEvent event) {
        Map<String, String> mdc = event.getMDCPropertyMap();
        StringBuilder out = new StringBuilder(256).append('{');
        string(out, "timestamp", Instant.ofEpochMilli(event.getTimeStamp()).toString());
        out.append(',');
        string(out, "level", event.getLevel().toString());
        out.append(',');
        string(out, "request_id", mdc == null ? null : mdc.get("request_id"));
        out.append(',');
        string(out, "tenant_id", mdc == null ? null : mdc.get("tenant_id"));
        out.append(',');
        out.append("\"latency_ms\":").append(parseLatency(mdc == null ? null : mdc.get("latency_ms")));
        out.append(',');
        string(out, "message", message(event));
        return out.append("}\n").toString();
    }

    private static String message(ILoggingEvent event) {
        StringBuilder message = new StringBuilder(event.getFormattedMessage());
        IThrowableProxy throwable = event.getThrowableProxy();
        if (throwable != null) {
            message.append('\n').append(throwable.getClassName());
            if (throwable.getMessage() != null) {
                message.append(": ").append(throwable.getMessage());
            }
            for (StackTraceElementProxy element : throwable.getStackTraceElementProxyArray()) {
                message.append("\n\tat ").append(element.getStackTraceElement());
            }
        }
        return message.toString();
    }

    private static String parseLatency(String raw) {
        if (raw == null || raw.isBlank()) {
            return "null";
        }
        try {
            return String.valueOf(Long.parseLong(raw));
        } catch (NumberFormatException ignored) {
            return "null";
        }
    }

    private static void string(StringBuilder out, String key, String value) {
        out.append('"').append(key).append("\":");
        if (value == null) {
            out.append("null");
            return;
        }
        out.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                case '\b' -> out.append("\\b");
                case '\f' -> out.append("\\f");
                default -> {
                    if (c < 0x20) {
                        out.append(String.format("\\u%04x", (int) c));
                    } else {
                        out.append(c);
                    }
                }
            }
        }
        out.append('"');
    }
}
