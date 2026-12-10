import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { JwtClaims, Role } from '../api/types';
import { TopNav } from '../components/TopNav';

const TEST_TENANT_ID = '11111111-2222-3333-4444-555555555555';

function setWindowScrollY(value: number): void {
  Object.defineProperty(window, 'scrollY', {
    value,
    writable: true,
    configurable: true,
  });
}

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

function extractPathname(input: RequestInfo | URL): string {
  const raw =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.pathname
        : input.url;
  return new URL(raw, 'http://localhost').pathname;
}

interface ConsoleFetchController {
  fetchMock: ReturnType<typeof vi.fn>;
  setToken: (nextToken: string) => void;
}

function createConsoleFetchMock(initialToken: string): ConsoleFetchController {
  let currentToken = initialToken;

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const pathname = extractPathname(input);

    if (pathname === '/admin/auth/login') {
      return jsonResponse({
        token: currentToken,
        token_type: 'Bearer',
      });
    }
    if (pathname === '/admin/telemetry/overview') {
      return jsonResponse({
        requests_per_minute: 120,
        requests_total: 4200,
        rate_limit_latency_ms: { p50: 1, p95: 3 },
        quota: { limit: 10000, remaining: 8500 },
        rate_limit: { rejected: 2, hit_rate_bps: 48 },
        redis: { mode: 'redis', healthy: true },
      });
    }
    if (pathname === '/healthz') {
      return jsonResponse({
        status: 'UP',
        postgres: 'UP',
        redis: 'NOT_CONFIGURED',
      });
    }
    if (pathname === '/admin/billing/ledger') {
      return jsonResponse({ entries: [] });
    }
    if (pathname === '/admin/billing/invoices') {
      return jsonResponse({ invoices: [] });
    }
    if (pathname === '/admin/webhooks/endpoints') {
      return jsonResponse({ endpoints: [] });
    }
    if (pathname === '/admin/webhooks/dlq') {
      return jsonResponse({ entries: [] });
    }
    if (pathname === '/admin/usage/events') {
      return jsonResponse({ events: [] });
    }
    if (pathname === '/admin/usage/rollups') {
      return jsonResponse({ rollups: [] });
    }

    return jsonResponse(
      {
        error: {
          code: 'NOT_FOUND',
          message: `Unhandled test endpoint: ${pathname}`,
          request_id: 'req-test-404',
        },
      },
      404,
    );
  });

  return {
    fetchMock,
    setToken: (nextToken: string) => {
      currentToken = nextToken;
    },
  };
}

async function signInViaForm(
  email: string,
  role: Role,
  tenantId = TEST_TENANT_ID,
): Promise<{
  token: string;
  fetchMock: ReturnType<typeof vi.fn>;
  setToken: (nextToken: string) => void;
}> {
  const token = createTestJwt({ sub: email, tenant_id: tenantId, role });
  const { fetchMock, setToken } = createConsoleFetchMock(token);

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

  return { token, fetchMock, setToken };
}

