import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { DlqEntry, JwtClaims, Role, WebhookEndpoint } from '../api/types';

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

function noContentResponse(): Response {
  return new Response(null, { status: 204 });
}

async function loginToWebhooks(
  role: Role,
  email: string,
  fetchMock: ReturnType<typeof vi.fn>,
): Promise<void> {
  window.location.hash = '#/webhooks';
  render(<App fetchImpl={fetchMock as unknown as typeof fetch} />);
  fireEvent.change(screen.getByLabelText('Tenant ID'), {
    target: { value: TEST_TENANT_ID },
  });
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'secret-pass' },
  });
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
  await screen.findByText(`${email} · ${role}`);
  await screen.findByRole('heading', { name: 'Webhooks & DLQ' });
}

const SAMPLE_ENDPOINT_1: WebhookEndpoint = {
  id: 'ep-11111111-aaaa-bbbb-cccc-111111111111',
  url: 'https://hooks.acme.io/events',
  active: true,
  createdAt: '2026-12-09T10:00:00Z',
};

const SAMPLE_ENDPOINT_2: WebhookEndpoint = {
  id: 'ep-22222222-aaaa-bbbb-cccc-222222222222',
  url: 'https://hooks.acme.io/archive',
  active: false,
  createdAt: '2026-12-09T09:00:00Z',
};

const SAMPLE_DLQ_PENDING: DlqEntry = {
  id: 'dlq-11111111-aaaa-bbbb-cccc-111111111111',
  outboxEventId: 'outbox-aaaa-1111',
  endpointId: SAMPLE_ENDPOINT_1.id,
  payloadJson: { event: 'invoice.generated', total_minor: 5000 },
  lastHttpStatus: 502,
  responseSnippet: '{"error":"bad gateway from downstream"}',
  lastError: 'HTTP 502 Bad Gateway',
  status: 'PENDING',
  failedAt: '2026-12-09T11:30:00Z',
};

const SAMPLE_DLQ_REPLAYED: DlqEntry = {
  id: 'dlq-22222222-aaaa-bbbb-cccc-222222222222',
  outboxEventId: 'outbox-bbbb-2222',
  endpointId: SAMPLE_ENDPOINT_2.id,
  payloadJson: { event: 'quota.threshold_reached', used: 9000 },
  lastHttpStatus: 504,
  responseSnippet: 'Gateway timeout',
  lastError: 'Request timed out',
  status: 'REPLAYED',
  failedAt: '2026-12-09T08:15:00Z',
};

