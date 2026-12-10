import { act, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../api/client';
import type { Role } from '../api/types';
import { AuthProvider, useAuth, type AuthContextValue } from '../auth/AuthContext';
import { decodeJwtClaims, isTokenExpired } from '../auth/jwt';
import { SESSION_TOKEN_KEY } from '../auth/sessionToken';
import {
  ROLES,
  RbacGate,
  canChangeRoles,
  canGenerateInvoice,
  canManageLimits,
  canMutateSecrets,
  canMutateWebhooks,
  canViewSecrets,
  isViewer,
} from '../auth/rbac';

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeJwt(payload: Record<string, unknown>): string {
  const header = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = encodeBase64Url(JSON.stringify(payload));
  return `${header}.${body}.sig-placeholder`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('jwt utilities', () => {
  it('decodes valid base64url JWT claims across all roles', () => {
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    for (const role of ROLES) {
      const token = makeJwt({
        sub: 'alice+ops@acme.io',
        tenant_id: '11111111-1111-1111-1111-111111111111',
        role,
        iat: futureExp - 3600,
        exp: futureExp,
      });

      const claims = decodeJwtClaims(token);
      expect(claims).toEqual({
        sub: 'alice+ops@acme.io',
        tenant_id: '11111111-1111-1111-1111-111111111111',
        role,
        iat: futureExp - 3600,
        exp: futureExp,
      });
    }
  });

  it('rejects malformed JWT tokens', () => {
    expect(() => decodeJwtClaims('')).toThrow();
    expect(() => decodeJwtClaims('not-a-jwt')).toThrow();
    expect(() => decodeJwtClaims('a.b')).toThrow();
    expect(() => decodeJwtClaims('a.b.c.d')).toThrow();
    expect(() => decodeJwtClaims('a..c')).toThrow();
    expect(() => decodeJwtClaims('a.!!!.c')).toThrow();
    expect(() => decodeJwtClaims(`a.${encodeBase64Url('not-json')}.c`)).toThrow();
    expect(() => decodeJwtClaims(`a.${encodeBase64Url('[]')}.c`)).toThrow();
  });

  it('rejects JWT claims with missing fields or unsupported roles', () => {
    const exp = Math.floor(Date.now() / 1000) + 600;
    expect(() =>
      decodeJwtClaims(makeJwt({ sub: '', tenant_id: 't1', role: 'OWNER', exp })),
    ).toThrow();
    expect(() =>
      decodeJwtClaims(makeJwt({ sub: 'u@x.io', tenant_id: '', role: 'OWNER', exp })),
    ).toThrow();
    expect(() =>
      decodeJwtClaims(makeJwt({ sub: 'u@x.io', tenant_id: 't1', role: 'SUPERADMIN', exp })),
    ).toThrow();
    expect(() =>
      decodeJwtClaims(makeJwt({ sub: 'u@x.io', tenant_id: 't1', role: 'admin', exp })),
    ).toThrow();
    expect(() =>
      decodeJwtClaims(makeJwt({ sub: 'u@x.io', tenant_id: 't1', role: 'OWNER', exp: '123' })),
    ).toThrow();
  });

  it('checks token expiration against nowEpochSec using <= boundary', () => {
    const claims = {
      sub: 'ops@acme.io',
      tenant_id: '11111111-1111-1111-1111-111111111111',
      role: 'ADMIN' as Role,
      iat: 1000,
      exp: 2000,
    };
    expect(isTokenExpired(claims, 1999)).toBe(false);
    expect(isTokenExpired(claims, 2000)).toBe(true);
    expect(isTokenExpired(claims, 2001)).toBe(true);
  });
});

describe('ApiClient', () => {
  it('posts login without Authorization header even when getToken has a value', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ token: 't.p.s', token_type: 'Bearer' }, 200),
    );
    const onUnauthorized = vi.fn();
    const client = createApiClient({
      getToken: () => 'stale-token',
      onUnauthorized,
      fetchImpl: fetchMock,
      baseUrl: 'http://localhost:8080/',
    });

    const result = await client.login({
      tenant_id: '11111111-1111-1111-1111-111111111111',
      email: 'owner@acme.io',
      password: 'secret',
    });

    expect(result).toEqual({ token: 't.p.s', token_type: 'Bearer' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://localhost:8080/admin/auth/login');
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBeNull();
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('parses ErrorEnvelope on 401 login failure without calling onUnauthorized', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid credentials',
            request_id: 'req-login-401',
          },
        },
        401,
      ),
    );
    const onUnauthorized = vi.fn();
    const client = createApiClient({
      getToken: () => null,
      onUnauthorized,
      fetchImpl: fetchMock,
    });

    await expect(
      client.login({
        tenant_id: '11111111-1111-1111-1111-111111111111',
        email: 'owner@acme.io',
        password: 'wrong',
      }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Invalid credentials',
      requestId: 'req-login-401',
    });

    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('attaches Bearer token on request(), handles 204, and fetches health/telemetry', async () => {
    const overviewPayload = {
      requests_per_minute: 42,
      requests_total: 1200,
      rate_limit_latency_ms: { p50: 1, p95: 2 },
      quota: { limit: 10000, remaining: 8800 },
      rate_limit: { rejected: 3, hit_rate_bps: 25 },
      redis: { mode: 'redis', healthy: true },
    };

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (input === '/admin/telemetry/overview') {
        return jsonResponse(overviewPayload, 200);
      }
      if (input === '/healthz') {
        return jsonResponse({ status: 'UP', postgres: 'UP', redis: 'NOT_CONFIGURED' }, 200);
      }
      return new Response(null, { status: 204 });
    });

    const client = createApiClient({
      getToken: () => 'jwt-token-123',
      fetchImpl: fetchMock,
    });

    const overview = await client.getTelemetryOverview();
    expect(overview).toEqual(overviewPayload);
    const [, overviewInit] = fetchMock.mock.calls[0]!;
    expect(new Headers(overviewInit?.headers).get('Authorization')).toBe('Bearer jwt-token-123');

    const health = await client.getHealth();
    expect(health).toEqual({ status: 'UP', postgres: 'UP', redis: 'NOT_CONFIGURED' });

    const deleted = await client.request<void>('/admin/settings/api-keys/abc', { method: 'DELETE' });
    expect(deleted).toBeUndefined();
  });

  it('invokes onUnauthorized and throws ApiError on 401 from protected requests', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid bearer token',
            request_id: 'req-401',
          },
        },
        401,
      ),
    );
    const onUnauthorized = vi.fn();
    const client = createApiClient({
      getToken: () => 'expired-jwt',
      onUnauthorized,
      fetchImpl: fetchMock,
    });

    let caught: unknown;
    try {
      await client.getTelemetryOverview();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Invalid bearer token',
      requestId: 'req-401',
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('parses 403 ErrorEnvelope without calling onUnauthorized', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          error: {
            code: 'FORBIDDEN',
            message: 'Insufficient role for this operation',
            request_id: 'req-403',
          },
        },
        403,
      ),
    );
    const onUnauthorized = vi.fn();
    const client = createApiClient({
      getToken: () => 'viewer-jwt',
      onUnauthorized,
      fetchImpl: fetchMock,
    });

    await expect(client.request('/admin/settings/api-keys')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Insufficient role for this operation',
      requestId: 'req-403',
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('falls back to HTTP status when error response is non-JSON text', async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' }),
    );
    const client = createApiClient({
      getToken: () => null,
      fetchImpl: fetchMock,
    });

    await expect(client.getHealth()).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
      message: 'Bad Gateway',
    });
  });
});