describe('F1-T1 Operator Console Shell & Navigation', () => {
  beforeEach(() => {
    window.location.hash = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
    setWindowScrollY(0);
  });

  afterEach(() => {
    setWindowScrollY(0);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders ergonomic login form autocomplete attributes, sentence-case labels without uppercase, and inline ErrorEnvelope with code and request_id', async () => {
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

    const tenantLabel = screen.getByText('Tenant ID');
    const emailLabel = screen.getByText('Email');
    const passwordLabel = screen.getByText('Password');
    expect(tenantLabel.tagName).toBe('LABEL');
    expect(emailLabel.tagName).toBe('LABEL');
    expect(passwordLabel.tagName).toBe('LABEL');
    expect(tenantLabel).not.toHaveClass('uppercase');
    expect(emailLabel).not.toHaveClass('uppercase');
    expect(passwordLabel).not.toHaveClass('uppercase');

    const tenantInput = screen.getByLabelText('Tenant ID');
    const emailInput = screen.getByLabelText('Email');
    const passwordInput = screen.getByLabelText('Password');

    expect(tenantInput).toHaveAttribute('autocomplete', 'organization');
    expect(emailInput).toHaveAttribute('autocomplete', 'username');
    expect(passwordInput).toHaveAttribute('autocomplete', 'current-password');
    expect(container.querySelectorAll('svg').length).toBeGreaterThan(0);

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

  it('navigates across all 5 views, syncs URL hash, toggles Inspect Data Scope drawer on Settings, and never renders JWT or key prefixes', async () => {
    const { token } = await signInViaForm('owner@acme.io', 'OWNER');

    await screen.findByText('Redis Lua live');
    await screen.findByText('Postgres UP');

    expect(window.location.hash).toBe('#/overview');
    expect(screen.getByRole('heading', { name: 'Overview & Telemetry' })).toBeInTheDocument();
    expect(screen.getByText('11111111')).toBeInTheDocument();

    const bodyText = document.body.textContent ?? '';
    expect(bodyText).toContain('owner@acme.io · OWNER');
    expect(bodyText).not.toContain(token);
    expect(bodyText).not.toContain('tp_live_');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem('tenantpulse.session')).toBe(token);

    const utcElement = screen.getByLabelText('UTC clock');
    expect(utcElement.textContent).toMatch(/^\d{2}:\d{2}:\d{2} UTC$/);

    // Switch through Usage, Billing, Webhooks, Settings and verify URL hash updates + scope drawers
    fireEvent.click(screen.getByRole('button', { name: 'Usage' }));
    expect(window.location.hash).toBe('#/usage');
    expect(screen.getByRole('heading', { name: 'Usage & Events' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Apply' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Billing' }));
    expect(window.location.hash).toBe('#/billing');
    expect(screen.getByRole('heading', { name: 'Billing & Ledger' })).toBeInTheDocument();
    await screen.findByText(/no invoice snapshots yet/i);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Refresh' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Webhooks' }));
    expect(window.location.hash).toBe('#/webhooks');
    expect(screen.getByRole('heading', { name: 'Webhooks & DLQ' })).toBeInTheDocument();
    await screen.findByText(/outbox delivery attempt logs are not exposed by v0\.1\.0 api/i);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Refresh' })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(window.location.hash).toBe('#/settings');
    expect(screen.getByRole('heading', { name: 'Settings & Secrets' })).toBeInTheDocument();
    const settingsDrawerToggle = screen.getByRole('button', { name: /inspect data scope/i });
    expect(settingsDrawerToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(settingsDrawerToggle);
    expect(settingsDrawerToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('DELETE /admin/settings/api-keys')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /hide data scope/i }));
    expect(screen.queryByText(/authoritative control-plane endpoints/i)).toBeNull();

    // External hashchange updates active view
    act(() => {
      window.location.hash = '#/billing';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('heading', { name: 'Billing & Ledger' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Refresh' })).not.toBeDisabled();
    });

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

    expect(container.querySelectorAll('svg').length).toBeGreaterThan(0);
    expect(screen.getByTestId('liquid-droplet-slider')).toBeInTheDocument();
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
    await screen.findByText('Redis Lua live');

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
    await screen.findByText('Redis Lua live');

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
    first.setToken(adminToken);

    fireEvent.change(screen.getByLabelText('Tenant ID'), {
      target: { value: TEST_TENANT_ID },
    });
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'admin@acme.io' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'admin-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    await screen.findByText('admin@acme.io · ADMIN');
    expect(screen.getByRole('tab', { name: /secrets & api keys/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /rate limits & quotas/i })).toBeInTheDocument();
  });

  it('collapses into the static left logo on downward scroll, blooms on hover, keeps collapsing after tab clicks, and restores on scroll up', async () => {
    vi.useFakeTimers();
    setWindowScrollY(0);

    const claims: JwtClaims = {
      sub: 'owner@acme.io',
      tenant_id: TEST_TENANT_ID,
      role: 'OWNER',
      iat: 100,
      exp: 9999999999,
    };

    const onSelectView = vi.fn();
    const { rerender } = render(
      <TopNav
        activeView="overview"
        onSelectView={onSelectView}
        claims={claims}
        onLogout={vi.fn()}
      />,
    );

    const header = screen.getByRole('banner');
    const nav = screen.getByRole('navigation', { name: 'Primary navigation' });
    const logoTrigger = screen.getByTestId('topnav-logo-trigger');
    const expandable = screen.getByTestId('topnav-expandable');

    expect(header).toHaveAttribute('data-collapsed', 'false');
    expect(nav).toHaveAttribute('data-collapsed', 'false');
    expect(logoTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(expandable).toHaveAttribute('aria-hidden', 'false');

    // Scroll down past collapse threshold and down delta
    act(() => {
      setWindowScrollY(120);
      fireEvent.scroll(window);
      setWindowScrollY(160);
      fireEvent.scroll(window);
    });

    expect(header).toHaveAttribute('data-collapsed', 'true');
    expect(nav).toHaveAttribute('data-collapsed', 'true');
    expect(logoTrigger).toHaveAttribute('aria-expanded', 'false');
    expect(expandable).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button', { name: /sign out/i })).toBeNull();

    // Hovering the static left logo bar blooms the full 5-tab bar back out
    fireEvent.mouseEnter(nav);
    expect(header).toHaveAttribute('data-collapsed', 'false');
    expect(expandable).toHaveAttribute('aria-hidden', 'false');
    for (const label of ['Overview', 'Usage', 'Billing', 'Webhooks', 'Settings']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: /sign out/i })).toBeInTheDocument();

    // Clicking a tab with pointer + focus must NOT lock focusWithin open after changing pages
    const billingBtn = screen.getByRole('button', { name: 'Billing' });
    fireEvent.pointerDown(billingBtn);
    fireEvent.focus(billingBtn);
    fireEvent.click(billingBtn);
    expect(onSelectView).toHaveBeenCalledWith('billing');

    rerender(
      <TopNav
        activeView="billing"
        onSelectView={onSelectView}
        claims={claims}
        onLogout={vi.fn()}
      />,
    );

    // Leaving re-collapses quickly (>20ms debounce) while still scrolled down on the new page
    fireEvent.mouseLeave(nav);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(header).toHaveAttribute('data-collapsed', 'false');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(header).toHaveAttribute('data-collapsed', 'true');
    expect(expandable).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button', { name: /sign out/i })).toBeNull();

    // Scrolling back to top restores full expanded navbar automatically
    act(() => {
      setWindowScrollY(0);
      fireEvent.scroll(window);
    });
    expect(header).toHaveAttribute('data-collapsed', 'false');
    expect(expandable).toHaveAttribute('aria-hidden', 'false');
    for (const label of ['Overview', 'Usage', 'Billing', 'Webhooks', 'Settings']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: /sign out/i })).toBeInTheDocument();
  });
});
