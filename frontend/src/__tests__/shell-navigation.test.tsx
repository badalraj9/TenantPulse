import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { JwtClaims, Role } from '../api/types';
import { TopNav } from '../components/TopNav';

const TEST_TENANT_ID = '11111111-2222-3333-4444-555555555555';

function toBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function createTestJwt(overrides: Partial<JwtClaims> = {}): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: JwtClaims = {
    sub: overrides.sub ?? 'owner@acme.io',
    tenant_id: overrides.tenant_id ?? TEST_TENANT_ID,
    role: overrides.role ?? 'OWNER',
    iat: overrides.iat ?? nowSec - 10,
    exp: overrides.exp ?? nowSec + 3600,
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

async function signInViaForm(
  email: string,
  role: Role,
  tenantId = TEST_TENANT_ID,
): Promise<{ token: string; fetchMock: ReturnType<typeof vi.fn> }> {
  const token = createTestJwt({ sub: email, tenant_id: tenantId, role });
  const fetchMock = vi.fn().mockResolvedValue(
    jsonResponse({
      token,
      token_type: 'Bearer',
    }),
  );

  render(<App fetchImpl={fetchMock as unknown as typeof fetch} />);

  fireEvent.change(screen.getByLabelText(/tenant id/i), {
    target: { value: tenantId },
  });
  fireEvent.change(screen.getByLabelText(/email/i), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText(/password/i), {
    target: { value: 'correct-horse-battery' },
  });
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

  await screen.findByText(`${email} · ${role}`);

  return { token, fetchMock };
}

describe('F1-T1 Operator Console Shell & Navigation', () => {
  beforeEach(() => {
    window.location.hash = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders ergonomic login form autocomplete attributes and inline ErrorEnvelope with code and request_id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Invalid credentials',
            request_id: 'req-login-401-xyz',
          },
        },
        401,
      ),
    );

    const { container } = render(<App fetchImpl={fetchMock as unknown as typeof fetch} />);

    const tenantInput = screen.getByLabelText(/tenant id/i);
    const emailInput = screen.getByLabelText(/email/i);
    const passwordInput = screen.getByLabelText(/password/i);

    expect(tenantInput).toHaveAttribute('autocomplete', 'organization');
    expect(emailInput).toHaveAttribute('autocomplete', 'username');
    expect(passwordInput).toHaveAttribute('autocomplete', 'current-password');
    expect(container.querySelector('svg')).toBeNull();

    fireEvent.change(tenantInput, { target: { value: `  ${TEST_TENANT_ID}  ` } });
    fireEvent.change(emailInput, { target: { value: 'ops@acme.io' } });
    fireEvent.change(passwordInput, { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('UNAUTHORIZED');
    expect(alert).toHaveTextContent('Invalid credentials');
    expect(alert).toHaveTextContent('request_id: req-login-401-xyz');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/admin/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      tenant_id: TEST_TENANT_ID,
      email: 'ops@acme.io',
      password: 'wrong-pass',
    });
  });

  it('navigates across all 5 views, syncs URL hash, toggles scope drawer, and never renders JWT, key prefixes, or fabricated metrics', async () => {
    const { token } = await signInViaForm('owner@acme.io', 'OWNER');

    expect(window.location.hash).toBe('#/overview');
    expect(screen.getByRole('heading', { name: 'Overview & Telemetry' })).toBeInTheDocument();
    expect(screen.getByText('11111111')).toBeInTheDocument();

    const bodyText = document.body.textContent ?? '';
    expect(bodyText).toContain('owner@acme.io · OWNER');
    expect(bodyText).not.toContain(token);
    expect(bodyText).not.toContain('tp_live_');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    const utcElement = screen.getByLabelText('UTC clock');
    expect(utcElement.textContent).toMatch(/^\d{2}:\d{2}:\d{2} UTC$/);

    // Progressive-disclosure drawer starts collapsed and opens on click
    const drawerToggle = screen.getByRole('button', { name: /inspect data scope/i });
    expect(drawerToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/authoritative control-plane endpoints/i)).toBeNull();
    fireEvent.click(drawerToggle);
    expect(drawerToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/authoritative control-plane endpoints/i)).toBeInTheDocument();
    expect(screen.getAllByText('GET /admin/telemetry/overview').length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole('button', { name: /hide data scope/i }));
    expect(screen.queryByText(/authoritative control-plane endpoints/i)).toBeNull();

    // Switch through all 5 tabs and verify URL hash updates
    fireEvent.click(screen.getByRole('button', { name: 'Usage' }));
    expect(window.location.hash).toBe('#/usage');
    expect(screen.getByRole('heading', { name: 'Usage & Events' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Billing' }));
    expect(window.location.hash).toBe('#/billing');
    expect(screen.getByRole('heading', { name: 'Billing & Ledger' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Webhooks' }));
    expect(window.location.hash).toBe('#/webhooks');
    expect(screen.getByRole('heading', { name: 'Webhooks & DLQ' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(window.location.hash).toBe('#/settings');
    expect(screen.getByRole('heading', { name: 'Settings & Secrets' })).toBeInTheDocument();

    // External hashchange updates active view
    act(() => {
      window.location.hash = '#/billing';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('heading', { name: 'Billing & Ledger' })).toBeInTheDocument();

    // Sign out returns to login view
    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
    });
  });

  it('updates live UTC clock every second with tabular-nums', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T14:35:58Z'));

    const claims: JwtClaims = {
      sub: 'admin@acme.io',
      tenant_id: TEST_TENANT_ID,
      role: 'ADMIN',
      iat: 100,
      exp: 9999999999,
    };

    const { container } = render(
      <TopNav
        activeView="overview"
        onSelectView={vi.fn()}
        claims={claims}
        onLogout={vi.fn()}
      />,
    );

    expect(container.querySelector('svg')).toBeNull();
    const clock = screen.getByLabelText('UTC clock');
    expect(clock).toHaveClass('tabular-nums');
    expect(clock).toHaveTextContent('14:35:58 UTC');
    expect(screen.getByText('admin@acme.io · ADMIN')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(clock).toHaveTextContent('14:36:00 UTC');
  });

  it('hides Secrets & API Keys and Rate Limits & Quotas from VIEWER inside Settings and defaults to Workspace & Team', async () => {
    await signInViaForm('viewer@acme.io', 'VIEWER');

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(window.location.hash).toBe('#/settings');

    expect(screen.queryByRole('tab', { name: /secrets & api keys/i })).toBeNull();
    expect(screen.queryByRole('tab', { name: /rate limits & quotas/i })).toBeNull();

    const teamTab = screen.getByRole('tab', { name: /workspace & team/i });
    expect(teamTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: /workspace & team context/i })).toBeInTheDocument();
    expect(screen.getByText(/read-only viewer session/i)).toBeInTheDocument();
  });

  it('shows Secrets & API Keys and Rate Limits & Quotas inside Settings for OWNER and ADMIN', async () => {
    const first = await signInViaForm('owner@acme.io', 'OWNER');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    const secretsTab = screen.getByRole('tab', { name: /secrets & api keys/i });
    const limitsTab = screen.getByRole('tab', { name: /rate limits & quotas/i });
    const teamTab = screen.getByRole('tab', { name: /workspace & team/i });

    expect(secretsTab).toHaveAttribute('aria-selected', 'true');
    expect(limitsTab).toBeInTheDocument();
    expect(teamTab).toBeInTheDocument();

    fireEvent.click(limitsTab);
    expect(limitsTab).toHaveAttribute('aria-selected', 'true');
    expect(
      screen.getByRole('heading', { name: /burst & monthly quota ceilings/i }),
    ).toBeInTheDocument();

    expect(document.body.textContent ?? '').not.toContain(first.token);
    expect(document.body.textContent ?? '').not.toContain('tp_live_');

    // Sign out and verify ADMIN sees both privileged settings sub-tabs as well
    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
    });

    const adminToken = createTestJwt({ sub: 'admin@acme.io', role: 'ADMIN' });
    first.fetchMock.mockResolvedValueOnce(
      jsonResponse({ token: adminToken, token_type: 'Bearer' }),
    );

    fireEvent.change(screen.getByLabelText(/tenant id/i), {
      target: { value: TEST_TENANT_ID },
    });
    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: 'admin@acme.io' },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: 'admin-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    await screen.findByText('admin@acme.io · ADMIN');
    expect(screen.getByRole('tab', { name: /secrets & api keys/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /rate limits & quotas/i })).toBeInTheDocument();
  });
});
