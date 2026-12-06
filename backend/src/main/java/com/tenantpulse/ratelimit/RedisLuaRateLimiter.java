package com.tenantpulse.ratelimit;

import io.lettuce.core.RedisClient;
import io.lettuce.core.ScriptOutputType;
import io.lettuce.core.api.StatefulRedisConnection;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.YearMonth;
import java.time.ZoneOffset;
import java.util.List;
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

    public RedisLuaRateLimiter(RedisClient redisClient) {
        this.redisClient = redisClient;
        this.script = loadScript();
    }

    public Decision check(UUID tenantId, int burstCapacity, int refillPerSec, long monthlyQuota) {
        String period = YearMonth.now(ZoneOffset.UTC).toString();
        List<Object> result = connection().sync().eval(
                script,
                ScriptOutputType.MULTI,
                new String[]{
                        "rl:burst:" + tenantId,
                        "rl:quota:" + tenantId + ":" + period},
                String.valueOf(System.currentTimeMillis()),
                String.valueOf(burstCapacity),
                String.valueOf(refillPerSec),
                String.valueOf(monthlyQuota),
                "1");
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
