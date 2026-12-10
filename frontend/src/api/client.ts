import type {
  AccountResponse,
  ApiKeyRow,
  CreateAccountRequest,
  CreateKeyResponse,
  DlqEntry,
  DlqListResponse,
  DlqReplayResponse,
  ErrorEnvelope,
  HealthResponse,
  InvoiceResponse,
  InvoicesResponse,
  LedgerResponse,
  LoginRequest,
  LoginResponse,
  Member,
  RollupGranularity,
  TelemetryOverviewResponse,
  TenantLimitsResponse,
  UpdateMemberRoleRequest,
  UsageEventsResponse,
  UsageQueryParams,
  UsageRollupQueryParams,
  UsageRollupsResponse,
  WebhookEndpoint,
  WebhookEndpointRequest,
  WebhookEndpointsResponse,
  WorkspaceSummary,
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (requestId !== undefined) {
      this.requestId = requestId;
    }
  }
}

export interface ApiClientOptions {
  getToken: () => string | null;
  onUnauthorized?: () => void;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

function isErrorEnvelope(value: unknown): value is ErrorEnvelope {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.error !== 'object' || record.error === null) {
    return false;
  }
  const err = record.error as Record<string, unknown>;
  return (
    typeof err.code === 'string' &&
    typeof err.message === 'string' &&
    (err.request_id === undefined || typeof err.request_id === 'string')
  );
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const fallbackMessage = response.statusText || `Request failed with status ${response.status}`;
  const fallbackCode = `HTTP_${response.status}`;

  let parsed: unknown;
  let rawText = '';

  try {
    if (typeof response.text === 'function') {
      rawText = await response.text();
      if (rawText) {
        parsed = JSON.parse(rawText);
      }
    } else if (typeof response.json === 'function') {
      parsed = await response.json();
    }
  } catch {
    // Non-JSON error body; fall through to HTTP fallback message.
  }

  if (isErrorEnvelope(parsed)) {
    return new ApiError(
      response.status,
      parsed.error.code,
      parsed.error.message,
      typeof parsed.error.request_id === 'string' ? parsed.error.request_id : undefined,
    );
  }

  return new ApiError(response.status, fallbackCode, rawText || fallbackMessage);
}

async function parseSuccessResponse<T>(response: Response): Promise<T> {
  if (response.status === 204) {
    return undefined as T;
  }
  if (typeof response.text === 'function') {
    const rawText = await response.text();
    if (!rawText) {
      return undefined as T;
    }
    return JSON.parse(rawText) as T;
  }
  if (typeof response.json === 'function') {
    return (await response.json()) as T;
  }
  return undefined as T;
}