describe('F1-T3 WebhooksView & DLQ', () => {
  beforeEach(() => {
    window.location.hash = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders endpoints list, truthful delivery-log note, and supports OWNER create, edit (omitting blank secret), and delete with 409 error handling', async () => {
    const token = createTestJwt('OWNER', 'owner@acme.io');
    const createdEndpoint: WebhookEndpoint = {
      id: 'ep-33333333-aaaa-bbbb-cccc-333333333333',
      url: 'https://hooks.acme.io/billing',
      active: true,
      createdAt: '2026-12-09T12:00:00Z',
    };

    const recordedCalls: { method: string; url: string; body?: unknown }[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const parsedBody =
        typeof init?.body === 'string' && init.body.length > 0
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      recordedCalls.push({ method, url, body: parsedBody });

      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/webhooks/endpoints' && method === 'GET') {
        return jsonResponse({ endpoints: [SAMPLE_ENDPOINT_1] });
      }
      if (url === '/admin/webhooks/dlq' && method === 'GET') {
        return jsonResponse({ entries: [] });
      }
      if (url === '/admin/webhooks/endpoints' && method === 'POST') {
        return jsonResponse(createdEndpoint, 201);
      }
      if (url === `/admin/webhooks/endpoints/${SAMPLE_ENDPOINT_1.id}` && method === 'PUT') {
        return jsonResponse({
          ...SAMPLE_ENDPOINT_1,
          url: 'https://hooks.acme.io/events-v2',
          active: false,
        });
      }
      if (url === `/admin/webhooks/endpoints/${SAMPLE_ENDPOINT_1.id}` && method === 'DELETE') {
        return jsonResponse(
          {
            error: {
              code: 'WEBHOOK_ENDPOINT_IN_USE',
              message: 'Webhook endpoint is referenced by delivery history',
              request_id: 'req-del-409-in-use',
            },
          },
          409,
        );
      }
      if (url === `/admin/webhooks/endpoints/${createdEndpoint.id}` && method === 'DELETE') {
        return noContentResponse();
      }

      return jsonResponse(
        {
          error: {
            code: 'NOT_FOUND',
            message: `Unexpected ${method} ${url}`,
            request_id: 'req-unexpected',
          },
        },
        404,
      );
    });

    await loginToWebhooks('OWNER', 'owner@acme.io', fetchMock);

    await screen.findByText('https://hooks.acme.io/events');
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Outbox delivery attempt logs are not exposed by v0.1.0 API; exhausted 5-attempt failures appear in the DLQ below.',
      ),
    ).toBeInTheDocument();

    // Register a new endpoint
    fireEvent.click(screen.getByRole('button', { name: 'Register Endpoint' }));
    fireEvent.change(screen.getByLabelText('Endpoint URL'), {
      target: { value: 'https://hooks.acme.io/billing' },
    });
    fireEvent.change(screen.getByLabelText('Signing secret'), {
      target: { value: 'whsec_test_secret_123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Endpoint' }));

    await screen.findByText('https://hooks.acme.io/billing');
    expect(screen.getByText(/Endpoint registered/i)).toBeInTheDocument();

    const createCall = recordedCalls.find(
      (call) => call.method === 'POST' && call.url === '/admin/webhooks/endpoints',
    );
    expect(createCall?.body).toEqual({
      url: 'https://hooks.acme.io/billing',
      signing_secret: 'whsec_test_secret_123',
      active: true,
    });

    // Edit existing endpoint leaving signing_secret blank -> verify PUT omits signing_secret
    const row1 = screen.getByText('https://hooks.acme.io/events').closest('tr');
    expect(row1).not.toBeNull();
    fireEvent.click(within(row1 as HTMLTableRowElement).getByRole('button', { name: 'Edit' }));

    const editForm = screen.getByRole('form', {
      name: `Edit endpoint ${SAMPLE_ENDPOINT_1.id}`,
    });
    fireEvent.change(within(editForm).getByLabelText('Edit Endpoint URL'), {
      target: { value: 'https://hooks.acme.io/events-v2' },
    });
    fireEvent.click(within(editForm).getByLabelText('Active'));
    fireEvent.click(within(editForm).getByRole('button', { name: 'Save Changes' }));

    await screen.findByText('https://hooks.acme.io/events-v2');
    const putCall = recordedCalls.find(
      (call) =>
        call.method === 'PUT' && call.url === `/admin/webhooks/endpoints/${SAMPLE_ENDPOINT_1.id}`,
    );
    expect(putCall?.body).toEqual({
      url: 'https://hooks.acme.io/events-v2',
      active: false,
    });
    expect(Object.prototype.hasOwnProperty.call(putCall?.body as object, 'signing_secret')).toBe(
      false,
    );

    // Delete referenced endpoint -> inline 409 WEBHOOK_ENDPOINT_IN_USE with request_id
    const updatedRow1 = screen.getByText('https://hooks.acme.io/events-v2').closest('tr');
    expect(updatedRow1).not.toBeNull();
    fireEvent.click(
      within(updatedRow1 as HTMLTableRowElement).getByRole('button', { name: 'Delete' }),
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('WEBHOOK_ENDPOINT_IN_USE');
    expect(alert).toHaveTextContent('Webhook endpoint is referenced by delivery history');
    expect(alert).toHaveTextContent('request_id: req-del-409-in-use');

    // Delete unreferenced endpoint -> 204 removes row
    const createdRow = screen.getByText('https://hooks.acme.io/billing').closest('tr');
    expect(createdRow).not.toBeNull();
    fireEvent.click(
      within(createdRow as HTMLTableRowElement).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => {
      expect(screen.queryByText('https://hooks.acme.io/billing')).toBeNull();
    });
  });

  it('supports DLQ progressive disclosure, client JSON validation before PUT, and one-click replay with DLQ refresh', async () => {
    const token = createTestJwt('ADMIN', 'admin@acme.io');
    let dlqGetCount = 0;
    const editedPayload = { event: 'invoice.generated', total_minor: 5000, retried: true };
    const recordedCalls: { method: string; url: string; body?: unknown }[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const parsedBody =
        typeof init?.body === 'string' && init.body.length > 0
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      recordedCalls.push({ method, url, body: parsedBody });

      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/webhooks/endpoints' && method === 'GET') {
        return jsonResponse({ endpoints: [SAMPLE_ENDPOINT_1, SAMPLE_ENDPOINT_2] });
      }
      if (url === '/admin/webhooks/dlq' && method === 'GET') {
        dlqGetCount += 1;
        if (dlqGetCount === 1) {
          return jsonResponse({ entries: [SAMPLE_DLQ_PENDING, SAMPLE_DLQ_REPLAYED] });
        }
        return jsonResponse({
          entries: [
            { ...SAMPLE_DLQ_PENDING, payloadJson: editedPayload, status: 'REPLAYED' },
            SAMPLE_DLQ_REPLAYED,
          ],
        });
      }
      if (url === `/admin/webhooks/dlq/${SAMPLE_DLQ_PENDING.id}` && method === 'PUT') {
        return jsonResponse({
          ...SAMPLE_DLQ_PENDING,
          payloadJson: editedPayload,
        });
      }
      if (url === `/admin/webhooks/dlq/${SAMPLE_DLQ_PENDING.id}/replay` && method === 'POST') {
        return jsonResponse({ outboxEventId: 'outbox-replay-9999', status: 'PENDING' }, 201);
      }

      return jsonResponse(
        {
          error: {
            code: 'NOT_FOUND',
            message: `Unexpected ${method} ${url}`,
            request_id: 'req-unexpected',
          },
        },
        404,
      );
    });

    await loginToWebhooks('ADMIN', 'admin@acme.io', fetchMock);

    await screen.findByText('HTTP 502 Bad Gateway');
    expect(screen.getByText('502')).toBeInTheDocument();
    expect(screen.getByText('504')).toBeInTheDocument();

    // Collapsed by default: responseSnippet & full outboxEventId are hidden until Inspect is clicked
    expect(screen.queryByText(SAMPLE_DLQ_PENDING.outboxEventId)).toBeNull();
    expect(screen.queryByText('{"error":"bad gateway from downstream"}')).toBeNull();

    const pendingRow = screen.getByText('HTTP 502 Bad Gateway').closest('tr');
    expect(pendingRow).not.toBeNull();
    fireEvent.click(within(pendingRow as HTMLTableRowElement).getByRole('button', { name: 'Inspect' }));

    expect(screen.getByText(SAMPLE_DLQ_PENDING.outboxEventId)).toBeInTheDocument();
    expect(screen.getByText('{"error":"bad gateway from downstream"}')).toBeInTheDocument();

    // Invalid JSON fails client validation before calling PUT
    const textarea = screen.getByLabelText('Payload JSON') as HTMLTextAreaElement;
    expect(textarea.value).toContain('"invoice.generated"');
    fireEvent.change(textarea, { target: { value: '{broken json' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Payload' }));

    const validationAlert = await screen.findByRole('alert');
    expect(validationAlert).toHaveTextContent('INVALID_JSON_PAYLOAD');
    expect(
      recordedCalls.some((c) => c.method === 'PUT' && c.url.includes('/admin/webhooks/dlq/')),
    ).toBe(false);

    // Valid JSON calls PUT /admin/webhooks/dlq/{id} with { payload_json }
    fireEvent.change(textarea, { target: { value: JSON.stringify(editedPayload) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Payload' }));

    await screen.findByText('DLQ payload saved');
    const putDlqCall = recordedCalls.find(
      (c) => c.method === 'PUT' && c.url === `/admin/webhooks/dlq/${SAMPLE_DLQ_PENDING.id}`,
    );
    expect(putDlqCall?.body).toEqual({ payload_json: editedPayload });

    // One-click Replay calls POST /admin/webhooks/dlq/{id}/replay, renders banner, refreshes DLQ
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }));

    const replayBanner = await screen.findByRole('status', { name: 'DLQ replay queued' });
    expect(replayBanner).toHaveTextContent('outboxEventId: outbox-replay-9999');
    expect(replayBanner).toHaveTextContent('PENDING');

    await waitFor(() => {
      expect(dlqGetCount).toBe(2);
      expect(screen.queryByRole('button', { name: 'Replay' })).toBeNull();
    });
  });

  it('surfaces 409 WEBHOOK_DLQ_REPLAYED on replay conflict and disables edit/replay for REPLAYED entries', async () => {
    const token = createTestJwt('OWNER', 'owner@acme.io');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/webhooks/endpoints' && method === 'GET') {
        return jsonResponse({ endpoints: [SAMPLE_ENDPOINT_1] });
      }
      if (url === '/admin/webhooks/dlq' && method === 'GET') {
        return jsonResponse({ entries: [SAMPLE_DLQ_PENDING, SAMPLE_DLQ_REPLAYED] });
      }
      if (url === `/admin/webhooks/dlq/${SAMPLE_DLQ_PENDING.id}/replay` && method === 'POST') {
        return jsonResponse(
          {
            error: {
              code: 'WEBHOOK_DLQ_REPLAYED',
              message: 'Webhook DLQ entry has already been replayed',
              request_id: 'req-dlq-409-replayed',
            },
          },
          409,
        );
      }

      return jsonResponse(
        {
          error: {
            code: 'NOT_FOUND',
            message: `Unexpected ${method} ${url}`,
            request_id: 'req-unexpected',
          },
        },
        404,
      );
    });

    await loginToWebhooks('OWNER', 'owner@acme.io', fetchMock);
    await screen.findByText('HTTP 502 Bad Gateway');

    // Inspect already-REPLAYED entry -> no textarea or Replay button
    const replayedRow = screen.getByText('Request timed out').closest('tr');
    expect(replayedRow).not.toBeNull();
    fireEvent.click(
      within(replayedRow as HTMLTableRowElement).getByRole('button', { name: 'Inspect' }),
    );
    expect(screen.getByText(/already replayed to outbox/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Replay' })).toBeNull();

    // Inspect PENDING entry and hit 409 conflict on replay
    const pendingRow = screen.getByText('HTTP 502 Bad Gateway').closest('tr');
    expect(pendingRow).not.toBeNull();
    fireEvent.click(
      within(pendingRow as HTMLTableRowElement).getByRole('button', { name: 'Inspect' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Replay' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('WEBHOOK_DLQ_REPLAYED');
    expect(alert).toHaveTextContent('Webhook DLQ entry has already been replayed');
    expect(alert).toHaveTextContent('request_id: req-dlq-409-replayed');
  });

  it('hides all endpoint and DLQ mutation/replay controls from VIEWER while preserving read-only inspection', async () => {
    const token = createTestJwt('VIEWER', 'viewer@acme.io');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/webhooks/endpoints') {
        return jsonResponse({ endpoints: [SAMPLE_ENDPOINT_1] });
      }
      if (url === '/admin/webhooks/dlq') {
        return jsonResponse({ entries: [SAMPLE_DLQ_PENDING] });
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Unexpected', request_id: 'r' } }, 404);
    });

    await loginToWebhooks('VIEWER', 'viewer@acme.io', fetchMock);

    await screen.findByText('https://hooks.acme.io/events');
    expect(screen.getByText('HTTP 502 Bad Gateway')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Outbox delivery attempt logs are not exposed by v0.1.0 API; exhausted 5-attempt failures appear in the DLQ below.',
      ),
    ).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: 'Register Endpoint' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();

    // VIEWER can expand DLQ inspector read-only, with zero textarea/Save Payload/Replay buttons
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }));
    expect(screen.getByText(SAMPLE_DLQ_PENDING.outboxEventId)).toBeInTheDocument();
    expect(screen.getByText('{"error":"bad gateway from downstream"}')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save Payload' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Replay' })).toBeNull();
  });
});