describe('AuthProvider session JWT storage', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('stores JWT in sessionStorage, attaches Bearer token, and clears on logout or 401', async () => {
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const rawJwt = makeJwt({
      sub: 'owner@acme.io',
      tenant_id: '22222222-2222-2222-2222-222222222222',
      role: 'OWNER',
      iat: futureExp - 3600,
      exp: futureExp,
    });

    let return401 = false;
    const seenAuthHeaders: Array<string | null> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get('Authorization'));
      if (input === '/admin/auth/login') {
        return jsonResponse({ token: rawJwt, token_type: 'Bearer' }, 200);
      }
      if (return401) {
        return jsonResponse(
          {
            error: {
              code: 'UNAUTHORIZED',
              message: 'Invalid bearer token',
              request_id: 'req-expired',
            },
          },
          401,
        );
      }
      return jsonResponse({
        requests_per_minute: 10,
        requests_total: 100,
        rate_limit_latency_ms: { p50: 1, p95: 2 },
        quota: { limit: 5000, remaining: 4900 },
        rate_limit: { rejected: 0, hit_rate_bps: 0 },
        redis: { mode: 'redis', healthy: true },
      });
    });

    const storageSetSpy = vi.spyOn(Storage.prototype, 'setItem');

    const authBox: { current: AuthContextValue | null } = { current: null };
    function Probe() {
      const auth = useAuth();
      authBox.current = auth;
      return createElement(
        'div',
        { 'data-testid': 'probe' },
        auth.isAuthenticated && auth.claims ? `${auth.claims.sub}:${auth.claims.role}` : 'anon',
      );
    }

    render(
      createElement(AuthProvider, {
        fetchImpl: fetchMock,
        children: createElement(Probe),
      }),
    );

    expect(screen.getByTestId('probe')).toHaveTextContent('anon');
    if (!authBox.current) {
      throw new Error('Probe did not capture AuthContext');
    }
    expect('token' in (authBox.current as unknown as Record<string, unknown>)).toBe(false);

    await act(async () => {
      await authBox.current?.login({
        tenant_id: '22222222-2222-2222-2222-222222222222',
        email: 'owner@acme.io',
        password: 'pw',
      });
    });

    expect(screen.getByTestId('probe')).toHaveTextContent('owner@acme.io:OWNER');
    expect(document.body.innerHTML).not.toContain(rawJwt);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).toBe(rawJwt);
    expect(storageSetSpy).toHaveBeenCalledWith(SESSION_TOKEN_KEY, rawJwt);

    await act(async () => {
      await authBox.current?.apiClient.getTelemetryOverview();
    });
    expect(seenAuthHeaders).toEqual([null, `Bearer ${rawJwt}`]);

    return401 = true;
    await act(async () => {
      await expect(authBox.current?.apiClient.getTelemetryOverview()).rejects.toBeInstanceOf(
        ApiError,
      );
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('anon');
    expect(authBox.current.isAuthenticated).toBe(false);
    expect(authBox.current.claims).toBeNull();
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).toBeNull();

    storageSetSpy.mockRestore();
  });

  it('rejects already-expired tokens on login and supports manual logout', async () => {
    const pastExp = Math.floor(Date.now() / 1000) - 60;
    const expiredJwt = makeJwt({
      sub: 'owner@acme.io',
      tenant_id: '22222222-2222-2222-2222-222222222222',
      role: 'OWNER',
      iat: pastExp - 3600,
      exp: pastExp,
    });
    const validExp = Math.floor(Date.now() / 1000) + 3600;
    const validJwt = makeJwt({
      sub: 'admin@acme.io',
      tenant_id: '22222222-2222-2222-2222-222222222222',
      role: 'ADMIN',
      iat: validExp - 3600,
      exp: validExp,
    });

    let currentJwt = expiredJwt;
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ token: currentJwt, token_type: 'Bearer' }, 200),
    );

    const authBox: { current: AuthContextValue | null } = { current: null };
    function Probe() {
      const auth = useAuth();
      authBox.current = auth;
      return createElement('div', { 'data-testid': 'state' }, auth.isAuthenticated ? 'in' : 'out');
    }

    render(
      createElement(AuthProvider, {
        fetchImpl: fetchMock,
        children: createElement(Probe),
      }),
    );

    if (!authBox.current) {
      throw new Error('Probe did not capture AuthContext');
    }

    await act(async () => {
      await expect(
        authBox.current?.login({
          tenant_id: '22222222-2222-2222-2222-222222222222',
          email: 'owner@acme.io',
          password: 'pw',
        }),
      ).rejects.toThrow(/expired/i);
    });
    expect(authBox.current.isAuthenticated).toBe(false);

    currentJwt = validJwt;
    await act(async () => {
      await authBox.current?.login({
        tenant_id: '22222222-2222-2222-2222-222222222222',
        email: 'admin@acme.io',
        password: 'pw',
      });
    });
    expect(screen.getByTestId('state')).toHaveTextContent('in');

    act(() => {
      authBox.current?.logout();
    });
    expect(screen.getByTestId('state')).toHaveTextContent('out');
    expect(authBox.current.claims).toBeNull();
    expect(sessionStorage.getItem(SESSION_TOKEN_KEY)).toBeNull();
  });

  it('throws when useAuth is called outside AuthProvider', () => {
    function Orphan() {
      useAuth();
      return null;
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(createElement(Orphan))).toThrow(
      'useAuth must be used within an AuthProvider',
    );
    consoleError.mockRestore();
  });
});

