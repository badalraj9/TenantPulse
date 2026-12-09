import type {
  AccountResponse,
  DlqEntry,
  InvoiceResponse,
  JwtClaims,
  LedgerRow,
  UsageEventItem,
  UsageRollupItem,
  WebhookEndpoint,
} from '../api/types';

const PREVIEW_TENANT_ID = 'a4f9c210-7b3d-4e8a-9c12-6f5d8e2a1b44';

function toBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function createPreviewToken(): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: JwtClaims = {
    sub: 'operator@tenantpulse.io',
    tenant_id: PREVIEW_TENANT_ID,
    role: 'OWNER',
    iat: nowSec - 60,
    exp: nowSec + 86400,
  };
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = toBase64Url(JSON.stringify(claims));
  return `${header}.${payload}.preview-signature`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function isAutostartPreviewEnabled(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('autostart') === '1';
}

export function createPreviewFetch(): typeof fetch {
  const token = createPreviewToken();

  let invoices: InvoiceResponse[] = [
    {
      id: 'inv-2026-11-94c1',
      totalMinor: 284500,
      snapshot: {
        tenant_id: PREVIEW_TENANT_ID,
        period: '2026-11',
        period_start: '2026-11-01T00:00:00Z',
        period_end: '2026-12-01T00:00:00Z',
        currency_code: 'USD',
        usage_quantity: 1420500,
        model: 'GRADUATED',
        pricing_config: {
          included_units: 500000,
          brackets: [
            { up_to: 1000000, unit_minor: 15 },
            { up_to: null, unit_minor: 10 },
          ],
        },
        base_minor: 99000,
        usage_minor: 185500,
        total_minor: 284500,
      },
    },
    {
      id: 'inv-2026-10-41a8',
      totalMinor: 196200,
      snapshot: {
        tenant_id: PREVIEW_TENANT_ID,
        period: '2026-10',
        period_start: '2026-10-01T00:00:00Z',
        period_end: '2026-11-01T00:00:00Z',
        currency_code: 'USD',
        usage_quantity: 948200,
        model: 'GRADUATED',
        pricing_config: {
          included_units: 500000,
          brackets: [
            { up_to: 1000000, unit_minor: 15 },
            { up_to: null, unit_minor: 10 },
          ],
        },
        base_minor: 99000,
        usage_minor: 97200,
        total_minor: 196200,
      },
    },
  ];

  let ledgerEntries: LedgerRow[] = [
    {
      entry_id: 'je-2026-11-001',
      entry_type: 'invoice.generated',
      occurred_at: '2026-12-01T00:00:05Z',
      account_code: 'ACCOUNTS_RECEIVABLE',
      debit_minor: 284500,
      credit_minor: 0,
    },
    {
      entry_id: 'je-2026-11-001',
      entry_type: 'invoice.generated',
      occurred_at: '2026-12-01T00:00:05Z',
      account_code: 'USAGE_REVENUE',
      debit_minor: 0,
      credit_minor: 284500,
    },
    {
      entry_id: 'je-2026-10-001',
      entry_type: 'invoice.generated',
      occurred_at: '2026-11-01T00:00:03Z',
      account_code: 'ACCOUNTS_RECEIVABLE',
      debit_minor: 196200,
      credit_minor: 0,
    },
    {
      entry_id: 'je-2026-10-001',
      entry_type: 'invoice.generated',
      occurred_at: '2026-11-01T00:00:03Z',
      account_code: 'USAGE_REVENUE',
      debit_minor: 0,
      credit_minor: 196200,
    },
  ];

  let endpoints: WebhookEndpoint[] = [
    {
      id: 'ep-7a91c4d2-11aa-4b2c-8e33-9012f4a80001',
      url: 'https://hooks.northstar-fin.io/v1/tenantpulse',
      active: true,
      createdAt: '2026-11-12T08:14:22Z',
    },
    {
      id: 'ep-3c42b8e1-22bb-4c3d-9f44-8123a5b90002',
      url: 'https://billing-sync.northstar-fin.io/webhooks',
      active: true,
      createdAt: '2026-11-28T16:40:10Z',
    },
    {
      id: 'ep-9f18a0c5-33cc-4d4e-af55-7234b6ca0003',
      url: 'https://staging-sink.northstar-fin.io/events',
      active: false,
      createdAt: '2026-10-19T11:05:44Z',
    },
  ];

  let dlqEntries: DlqEntry[] = [
    {
      id: 'dlq-8841f0a2-55ee-41a9-8d12-4420cc001122',
      outboxEventId: 'outbox-9910a441-bc11',
      endpointId: endpoints[0]!.id,
      payloadJson: {
        event: 'invoice.generated',
        invoice_id: 'inv-2026-11-94c1',
        total_minor: 284500,
        currency: 'USD',
      },
      lastHttpStatus: 502,
      responseSnippet: '{"error":"upstream gateway timeout after 5000ms"}',
      lastError: 'HTTP 502 Bad Gateway',
      status: 'PENDING',
      failedAt: '2026-12-09T11:18:42Z',
    },
    {
      id: 'dlq-4120c9b7-66ff-42b8-9e23-5531dd003344',
      outboxEventId: 'outbox-7742e218-de22',
      endpointId: endpoints[1]!.id,
      payloadJson: {
        event: 'quota.threshold_reached',
        threshold_pct: 80,
        remaining: 412000,
      },
      lastHttpStatus: 504,
      responseSnippet: '504 Gateway Time-out',
      lastError: 'Connection read timed out',
      status: 'REPLAYED',
      failedAt: '2026-12-08T19:45:11Z',
    },
  ];

  const events: UsageEventItem[] = [
    {
      id: 'evt-901a-44c1-81a2',
      metric_name: 'api.requests',
      quantity: 1250,
      occurred_at: '2026-12-09T11:32:10Z',
      metadata: '{"region":"us-east-1","route":"/v1/payments/authorize","tier":"enterprise"}',
      created_at: '2026-12-09T11:32:11Z',
    },
    {
      id: 'evt-901a-44c1-81a3',
      metric_name: 'tokens.processed',
      quantity: 48200,
      occurred_at: '2026-12-09T11:28:45Z',
      metadata: '{"region":"eu-central-1","model":"embed-v3","batch_size":64}',
      created_at: '2026-12-09T11:28:46Z',
    },
    {
      id: 'evt-901a-44c1-81a4',
      metric_name: 'api.requests',
      quantity: 890,
      occurred_at: '2026-12-09T11:15:02Z',
      metadata: '{"region":"us-west-2","route":"/v1/ledger/entries","tier":"enterprise"}',
      created_at: '2026-12-09T11:15:03Z',
    },
    {
      id: 'evt-901a-44c1-81a5',
      metric_name: 'webhooks.dispatched',
      quantity: 340,
      occurred_at: '2026-12-09T10:54:18Z',
      metadata: '{"region":"us-east-1","hmac":"sha256","retries":0}',
      created_at: '2026-12-09T10:54:19Z',
    },
  ];

  const hourlyRollups: UsageRollupItem[] = [
    { metric_name: 'api.requests', bucket: '2026-12-09T11:00:00Z', total_quantity: 142840 },
    { metric_name: 'tokens.processed', bucket: '2026-12-09T11:00:00Z', total_quantity: 894120 },
    { metric_name: 'api.requests', bucket: '2026-12-09T10:00:00Z', total_quantity: 138450 },
    { metric_name: 'webhooks.dispatched', bucket: '2026-12-09T10:00:00Z', total_quantity: 12480 },
  ];

  const dailyRollups: UsageRollupItem[] = [
    { metric_name: 'api.requests', bucket: '2026-12-09T00:00:00Z', total_quantity: 1584200 },
    { metric_name: 'tokens.processed', bucket: '2026-12-09T00:00:00Z', total_quantity: 9412600 },
    { metric_name: 'api.requests', bucket: '2026-12-08T00:00:00Z', total_quantity: 1492100 },
  ];

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl, 'http://localhost');
    const path = parsed.pathname;
    const method = (init?.method ?? 'GET').toUpperCase();

    if (path === '/admin/auth/login' && method === 'POST') {
      return jsonResponse({ token, token_type: 'Bearer' });
    }

    if (path === '/healthz') {
      return jsonResponse({ status: 'UP', postgres: 'UP', redis: 'UP' });
    }

    if (path === '/admin/telemetry/overview') {
      return jsonResponse({
        requests_per_minute: 14820,
        requests_total: 2489120,
        rate_limit_latency_ms: { p50: 1, p95: 2 },
        quota: { limit: 2500000, remaining: 915800 },
        rate_limit: { rejected: 64, hit_rate_bps: 142 },
        redis: { mode: 'redis', healthy: true },
      });
    }

    if (path === '/admin/usage/events') {
      const metric = parsed.searchParams.get('metric_name')?.trim().toLowerCase();
      const filtered = metric
        ? events.filter((e) => e.metric_name.toLowerCase().includes(metric))
        : events;
      return jsonResponse({ events: filtered });
    }

    if (path === '/admin/usage/rollups') {
      const gran = parsed.searchParams.get('granularity') ?? 'hour';
      const metric = parsed.searchParams.get('metric_name')?.trim().toLowerCase();
      const base = gran === 'day' ? dailyRollups : hourlyRollups;
      const filtered = metric
        ? base.filter((r) => r.metric_name.toLowerCase().includes(metric))
        : base;
      return jsonResponse({ rollups: filtered });
    }

    if (path === '/admin/billing/invoices' && method === 'GET') {
      return jsonResponse({ invoices });
    }

    if (path === '/admin/billing/invoices/generate' && method === 'POST') {
      const body = init?.body ? (JSON.parse(String(init.body)) as { period?: string }) : {};
      const period = body.period?.trim() || '2026-12';
      const created: InvoiceResponse = {
        id: `inv-${period}-${Math.floor(1000 + Math.random() * 8999)}`,
        totalMinor: 312400,
        snapshot: {
          tenant_id: PREVIEW_TENANT_ID,
          period,
          period_start: `${period}-01T00:00:00Z`,
          period_end: `${period}-28T23:59:59Z`,
          currency_code: 'USD',
          usage_quantity: 1584200,
          model: 'GRADUATED',
          pricing_config: {
            included_units: 500000,
            brackets: [
              { up_to: 1000000, unit_minor: 15 },
              { up_to: null, unit_minor: 10 },
            ],
          },
          base_minor: 99000,
          usage_minor: 213400,
          total_minor: 312400,
        },
      };
      invoices = [created, ...invoices];
      const entryId = `je-${period}-${Date.now().toString().slice(-4)}`;
      ledgerEntries = [
        {
          entry_id: entryId,
          entry_type: 'invoice.generated',
          occurred_at: new Date().toISOString(),
          account_code: 'ACCOUNTS_RECEIVABLE',
          debit_minor: 312400,
          credit_minor: 0,
        },
        {
          entry_id: entryId,
          entry_type: 'invoice.generated',
          occurred_at: new Date().toISOString(),
          account_code: 'USAGE_REVENUE',
          debit_minor: 0,
          credit_minor: 312400,
        },
        ...ledgerEntries,
      ];
      return jsonResponse(created, 201);
    }

    if (path.startsWith('/admin/billing/invoices/') && path.endsWith('/pdf')) {
      return new Response(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]), {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      });
    }

    if (path === '/admin/billing/ledger') {
      return jsonResponse({ entries: ledgerEntries });
    }

    if (path === '/admin/billing/accounts' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        code: string;
        name: string;
        account_type: AccountResponse['accountType'];
      };
      const created: AccountResponse = {
        id: `acc-${Date.now().toString().slice(-6)}`,
        code: body.code,
        name: body.name,
        accountType: body.account_type,
      };
      return jsonResponse(created, 201);
    }

    if (path === '/admin/webhooks/endpoints' && method === 'GET') {
      return jsonResponse({ endpoints });
    }

    if (path === '/admin/webhooks/endpoints' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { url: string; active?: boolean };
      const created: WebhookEndpoint = {
        id: `ep-${Date.now().toString(16)}-preview`,
        url: body.url,
        active: body.active ?? true,
        createdAt: new Date().toISOString(),
      };
      endpoints = [created, ...endpoints];
      return jsonResponse(created, 201);
    }

    if (path.startsWith('/admin/webhooks/endpoints/') && method === 'PUT') {
      const id = decodeURIComponent(path.split('/').pop() ?? '');
      const body = JSON.parse(String(init?.body ?? '{}')) as { url: string; active?: boolean };
      endpoints = endpoints.map((ep) =>
        ep.id === id ? { ...ep, url: body.url, active: body.active ?? ep.active } : ep,
      );
      const updated = endpoints.find((ep) => ep.id === id);
      return updated ? jsonResponse(updated) : jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not found', request_id: 'prev-404' } }, 404);
    }

    if (path.startsWith('/admin/webhooks/endpoints/') && method === 'DELETE') {
      const id = decodeURIComponent(path.split('/').pop() ?? '');
      endpoints = endpoints.filter((ep) => ep.id !== id);
      return new Response(null, { status: 204 });
    }

    if (path === '/admin/webhooks/dlq' && method === 'GET') {
      return jsonResponse({ entries: dlqEntries });
    }

    if (path.startsWith('/admin/webhooks/dlq/') && path.endsWith('/replay') && method === 'POST') {
      const parts = path.split('/');
      const id = decodeURIComponent(parts[parts.length - 2] ?? '');
      dlqEntries = dlqEntries.map((entry) =>
        entry.id === id ? { ...entry, status: 'REPLAYED' } : entry,
      );
      return jsonResponse({ outboxEventId: `outbox-replay-${Date.now().toString().slice(-4)}`, status: 'PENDING' }, 201);
    }

    if (path.startsWith('/admin/webhooks/dlq/') && method === 'PUT') {
      const id = decodeURIComponent(path.split('/').pop() ?? '');
      const body = JSON.parse(String(init?.body ?? '{}')) as { payload_json: unknown };
      dlqEntries = dlqEntries.map((entry) =>
        entry.id === id ? { ...entry, payloadJson: body.payload_json } : entry,
      );
      const updated = dlqEntries.find((entry) => entry.id === id);
      return updated ? jsonResponse(updated) : jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not found', request_id: 'prev-404' } }, 404);
    }

    return jsonResponse(
      { error: { code: 'NOT_FOUND', message: `Unhandled preview path: ${path}`, request_id: 'prev-404' } },
      404,
    );
  }) as typeof fetch;
}
