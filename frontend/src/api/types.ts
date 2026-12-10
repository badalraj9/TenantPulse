export type Role = 'OWNER' | 'ADMIN' | 'VIEWER';

export type NavView = 'overview' | 'usage' | 'billing' | 'webhooks' | 'settings';

export interface LoginRequest {
  tenant_id: string;
  email: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  token_type: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  request_id: string;
}

export interface ErrorEnvelope {
  error: ApiErrorBody;
}

export interface JwtClaims {
  sub: string;
  tenant_id: string;
  role: Role;
  iat: number;
  exp: number;
}

export interface TelemetryOverviewResponse {
  requests_per_minute: number;
  requests_total: number;
  rate_limit_latency_ms: {
    p50: number;
    p95: number;
  };
  quota: {
    limit: number;
    remaining: number;
  };
  rate_limit: {
    rejected: number;
    hit_rate_bps: number;
  };
  redis: {
    mode: 'redis' | 'degraded-local';
    healthy: boolean;
  };
}

export interface HealthResponse {
  status: string;
  postgres: string;
  redis: string;
}

export interface LedgerRow {
  entry_id: string;
  entry_type: string;
  occurred_at: string;
  account_code: string | null;
  debit_minor: number;
  credit_minor: number;
}

export interface LedgerResponse {
  entries: LedgerRow[];
}

export interface InvoiceSnapshot {
  tenant_id: string;
  period: string;
  period_start: string;
  period_end: string;
  currency_code: string;
  usage_quantity: number;
  model: string;
  pricing_config: Record<string, unknown>;
  base_minor: number;
  usage_minor: number;
  total_minor: number;
}

export interface InvoiceResponse {
  id: string;
  snapshot: InvoiceSnapshot;
  totalMinor: number;
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  active: boolean;
  createdAt: string;
}

export interface WebhookEndpointsResponse {
  endpoints: WebhookEndpoint[];
}

export interface DlqEntry {
  id: string;
  outboxEventId: string;
  endpointId: string;
  payloadJson: unknown;
  lastHttpStatus: number | null;
  responseSnippet: string | null;
  lastError: string;
  status: 'PENDING' | 'REPLAYED';
  failedAt: string;
}

export interface DlqListResponse {
  entries: DlqEntry[];
}

export interface UsageEventItem {
  id: string;
  metric_name: string;
  quantity: number;
  occurred_at: string;
  metadata: string | null;
  created_at: string;
}

export interface UsageEventsResponse {
  events: UsageEventItem[];
}

export type RollupGranularity = 'hour' | 'day';

export interface UsageRollupItem {
  metric_name: string;
  bucket: string;
  total_quantity: number;
}

export interface UsageRollupsResponse {
  rollups: UsageRollupItem[];
}

export interface UsageQueryParams {
  metric_name?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export interface UsageRollupQueryParams extends UsageQueryParams {
  granularity: RollupGranularity;
}

export interface InvoicesResponse {
  invoices: InvoiceResponse[];
}

export type AccountType = 'ASSET' | 'REVENUE' | 'LIABILITY';

export interface CreateAccountRequest {
  code: string;
  name: string;
  account_type: AccountType;
}

export interface AccountResponse {
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
}

export interface WebhookEndpointRequest {
  url: string;
  signing_secret?: string;
  active?: boolean;
}

export interface DlqReplayResponse {
  outboxEventId: string;
  status: string;
}

export interface WorkspaceSummary {
  tenant_id: string;
  name: string;
  currency_code: string;
  plan_type: string;
}

export interface Member {
  id: string;
  email: string;
  role: Role;
}

export interface UpdateMemberRoleRequest {
  role: Role;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  revoked_at: string | null;
  created_at: string;
}

export interface CreateKeyResponse {
  id: string;
  prefix: string;
  key: string;
}

export interface TenantLimitsResponse {
  burstCapacity: number;
  refillPerSec: number;
  monthlyQuota: number;
}
