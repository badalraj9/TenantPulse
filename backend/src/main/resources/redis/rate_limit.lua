-- Atomic burst (token bucket) + monthly quota check.
-- KEYS[1] = rl:burst:{tenant_id}  (hash: tokens, last_refill_ms)
-- KEYS[2] = rl:quota:{tenant_id}:{YYYY-MM}  (integer counter, 35 day expiry)
-- ARGV[1] = now_ms, ARGV[2] = burst_capacity, ARGV[3] = refill_per_sec,
-- ARGV[4] = monthly_quota, ARGV[5] = cost
-- Returns: { allowed(0|1), remaining_burst, reset_epoch_sec, remaining_quota, reject_reason(0 ok,1 burst,2 quota) }

local now = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local refill_per_sec = tonumber(ARGV[3])
local monthly_quota = tonumber(ARGV[4])
local cost = tonumber(ARGV[5])

local tokens = 0
local last_refill_ms = 0
local burst = redis.call('HMGET', KEYS[1], 'tokens', 'last_refill_ms')
if burst[1] then tokens = tonumber(burst[1]) end
if burst[2] then last_refill_ms = tonumber(burst[2]) end

local elapsed_ms = math.max(0, now - last_refill_ms)
tokens = math.min(capacity, tokens + (elapsed_ms * refill_per_sec) / 1000)

local quota_used = tonumber(redis.call('GET', KEYS[2]) or '0')

local allowed = 1
local reject_reason = 0
if tokens < cost then
  allowed = 0
  reject_reason = 1
elseif quota_used + cost > monthly_quota then
  allowed = 0
  reject_reason = 2
end

if allowed == 1 then
  tokens = tokens - cost
  quota_used = quota_used + cost
  redis.call('SET', KEYS[2], quota_used, 'EX', 35 * 24 * 60 * 60)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'last_refill_ms', now)

local remaining_burst = math.floor(tokens)
local refill = math.max(refill_per_sec, 1)
local reset_epoch_sec = math.floor((now + ((capacity - tokens) * 1000) / refill) / 1000)
local remaining_quota = math.max(0, monthly_quota - quota_used)

return { allowed, remaining_burst, reset_epoch_sec, remaining_quota, reject_reason }
