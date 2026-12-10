import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { JwtClaims, Role } from '../api/types';
import { SESSION_TOKEN_KEY } from '../auth/sessionToken';

const TEST_TENANT_ID = '11111111-2222-3333-4444-555555555555';

function toBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function makeJwt(role: Role, email: string, expiresInSeconds: number): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: JwtClaims = {
    sub: email,
    tenant_id: TEST_TENANT_ID,
    role,
    iat: nowSec - 60,
    exp: nowSec + expiresInSeconds,
  };
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = toBase64Url(JSON.stringify(claims));
  return `${header}.${payload}.dGVzdC1zaWduYXR1cmU`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createFetchMock(unauthorized = false): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (unauthorized && url === '/admin/telemetry/overview') {
      return jsonResponse(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid bearer token',
            request_id: 'req-401',
          },
        },
        401,
      );
    }
    if (url === '/admin/telemetry/overview') {
      return jsonResponse({
        requests_per_minute: 10,
        requests_total: 100,
        rate_limit_latency_ms: { p50: 1, p95: 2 },
        quota: { limit: 5000, remaining: 4900 },
        rate_limit: { rejected: 0, hit_rate_bps: 0 },
        redis: { mode: 'redis', healthy: true },
      });
    }
    if (url === '/healthz') {
      return jsonResponse({ status: 'UP', postgres: 'UP', redis: 'UP' });
    }
    if (url === '/admin/billing/ledger' || url === '/admin/billing/invoices') {
      return jsonResponse(url.endsWith('ledger') ? { entries: [] } : { invoices: [] });
    }
    if (url === '/admin/webhooks/endpoints') {
      return jsonResponse({ endpoints: [] });
    }
    if (url === '/admin/webhooks/dlq') {
      return jsonResponse({ entries: [] });
    }
    if (url === '/admin/usage/events') {
      return jsonResponse({ events: [] });
    }
    if (url === '/admin/usage/rollups') {
      return jsonResponse({ rollups: [] });
    }
    return jsonResponse(
      {
        error: {
          code: 'NOT_FOUND',
          message: `Unhandled test endpoint: ${url}`,
          request_id: 'req-404',
        },
      },
      404,
    );
  });
}

describe('AUTH-T1 session restoration', () => {
  beforeEach(() => {
    window.location.hash = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('restores a valid stored JWT on mount and attaches it to admin requests', async () => {
    const token = makeJwt('OWNER', 'owner@acme.io', 3600);
    sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    const fetchMock = createFetchMock();

    render(<App fetchImpl={fetchMock as unknown as typeof fetch} />);

    await screen.findByText('owner@acme.io · OWNER');
    expect(screen.queryByLabelText(/tenant id/i)).toBeNull();
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).toBe(token);

    const overviewCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === '/admin/telemetry/overview',
    );
    expect(overviewCall).toBeDefined();
    const headers = new Headers(overviewCall?.[1]?.headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${token}`);
    expect(document.body.textContent ?? '').not.toContain(token);
  });

  it('discards an expired stored JWT and shows the login form', async () => {
    sessionStorage.setItem(SESSION_TOKEN_KEY, makeJwt('OWNER', 'owner@acme.io', -60));

    render(<App fetchImpl={createFetchMock() as unknown as typeof fetch} />);

    await screen.findByLabelText(/tenant id/i);
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).toBeNull();
  });

  it('discards a malformed stored JWT and shows the login form', async () => {
    sessionStorage.setItem(SESSION_TOKEN_KEY, 'not-a-jwt');

    render(<App fetchImpl={createFetchMock() as unknown as typeof fetch} />);

    await screen.findByLabelText(/tenant id/i);
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).toBeNull();
  });

  it('clears the stored JWT on manual sign out', async () => {
    const token = makeJwt('OWNER', 'owner@acme.io', 3600);
    sessionStorage.setItem(SESSION_TOKEN_KEY, token);

    render(<App fetchImpl={createFetchMock() as unknown as typeof fetch} />);
    await screen.findByText('owner@acme.io · OWNER');
    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));

    await screen.findByLabelText(/tenant id/i);
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).toBeNull();
  });

  it('clears the stored JWT when any admin request returns 401', async () => {
    const token = makeJwt('OWNER', 'owner@acme.io', 3600);
    sessionStorage.setItem(SESSION_TOKEN_KEY, token);

    render(<App fetchImpl={createFetchMock(true) as unknown as typeof fetch} />);

    await screen.findByLabelText(/tenant id/i);
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).toBeNull();
  });
});