describe('RBAC helpers and RbacGate', () => {
  it('enforces exact capability matrix for OWNER, ADMIN, VIEWER, null, and undefined', () => {
    expect(ROLES).toEqual(['OWNER', 'ADMIN', 'VIEWER']);

    expect(isViewer('OWNER')).toBe(false);
    expect(isViewer('ADMIN')).toBe(false);
    expect(isViewer('VIEWER')).toBe(true);
    expect(isViewer(null)).toBe(false);
    expect(isViewer(undefined)).toBe(false);

    for (const helper of [
      canViewSecrets,
      canMutateSecrets,
      canManageLimits,
      canGenerateInvoice,
      canMutateWebhooks,
    ]) {
      expect(helper('OWNER')).toBe(true);
      expect(helper('ADMIN')).toBe(true);
      expect(helper('VIEWER')).toBe(false);
      expect(helper(null)).toBe(false);
      expect(helper(undefined)).toBe(false);
    }

    expect(canChangeRoles('OWNER')).toBe(true);
    expect(canChangeRoles('ADMIN')).toBe(false);
    expect(canChangeRoles('VIEWER')).toBe(false);
    expect(canChangeRoles(null)).toBe(false);
    expect(canChangeRoles(undefined)).toBe(false);
  });

  it('renders children only when role is permitted and renders fallback otherwise', () => {
    const { rerender } = render(
      createElement(RbacGate, {
        role: 'OWNER',
        allow: ['OWNER', 'ADMIN'],
        fallback: createElement('span', null, 'restricted'),
        children: createElement('span', null, 'secrets-panel'),
      }),
    );
    expect(screen.getByText('secrets-panel')).toBeInTheDocument();
    expect(screen.queryByText('restricted')).toBeNull();

    rerender(
      createElement(RbacGate, {
        role: 'ADMIN',
        allow: ['OWNER', 'ADMIN'],
        fallback: createElement('span', null, 'restricted'),
        children: createElement('span', null, 'secrets-panel'),
      }),
    );
    expect(screen.getByText('secrets-panel')).toBeInTheDocument();

    rerender(
      createElement(RbacGate, {
        role: 'VIEWER',
        allow: ['OWNER', 'ADMIN'],
        fallback: createElement('span', null, 'restricted'),
        children: createElement('span', null, 'secrets-panel'),
      }),
    );
    expect(screen.queryByText('secrets-panel')).toBeNull();
    expect(screen.getByText('restricted')).toBeInTheDocument();

    rerender(
      createElement(RbacGate, {
        role: null,
        allow: ['OWNER'],
        children: createElement('span', null, 'owner-only'),
      }),
    );
    expect(screen.queryByText('owner-only')).toBeNull();
  });
});
