package com.tenantpulse.ratelimit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.lettuce.core.RedisClient;
import io.lettuce.core.RedisCommandTimeoutException;
import io.lettuce.core.RedisNoScriptException;
import io.lettuce.core.ScriptOutputType;
import io.lettuce.core.api.StatefulRedisConnection;
import io.lettuce.core.api.sync.RedisCommands;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.core.io.ClassPathResource;

class RedisLuaRateLimiterUnitTest {

    private final RedisClient client = mock(RedisClient.class);
    @SuppressWarnings("unchecked")
    private final StatefulRedisConnection<String, String> connection = mock(StatefulRedisConnection.class);
    @SuppressWarnings("unchecked")
    private final RedisCommands<String, String> commands = mock(RedisCommands.class);
    private final UUID tenantId = UUID.randomUUID();

    private RedisLuaRateLimiter limiter() {
        when(client.connect()).thenReturn(connection);
        when(connection.sync()).thenReturn(commands);
        return new RedisLuaRateLimiter(client);
    }

    @Test
    void cachedScriptUsesShaWithoutResendingBody() throws Exception {
        RedisLuaRateLimiter limiter = limiter();
        when(commands.evalsha(anyString(), eq(ScriptOutputType.MULTI), any(String[].class), any(String[].class)))
                .thenReturn(List.of(1L, 9L, 123L, 99L, 0L));

        assertEquals(new RedisLuaRateLimiter.Decision(true, 9L, 123L, 99L, 0),
                limiter.check(tenantId, 10, 1, 100L));

        String sha;
        try (var input = new ClassPathResource("redis/rate_limit.lua").getInputStream()) {
            sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-1").digest(input.readAllBytes()));
        }
        verify(commands).evalsha(eq(sha), eq(ScriptOutputType.MULTI), any(String[].class), any(String[].class));
        verify(commands, never()).eval(anyString(), eq(ScriptOutputType.MULTI), any(String[].class), any(String[].class));
    }

    @Test
    void missingScriptEvaluatesBodyWithIdenticalKeysAndArguments() throws Exception {
        RedisLuaRateLimiter limiter = limiter();
        when(commands.evalsha(anyString(), eq(ScriptOutputType.MULTI), any(String[].class), any(String[].class)))
                .thenThrow(new RedisNoScriptException("NOSCRIPT No matching script"));
        when(commands.eval(anyString(), eq(ScriptOutputType.MULTI), any(String[].class), any(String[].class)))
                .thenReturn(List.of(1L, 9L, 123L, 99L, 0L));

        assertEquals(99L, limiter.check(tenantId, 10, 1, 100L).remainingQuota());

        ArgumentCaptor<String[]> keys = ArgumentCaptor.forClass(String[].class);
        ArgumentCaptor<String[]> args = ArgumentCaptor.forClass(String[].class);
        verify(commands).evalsha(anyString(), eq(ScriptOutputType.MULTI), keys.capture(), args.capture());
        String script;
        try (var input = new ClassPathResource("redis/rate_limit.lua").getInputStream()) {
            script = new String(input.readAllBytes(), StandardCharsets.UTF_8);
        }
        verify(commands).eval(eq(script), eq(ScriptOutputType.MULTI), eq(keys.getValue()), eq(args.getValue()));
    }

    @Test
    void timeoutIsNotRetriedBecauseExecutionMayHaveSucceeded() {
        RedisLuaRateLimiter limiter = limiter();
        var timeout = new RedisCommandTimeoutException("timed out");
        when(commands.evalsha(anyString(), eq(ScriptOutputType.MULTI), any(String[].class), any(String[].class)))
                .thenThrow(timeout);

        assertSame(timeout, assertThrows(RedisCommandTimeoutException.class,
                () -> limiter.check(tenantId, 10, 1, 100L)));

        verify(commands, never()).eval(anyString(), eq(ScriptOutputType.MULTI), any(String[].class), any(String[].class));
    }
}
