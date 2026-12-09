import type {
  ErrorEnvelope,
  HealthResponse,
  LoginRequest,
  LoginResponse,
  TelemetryOverviewResponse,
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

  async request<T>(path: string, init?: RequestInit): Promise<T> {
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
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  return new ApiClient(options);
}
