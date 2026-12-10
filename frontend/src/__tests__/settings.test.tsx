import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { JwtClaims, Role } from '../api/types';

const TEST_TENANT_ID = '11111111-2222-3333-4444-555555555555';

function toBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function createTestJwt(role: Role, email: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: JwtClaims = {
    sub: email,
    tenant_id: TEST_TENANT_ID,
    role,
    iat: nowSec - 10,
    exp: nowSec + 3600,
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

function emptyResponse(status = 204): Response {
  return new Response(null, { status });
}

async function signInAndOpenSettings(
  role: Role,
  email: string,
  fetchMock: ReturnType<typeof vi.fn>,
): Promise<void> {
  window.location.hash = '#/settings';
  render(<App fetchImpl={fetchMock as unknown as typeof fetch} />);
  fireEvent.change(screen.getByLabelText(/tenant id/i), {
    target: { value: TEST_TENANT_ID },
  });
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: email } });
  fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'secret-pass' } });
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
  await screen.findByText(`${email} · ${role}`);
  await screen.findByRole('heading', { name: 'Settings & Secrets' });
}

describe('F1-T4 SettingsView', () => {
  beforeEach(() => {
    window.location.hash = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('OWNER manages one-time keys, integer limits, and OWNER role changes', async () => {
    const token = createTestJwt('OWNER', 'owner@acme.io');
    let keyRows: unknown[] = [];
    let limits = { burstCapacity: 100, refillPerSec: 10, monthlyQuota: 100000 };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/settings/workspace' && method === 'GET') {
        return jsonResponse({
          tenant_id: TEST_TENANT_ID,
          name: 'Tenant A',
          currency_code: 'USD',
          plan_type: 'STANDARD',
        });
      }
      if (url === '/admin/settings/members') {
        return jsonResponse([
          { id: 'm-1', email: 'owner@acme.io', role: 'OWNER' },
          { id: 'm-2', email: 'admin@acme.io', role: 'ADMIN' },
          { id: 'm-3', email: 'viewer@acme.io', role: 'VIEWER' },
        ]);
      }
      if (url === '/admin/settings/api-keys' && method === 'GET') {
        return jsonResponse(keyRows);
      }
      if (url === '/admin/settings/api-keys' && method === 'POST') {
        expect(JSON.parse(String(init?.body))).toEqual({ name: 'production-api' });
        keyRows = [
          {
            id: 'key-1',
            name: 'production-api',
            key_prefix: 'ABCD1234',
            revoked_at: null,
            created_at: '2026-12-10T00:00:00Z',
          },
        ];
        return jsonResponse({ id: 'key-1', prefix: 'ABCD1234', key: 'tp_live_ABCD1234_secretvalue' }, 201);
      }
      if (url === '/admin/settings/api-keys/key-1' && method === 'DELETE') {
        keyRows = [
          {
            id: 'key-1',
            name: 'production-api',
            key_prefix: 'ABCD1234',
            revoked_at: '2026-12-10T01:00:00Z',
            created_at: '2026-12-10T00:00:00Z',
          },
        ];
        return emptyResponse();
      }
      if (url === '/admin/settings/limits' && method === 'GET') {
        return jsonResponse(limits);
      }
      if (url === '/admin/settings/limits' && method === 'PUT') {
        expect(JSON.parse(String(init?.body))).toEqual({
          burstCapacity: 200,
          refillPerSec: 20,
          monthlyQuota: 250000,
        });
        limits = { burstCapacity: 200, refillPerSec: 20, monthlyQuota: 250000 };
        return jsonResponse(limits);
      }
      if (url === '/admin/settings/members/m-3/role' && method === 'PUT') {
        expect(JSON.parse(String(init?.body))).toEqual({ role: 'ADMIN' });
        return jsonResponse({ id: 'm-3', email: 'viewer@acme.io', role: 'ADMIN' });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    await signInAndOpenSettings('OWNER', 'owner@acme.io', fetchMock);
    await screen.findByText('No API keys issued yet.');

    fireEvent.change(screen.getByLabelText('Key name'), {
      target: { value: 'production-api' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    const secretNode = await screen.findByTestId('one-time-secret');
    expect(secretNode).toHaveTextContent('tp_live_ABCD1234_secretvalue');
    expect(screen.getByRole('dialog', { name: 'One-time API key secret' })).toBeInTheDocument();
    await screen.findByText('ABCD1234');

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('one-time-secret')).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('tp_live_ABCD1234_secretvalue');

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await screen.findByText('Revoked');
    const revokeCall = fetchMock.mock.calls.find(
      ([u, i]) => String(u) === '/admin/settings/api-keys/key-1' && i?.method === 'DELETE',
    );
    expect(revokeCall).toBeDefined();

    fireEvent.click(screen.getByRole('tab', { name: /rate limits & quotas/i }));
    expect(screen.getByText('100,000')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Burst capacity'), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText('Refill per second'), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('Monthly quota'), { target: { value: '250000' } });
    fireEvent.click(screen.getByRole('button', { name: /save limits/i }));
    await screen.findByText('250,000');

    fireEvent.click(screen.getByRole('tab', { name: /workspace & team/i }));
    expect(screen.getByText('Tenant A')).toBeInTheDocument();
    expect(screen.getByText('USD')).toBeInTheDocument();
    const roleSelect = screen.getByLabelText('Role for viewer@acme.io');
    fireEvent.change(roleSelect, { target: { value: 'ADMIN' } });
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) =>
            String(u) === '/admin/settings/members/m-3/role' && i?.method === 'PUT',
        ),
      ).toBe(true);
    });
  });

  it('VIEWER sees workspace and members but never requests keys or limits', async () => {
    const token = createTestJwt('VIEWER', 'viewer@acme.io');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/settings/workspace') {
        return jsonResponse({
          tenant_id: TEST_TENANT_ID,
          name: 'Tenant A',
          currency_code: 'INR',
          plan_type: 'STANDARD',
        });
      }
      if (url === '/admin/settings/members') {
        return jsonResponse([{ id: 'm-3', email: 'viewer@acme.io', role: 'VIEWER' }]);
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await signInAndOpenSettings('VIEWER', 'viewer@acme.io', fetchMock);

    expect(screen.queryByRole('tab', { name: /secrets & api keys/i })).toBeNull();
    expect(screen.queryByRole('tab', { name: /rate limits & quotas/i })).toBeNull();
    const teamTab = screen.getByRole('tab', { name: /workspace & team/i });
    expect(teamTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Tenant A')).toBeInTheDocument();
    expect(screen.getByText('INR')).toBeInTheDocument();
    expect(screen.getByText('viewer@acme.io')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^role for /i)).toBeNull();
    expect(document.body.textContent ?? '').toMatch(/read-only viewer session/i);

    const requested = fetchMock.mock.calls.map(([input]) => String(input));
    expect(requested).not.toContain('/admin/settings/api-keys');
    expect(requested).not.toContain('/admin/settings/limits');
    expect(requested.some((url) => url.includes('/role'))).toBe(false);
  });

  it('ADMIN can manage keys and limits but cannot change member roles', async () => {
    const token = createTestJwt('ADMIN', 'admin@acme.io');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/settings/workspace') {
        return jsonResponse({
          tenant_id: TEST_TENANT_ID,
          name: 'Tenant A',
          currency_code: 'USD',
          plan_type: 'STANDARD',
        });
      }
      if (url === '/admin/settings/members') {
        return jsonResponse([{ id: 'm-2', email: 'admin@acme.io', role: 'ADMIN' }]);
      }
      if (url === '/admin/settings/api-keys' && method === 'GET') {
        return jsonResponse([]);
      }
      if (url === '/admin/settings/limits' && method === 'GET') {
        return jsonResponse({ burstCapacity: 75, refillPerSec: 5, monthlyQuota: 50000 });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    await signInAndOpenSettings('ADMIN', 'admin@acme.io', fetchMock);

    expect(screen.getByRole('tab', { name: /secrets & api keys/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /rate limits & quotas/i })).toBeInTheDocument();
    await screen.findByText('No API keys issued yet.');

    fireEvent.click(screen.getByRole('tab', { name: /workspace & team/i }));
    expect(screen.getByText('admin@acme.io')).toBeInTheDocument();
    expect(screen.getByText('ADMIN')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^role for /i)).toBeNull();

    const requested = fetchMock.mock.calls.map(([input]) => String(input));
    expect(requested).toContain('/admin/settings/api-keys');
    expect(requested).toContain('/admin/settings/limits');
    expect(requested.some((url) => url.includes('/role'))).toBe(false);
  });
});
