package com.tenantpulse.ratelimit;

import io.lettuce.core.RedisClient;
import io.lettuce.core.RedisNoScriptException;
import io.lettuce.core.ScriptOutputType;
import io.lettuce.core.api.StatefulRedisConnection;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.List;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.context.annotation.Lazy;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

@Lazy
@Component
public class RedisLuaRateLimiter {

    private final RedisClient redisClient;
    private final AtomicReference<StatefulRedisConnection<String, String>> connection = new AtomicReference<>();
    private final String script;
    private final String scriptSha;

    public RedisLuaRateLimiter(RedisClient redisClient) {
        this.redisClient = redisClient;
        this.script = loadScript();
        try {
            this.scriptSha = HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-1").digest(script.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-1 is required for Redis script identifiers", e);
        }
    }

    public Decision check(UUID tenantId, int burstCapacity, int refillPerSec, long monthlyQuota) {
        String period = YearMonth.now(ZoneOffset.UTC).toString();
        String[] keys = {
                "rl:burst:" + tenantId,
                "rl:quota:" + tenantId + ":" + period};
        String[] args = {
                String.valueOf(System.currentTimeMillis()),
                String.valueOf(burstCapacity),
                String.valueOf(refillPerSec),
                String.valueOf(monthlyQuota),
                "1"};
        var commands = connection().sync();
        List<Object> result;
        try {
            result = commands.evalsha(scriptSha, ScriptOutputType.MULTI, keys, args);
        } catch (RedisNoScriptException e) {
            // NOSCRIPT means nothing executed: EVAL repopulates the cache and charges once.
            // Never retry timeouts or other errors, which could double-charge a request.
            result = commands.eval(script, ScriptOutputType.MULTI, keys, args);
        }
        return new Decision(
                number(result, 0) == 1,
                number(result, 1),
                number(result, 2),
                number(result, 3),
                (int) number(result, 4));
    }

    private StatefulRedisConnection<String, String> connection() {
        StatefulRedisConnection<String, String> existing = connection.get();
        if (existing != null) {
            return existing;
        }
        StatefulRedisConnection<String, String> created = redisClient.connect();
        if (!connection.compareAndSet(null, created)) {
            created.close();
            return connection.get();
        }
        return created;
    }

    private static long number(List<Object> result, int index) {
        return ((Number) result.get(index)).longValue();
    }

    private static String loadScript() {
        try (InputStream input = new ClassPathResource("redis/rate_limit.lua").getInputStream()) {
            return new String(input.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException("Unable to load redis/rate_limit.lua", e);
        }
    }

    public record Decision(boolean allowed, long remainingBurst, long resetEpochSec,
                           long remainingQuota, int rejectReason) {
    }
}