function buildUsageQueryString(
  params?: UsageQueryParams & { granularity?: RollupGranularity },
): string {
  if (!params) {
    return '';
  }
  const search = new URLSearchParams();
  if (params.granularity !== undefined) {
    search.set('granularity', params.granularity);
  }
  const metricName = params.metric_name?.trim();
  if (metricName) {
    search.set('metric_name', metricName);
  }
  const from = params.from?.trim();
  if (from) {
    search.set('from', from);
  }
  const to = params.to?.trim();
  if (to) {
    search.set('to', to);
  }
  if (params.limit !== undefined && Number.isFinite(params.limit)) {
    search.set('limit', String(params.limit));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export class ApiClient {
  private readonly getToken: () => string | null;
  private readonly onUnauthorized?: () => void;
  private readonly fetchImpl?: typeof fetch;
  private readonly baseUrl: string;

  constructor(options: ApiClientOptions) {
    this.getToken = options.getToken;
    if (options.onUnauthorized !== undefined) {
      this.onUnauthorized = options.onUnauthorized;
    }
    if (options.fetchImpl !== undefined) {
      this.fetchImpl = options.fetchImpl;
    }
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
  }

  private buildUrl(path: string): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${this.baseUrl}${normalizedPath}`;
  }

  private executeFetch(url: string, init: RequestInit): Promise<Response> {
    const fn = this.fetchImpl;
    if (fn) {
      return fn(url, init);
    }
    return globalThis.fetch(url, init);
  }

  async login(payload: LoginRequest): Promise<LoginResponse> {
    const headers = new Headers({
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });

    const response = await this.executeFetch(this.buildUrl('/admin/auth/login'), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    return parseSuccessResponse<LoginResponse>(response);
  }

  private async fetchWithAuth(path: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/json');
    }
    if (init?.body !== undefined && typeof init.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const token = this.getToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const response = await this.executeFetch(this.buildUrl(path), {
      ...init,
      headers,
    });

    if (!response.ok) {
      if (response.status === 401) {
        this.onUnauthorized?.();
      }
      throw await parseErrorResponse(response);
    }

    return response;
  }

  async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await this.fetchWithAuth(path, init);
    return parseSuccessResponse<T>(response);
  }

  getHealth(): Promise<HealthResponse> {
    return this.request<HealthResponse>('/healthz', { method: 'GET' });
  }

  getTelemetryOverview(): Promise<TelemetryOverviewResponse> {
    return this.request<TelemetryOverviewResponse>('/admin/telemetry/overview', {
      method: 'GET',
    });
  }

  getLedger(): Promise<LedgerResponse> {
    return this.request<LedgerResponse>('/admin/billing/ledger', {
      method: 'GET',
    });
  }

  generateInvoice(period?: string): Promise<InvoiceResponse> {
    const trimmed = period?.trim();
    return this.request<InvoiceResponse>('/admin/billing/invoices/generate', {
      method: 'POST',
      body: JSON.stringify(trimmed ? { period: trimmed } : {}),
    });
  }

  getWebhookEndpoints(): Promise<WebhookEndpointsResponse> {
    return this.request<WebhookEndpointsResponse>('/admin/webhooks/endpoints', {
      method: 'GET',
    });
  }

  getWebhookDlq(): Promise<DlqListResponse> {
    return this.request<DlqListResponse>('/admin/webhooks/dlq', {
      method: 'GET',
    });
  }

  getUsageEvents(params?: UsageQueryParams): Promise<UsageEventsResponse> {
    return this.request<UsageEventsResponse>(
      `/admin/usage/events${buildUsageQueryString(params)}`,
      { method: 'GET' },
    );
  }

  getUsageRollups(params: UsageRollupQueryParams): Promise<UsageRollupsResponse> {
    return this.request<UsageRollupsResponse>(
      `/admin/usage/rollups${buildUsageQueryString(params)}`,
      { method: 'GET' },
    );
  }

  getInvoices(): Promise<InvoicesResponse> {
    return this.request<InvoicesResponse>('/admin/billing/invoices', {
      method: 'GET',
    });
  }

  async downloadInvoicePdf(id: string): Promise<Blob> {
    const response = await this.fetchWithAuth(
      `/admin/billing/invoices/${encodeURIComponent(id)}/pdf`,
      {
        method: 'GET',
        headers: { Accept: 'application/pdf' },
      },
    );
    return response.blob();
  }

  createBillingAccount(payload: CreateAccountRequest): Promise<AccountResponse> {
    return this.request<AccountResponse>('/admin/billing/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  createWebhookEndpoint(payload: WebhookEndpointRequest): Promise<WebhookEndpoint> {
    return this.request<WebhookEndpoint>('/admin/webhooks/endpoints', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateWebhookEndpoint(id: string, payload: WebhookEndpointRequest): Promise<WebhookEndpoint> {
    const bodyPayload: Record<string, unknown> = { url: payload.url };
    if (payload.signing_secret !== undefined && payload.signing_secret.trim().length > 0) {
      bodyPayload.signing_secret = payload.signing_secret;
    }
    if (payload.active !== undefined) {
      bodyPayload.active = payload.active;
    }
    return this.request<WebhookEndpoint>(
      `/admin/webhooks/endpoints/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(bodyPayload),
      },
    );
  }

  deleteWebhookEndpoint(id: string): Promise<void> {
    return this.request<void>(`/admin/webhooks/endpoints/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  editDlqPayload(id: string, payloadJson: unknown): Promise<DlqEntry> {
    return this.request<DlqEntry>(`/admin/webhooks/dlq/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ payload_json: payloadJson }),
    });
  }

  replayDlqEntry(id: string): Promise<DlqReplayResponse> {
    return this.request<DlqReplayResponse>(
      `/admin/webhooks/dlq/${encodeURIComponent(id)}/replay`,
      {
        method: 'POST',
      },
    );
  }

  getWorkspace(): Promise<WorkspaceSummary> {
    return this.request<WorkspaceSummary>('/admin/settings/workspace', { method: 'GET' });
  }

  getMembers(): Promise<Member[]> {
    return this.request<Member[]>('/admin/settings/members', { method: 'GET' });
  }

  updateMemberRole(id: string, payload: UpdateMemberRoleRequest): Promise<Member> {
    return this.request<Member>(`/admin/settings/members/${encodeURIComponent(id)}/role`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  getApiKeys(): Promise<ApiKeyRow[]> {
    return this.request<ApiKeyRow[]>('/admin/settings/api-keys', { method: 'GET' });
  }

  createApiKey(name: string): Promise<CreateKeyResponse> {
    return this.request<CreateKeyResponse>('/admin/settings/api-keys', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  revokeApiKey(id: string): Promise<void> {
    return this.request<void>(`/admin/settings/api-keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  getLimits(): Promise<TenantLimitsResponse> {
    return this.request<TenantLimitsResponse>('/admin/settings/limits', { method: 'GET' });
  }

  putLimits(limits: TenantLimitsResponse): Promise<TenantLimitsResponse> {
    return this.request<TenantLimitsResponse>('/admin/settings/limits', {
      method: 'PUT',
      body: JSON.stringify(limits),
    });
  }
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  return new ApiClient(options);
}
