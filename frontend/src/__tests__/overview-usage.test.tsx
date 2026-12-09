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

function createTestJwt(role: Role, email = 'ops@acme.io'): string {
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

async function loginWithFetch(
  role: Role,
  email: string,
  fetchMock: ReturnType<typeof vi.fn>,
): Promise<void> {
  render(<App fetchImpl={fetchMock as unknown as typeof fetch} />);
  fireEvent.change(screen.getByLabelText(/tenant id/i), {
    target: { value: TEST_TENANT_ID },
  });
  fireEvent.change(screen.getByLabelText(/email/i), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText(/password/i), {
    target: { value: 'secret-pass' },
  });
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
  await screen.findByText(`${email} · ${role}`);
}

describe('F1-T2 OverviewView & UsageView', () => {
  beforeEach(() => {
    window.location.hash = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders populated telemetry, Redis Lua live, Postgres UP, BigInt ledger & webhook counts, and OWNER invoice generation', async () => {
    const token = createTestJwt('OWNER', 'owner@acme.io');
    let ledgerCalls = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/telemetry/overview') {
        return jsonResponse({
          requests_per_minute: 12450,
          requests_total: 980123,
          rate_limit_latency_ms: { p50: 1, p95: 3 },
          quota: { limit: 1000000, remaining: 579000 },
          rate_limit: { rejected: 42, hit_rate_bps: 250 },
          redis: { mode: 'redis', healthy: true },
        });
      }
      if (url === '/healthz') {
        return jsonResponse({
          status: 'UP',
          postgres: 'UP',
          redis: 'NOT_CONFIGURED',
        });
      }
      if (url === '/admin/billing/ledger') {
        ledgerCalls += 1;
        if (ledgerCalls === 1) {
          return jsonResponse({ entries: [] });
        }
        return jsonResponse({
          entries: [
            {
              entry_id: 'je-1',
              entry_type: 'invoice.generated',
              occurred_at: '2026-12-09T12:00:00Z',
              account_code: 'ACCOUNTS_RECEIVABLE',
              debit_minor: 125000,
              credit_minor: 0,
            },
            {
              entry_id: 'je-1',
              entry_type: 'invoice.generated',
              occurred_at: '2026-12-09T12:00:00Z',
              account_code: 'USAGE_REVENUE',
              debit_minor: 0,
              credit_minor: 125000,
            },
          ],
        });
      }
      if (url === '/admin/webhooks/endpoints') {
        return jsonResponse({
          endpoints: [
            { id: 'ep-1', url: 'https://hooks.acme.io/a', active: true, createdAt: '2026-12-01T00:00:00Z' },
            { id: 'ep-2', url: 'https://hooks.acme.io/b', active: false, createdAt: '2026-12-02T00:00:00Z' },
            { id: 'ep-3', url: 'https://hooks.acme.io/c', active: true, createdAt: '2026-12-03T00:00:00Z' },
          ],
        });
      }
      if (url === '/admin/webhooks/dlq') {
        return jsonResponse({
          entries: [
            {
              id: 'dlq-1',
              outboxEventId: 'ob-1',
              endpointId: 'ep-1',
              payloadJson: { event: 'invoice.generated' },
              lastHttpStatus: 500,
              responseSnippet: 'err',
              lastError: 'HTTP 500',
              status: 'PENDING',
              failedAt: '2026-12-09T10:00:00Z',
            },
            {
              id: 'dlq-2',
              outboxEventId: 'ob-2',
              endpointId: 'ep-1',
              payloadJson: { event: 'quota.exceeded' },
              lastHttpStatus: 502,
              responseSnippet: 'bad gateway',
              lastError: 'HTTP 502',
              status: 'REPLAYED',
              failedAt: '2026-12-08T10:00:00Z',
            },
          ],
        });
      }
      if (url === '/admin/billing/invoices/generate' && init?.method === 'POST') {
        return jsonResponse(
          {
            id: 'inv-2026-12',
            totalMinor: 125000,
            snapshot: {
              tenant_id: TEST_TENANT_ID,
              period: '2026-12',
              period_start: '2026-12-01T00:00:00Z',
              period_end: '2027-01-01T00:00:00Z',
              currency_code: 'USD',
              usage_quantity: 421000,
              model: 'TIERED',
              pricing_config: {},
              base_minor: 50000,
              usage_minor: 75000,
              total_minor: 125000,
            },
          },
          201,
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await loginWithFetch('OWNER', 'owner@acme.io', fetchMock);

    await screen.findByText('Redis Lua live');
    expect(screen.getByText('Postgres UP')).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toContain('NOT_CONFIGURED');
    expect(document.body.textContent ?? '').not.toContain('Outbox idle');
    expect(screen.queryByRole('status', { name: /redis degraded mode warning/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /ingest test batch/i })).toBeNull();

    expect(screen.getByText('12,450')).toBeInTheDocument();
    expect(screen.getByText(/Total: 980,123 requests/)).toBeInTheDocument();
    expect(screen.getByText('p50').parentElement).toHaveTextContent('1 ms');
    expect(screen.getByText('p95').parentElement).toHaveTextContent('3 ms');
    expect(screen.getByText('2.50%')).toBeInTheDocument();
    expect(screen.getByText('42 429s rejected')).toBeInTheDocument();
    expect(screen.getByText('42.1%')).toBeInTheDocument();
    expect(screen.getByText('421,000 / 1,000,000 requests')).toBeInTheDocument();
    expect(screen.getByText(/Resets in \d+ days? \(UTC\)/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: /monthly quota utilization/i })).toHaveAttribute(
      'aria-valuenow',
      '42',
    );

    expect(screen.getByText('No entries yet')).toBeInTheDocument();
    expect(screen.getByText('2 active endpoints · 1 pending DLQ')).toBeInTheDocument();

    const generateButton = screen.getByRole('button', { name: /generate invoice/i });
    fireEvent.click(generateButton);

    await screen.findByText('Invoice generated');
    expect(screen.getByText('inv-2026-12')).toBeInTheDocument();
    expect(screen.getByText('USD 1,250.00')).toBeInTheDocument();
    await screen.findByText('Balanced (1 entries · 2 lines)');

    fireEvent.click(screen.getByRole('button', { name: /inspect ledger totals/i }));
    expect(screen.getAllByText('125,000')).toHaveLength(2);
  });

  it('renders cold-start quota, degraded-local banner, imbalanced ledger, and 409 INVOICE_EXISTS error for ADMIN', async () => {
    const token = createTestJwt('ADMIN', 'admin@acme.io');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/telemetry/overview') {
        return jsonResponse({
          requests_per_minute: 0,
          requests_total: 0,
          rate_limit_latency_ms: { p50: 0, p95: 0 },
          quota: { limit: 0, remaining: 0 },
          rate_limit: { rejected: 0, hit_rate_bps: 0 },
          redis: { mode: 'degraded-local', healthy: false },
        });
      }
      if (url === '/healthz') {
        return jsonResponse({
          status: 'DOWN',
          postgres: 'DOWN',
          redis: 'NOT_CONFIGURED',
        });
      }
      if (url === '/admin/billing/ledger') {
        return jsonResponse({
          entries: [
            {
              entry_id: 'je-bad',
              entry_type: 'manual',
              occurred_at: '2026-12-09T12:00:00Z',
              account_code: 'ACCOUNTS_RECEIVABLE',
              debit_minor: 500,
              credit_minor: 0,
            },
            {
              entry_id: 'je-bad',
              entry_type: 'manual',
              occurred_at: '2026-12-09T12:00:00Z',
              account_code: 'USAGE_REVENUE',
              debit_minor: 0,
              credit_minor: 300,
            },
          ],
        });
      }
      if (url === '/admin/webhooks/endpoints') {
        return jsonResponse({ endpoints: [] });
      }
      if (url === '/admin/webhooks/dlq') {
        return jsonResponse({ entries: [] });
      }
      if (url === '/admin/billing/invoices/generate') {
        return jsonResponse(
          {
            error: {
              code: 'INVOICE_EXISTS',
              message: 'An invoice already exists for this period',
              request_id: 'req-inv-409-dup',
            },
          },
          409,
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await loginWithFetch('ADMIN', 'admin@acme.io', fetchMock);

    await screen.findByText('Degraded local fallback');
    expect(
      screen.getByRole('status', { name: /redis degraded mode warning/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('Postgres DOWN')).toBeInTheDocument();
    expect(screen.getByText('0 / 0 (awaiting /v1 traffic)')).toBeInTheDocument();
    expect(screen.getByText('0.0%')).toBeInTheDocument();
    expect(screen.queryByText(/Resets in/)).toBeNull();
    expect(screen.getByText('Imbalance detected')).toBeInTheDocument();
    expect(screen.getByText('0 active endpoints · 0 pending DLQ')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /generate invoice/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('INVOICE_EXISTS');
    expect(alert).toHaveTextContent('An invoice already exists for this period');
    expect(alert).toHaveTextContent('request_id: req-inv-409-dup');
  });

  it('omits Generate invoice CTA for VIEWER and survives partial API failures cleanly', async () => {
    const token = createTestJwt('VIEWER', 'viewer@acme.io');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/telemetry/overview') {
        return jsonResponse({
          requests_per_minute: 75,
          requests_total: 400,
          rate_limit_latency_ms: { p50: 1, p95: 2 },
          quota: { limit: 1000, remaining: 900 },
          rate_limit: { rejected: 0, hit_rate_bps: 0 },
          redis: { mode: 'redis', healthy: true },
        });
      }
      if (url === '/healthz') {
        return jsonResponse({ status: 'UP', postgres: 'UP', redis: 'NOT_CONFIGURED' });
      }
      if (url === '/admin/billing/ledger') {
        return jsonResponse(
          {
            error: {
              code: 'LEDGER_UNAVAILABLE',
              message: 'Ledger query failed',
              request_id: 'req-ledger-500',
            },
          },
          500,
        );
      }
      if (url === '/admin/webhooks/endpoints') {
        return jsonResponse({ endpoints: [] });
      }
      if (url === '/admin/webhooks/dlq') {
        return jsonResponse({ entries: [] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await loginWithFetch('VIEWER', 'viewer@acme.io', fetchMock);

    await screen.findByText('Redis Lua live');
    expect(screen.queryByRole('button', { name: /generate invoice/i })).toBeNull();
    expect(screen.getByText('100 / 1,000 requests')).toBeInTheDocument();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('LEDGER_UNAVAILABLE');
    expect(alert).toHaveTextContent('request_id: req-ledger-500');
  });

  it('filters UsageView events/rollups, toggles Hourly/Daily granularity, validates UTC bounds, and expands event details', async () => {
    const token = createTestJwt('OWNER', 'owner@acme.io');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/telemetry/overview') {
        return jsonResponse({
          requests_per_minute: 10,
          requests_total: 100,
          rate_limit_latency_ms: { p50: 1, p95: 2 },
          quota: { limit: 1000, remaining: 900 },
          rate_limit: { rejected: 0, hit_rate_bps: 0 },
          redis: { mode: 'redis', healthy: true },
        });
      }
      if (url === '/healthz') {
        return jsonResponse({ status: 'UP', postgres: 'UP', redis: 'NOT_CONFIGURED' });
      }
      if (url === '/admin/billing/ledger') {
        return jsonResponse({ entries: [] });
      }
      if (url === '/admin/webhooks/endpoints') {
        return jsonResponse({ endpoints: [] });
      }
      if (url === '/admin/webhooks/dlq') {
        return jsonResponse({ entries: [] });
      }
      if (url.startsWith('/admin/usage/events')) {
        return jsonResponse({
          events: [
            {
              id: 'evt-uuid-1',
              metric_name: 'api.requests',
              quantity: 500,
              occurred_at: '2026-12-09T10:15:30Z',
              metadata: '{"region":"us-east","tier":"pro"}',
              created_at: '2026-12-09T10:15:35Z',
            },
          ],
        });
      }
      if (url.startsWith('/admin/usage/rollups')) {
        if (url.includes('granularity=day')) {
          return jsonResponse({
            rollups: [
              {
                metric_name: 'api.requests',
                bucket: '2026-12-09T00:00:00Z',
                total_quantity: 2500,
              },
            ],
          });
        }
        return jsonResponse({
          rollups: [
            {
              metric_name: 'api.requests',
              bucket: '2026-12-09T10:00:00Z',
              total_quantity: 1500,
            },
            {
              metric_name: 'api.requests',
              bucket: '2026-12-09T09:00:00Z',
              total_quantity: 500,
            },
          ],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await loginWithFetch('OWNER', 'owner@acme.io', fetchMock);

    fireEvent.click(screen.getByRole('button', { name: 'Usage' }));
    expect(window.location.hash).toBe('#/usage');

    await screen.findByText('Visible total: 2,000');
    expect(
      screen.getByText(
        'Deduplication ratio: Not exposed by v0.1.0 API (duplicate drops are returned per POST /v1/events batch as { accepted, duplicates })',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('1,500')).toBeInTheDocument();
    expect(screen.getByText('Aggregated Rollup Summary (Hourly)')).toBeInTheDocument();

    // Progressive disclosure on Raw Event Feed row
    expect(screen.queryByText('evt-uuid-1')).toBeNull();
    const detailsButton = screen.getByRole('button', { name: 'Details' });
    expect(detailsButton).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(detailsButton);
    expect(detailsButton).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('evt-uuid-1')).toBeInTheDocument();
    expect(screen.getByText('2026-12-09T10:15:35Z')).toBeInTheDocument();
    expect(screen.getByText(/"region": "us-east"/)).toBeInTheDocument();
    expect(screen.getByText(/idempotency_key is omitted/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('evt-uuid-1')).toBeNull();

    // Row click also expands progressive disclosure
    fireEvent.click(screen.getByText('2026-12-09T10:15:30Z'));
    expect(screen.getByText('evt-uuid-1')).toBeInTheDocument();

    // Toggle Daily granularity pill
    fireEvent.click(screen.getByRole('button', { name: 'Daily' }));
    await screen.findByText('Aggregated Rollup Summary (Daily)');
    expect(screen.getByText('Visible total: 2,500')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([calledUrl]) =>
        String(calledUrl).includes('/admin/usage/rollups?granularity=day&limit=100'),
      ),
    ).toBe(true);

    // Invalid UTC bound shows inline ErrorEnvelope-style alert without querying backend
    const callCountBeforeInvalid = fetchMock.mock.calls.length;
    fireEvent.change(screen.getByLabelText('From (UTC)'), {
      target: { value: 'not-a-timestamp' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const invalidAlert = await screen.findByRole('alert');
    expect(invalidAlert).toHaveTextContent('INVALID_USAGE_FILTER');
    expect(fetchMock.mock.calls.length).toBe(callCountBeforeInvalid);

    // Valid filters & limit apply cleanly
    fireEvent.change(screen.getByLabelText('Metric name'), {
      target: { value: 'tokens.in' },
    });
    fireEvent.change(screen.getByLabelText('From (UTC)'), {
      target: { value: '2026-12-01T00:00' },
    });
    fireEvent.change(screen.getByLabelText('To (UTC)'), {
      target: { value: '2026-12-02T00:00:00Z' },
    });
    fireEvent.change(screen.getByLabelText('Row limit'), {
      target: { value: '250' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      const urls = fetchMock.mock.calls.map(([u]) => String(u));
      expect(
        urls.some(
          (u) =>
            u.startsWith('/admin/usage/events?') &&
            u.includes('metric_name=tokens.in') &&
            u.includes('from=2026-12-01T00%3A00%3A00.000Z') &&
            u.includes('to=2026-12-02T00%3A00%3A00.000Z') &&
            u.includes('limit=250'),
        ),
      ).toBe(true);
      expect(
        urls.some(
          (u) =>
            u.startsWith('/admin/usage/rollups?') &&
            u.includes('granularity=day') &&
            u.includes('metric_name=tokens.in') &&
            u.includes('limit=250'),
        ),
      ).toBe(true);
    });

    // Reset restores defaults and reloads hourly limit=100
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await screen.findByText('Aggregated Rollup Summary (Hourly)');
    expect(screen.getByLabelText('Metric name')).toHaveValue('');
    expect(screen.getByLabelText('Row limit')).toHaveValue('100');
  });
});
