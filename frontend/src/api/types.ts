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
