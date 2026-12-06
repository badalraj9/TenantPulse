package com.tenantpulse.ratelimit;

public record TenantLimits(int burstCapacity, int refillPerSec, long monthlyQuota) {
}
