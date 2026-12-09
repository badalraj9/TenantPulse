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

async function loginAndOpenBilling(
  role: Role,
  email: string,
  fetchMock: ReturnType<typeof vi.fn>,
): Promise<void> {
  window.location.hash = '#/billing';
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
  await screen.findByRole('heading', { name: 'Billing & Ledger' });
}

describe('F1-T3 BillingView', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    window.location.hash = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('shows honest empty snapshot note, generates YYYY-MM invoice, creates custom account, and merges ledger account codes', async () => {
    const token = createTestJwt('OWNER', 'owner@acme.io');
    let invoiceGenerated = false;

    const sampleInvoice = {
      id: 'inv-2026-11',
      totalMinor: 1234505,
      snapshot: {
        tenant_id: TEST_TENANT_ID,
        period: '2026-11',
        period_start: '2026-11-01T00:00:00Z',
        period_end: '2026-12-01T00:00:00Z',
        currency_code: 'INR',
        usage_quantity: 987654,
        model: 'GRADUATED',
        pricing_config: { brackets: [{ up_to: 100000, unit_minor: 1 }] },
        base_minor: 50000,
        usage_minor: 1184505,
        total_minor: 1234505,
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/billing/invoices') {
        return jsonResponse({ invoices: invoiceGenerated ? [sampleInvoice] : [] });
      }
      if (url === '/admin/billing/ledger') {
        if (!invoiceGenerated) {
          return jsonResponse({ entries: [] });
        }
        return jsonResponse({
          entries: [
            {
              entry_id: 'je-101',
              entry_type: 'invoice.generated',
              occurred_at: '2026-12-01T00:00:00Z',
              account_code: 'ACCOUNTS_RECEIVABLE',
              debit_minor: 1234505,
              credit_minor: 0,
            },
            {
              entry_id: 'je-101',
              entry_type: 'invoice.generated',
              occurred_at: '2026-12-01T00:00:00Z',
              account_code: 'USAGE_REVENUE',
              debit_minor: 0,
              credit_minor: 1234505,
            },
          ],
        });
      }
      if (url === '/admin/billing/invoices/generate' && init?.method === 'POST') {
        invoiceGenerated = true;
        return jsonResponse(sampleInvoice, 201);
      }
      if (url === '/admin/billing/accounts' && init?.method === 'POST') {
        return jsonResponse(
          {
            id: 'acc-tax-1',
            code: 'TAX_LIABILITY',
            name: 'Sales Tax Payable',
            accountType: 'LIABILITY',
          },
          201,
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await loginAndOpenBilling('OWNER', 'owner@acme.io', fetchMock);

    await screen.findByText(
      'No invoice snapshots yet — standalone pricing_plans endpoint is not exposed in v0.1.0',
    );
    expect(screen.getByText('No invoices generated yet.')).toBeInTheDocument();
    expect(screen.getByText('No entries yet')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: /create custom ledger account/i })).toBeNull();

    // Generate invoice for explicit YYYY-MM period
    fireEvent.change(screen.getByLabelText('Billing period (UTC)'), {
      target: { value: '2026-11' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate invoice' }));

    await screen.findByText('Invoice generated');
    expect(screen.getAllByText('INR 12,345.05')).toHaveLength(2);
    expect(screen.getByText('987,654')).toBeInTheDocument();
    expect(screen.getByText('INR 500.00')).toBeInTheDocument();
    expect(screen.getByText('INR 11,845.05')).toBeInTheDocument();
    expect(screen.getByText('Balanced (1 entries · 2 lines)')).toBeInTheDocument();

    // Verify invoice POST payload carried period
    const genCall = fetchMock.mock.calls.find(
      ([u, i]) => String(u) === '/admin/billing/invoices/generate' && i?.method === 'POST',
    );
    expect(genCall).toBeDefined();
    expect(JSON.parse(String(genCall?.[1]?.body))).toEqual({ period: '2026-11' });

    // Toggle pricing_config disclosure on populated plan snapshot
    expect(screen.queryByText(/"unit_minor": 1/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Inspect pricing_config' }));
    expect(screen.getByText(/"unit_minor": 1/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide pricing_config' }));
    expect(screen.queryByText(/"unit_minor": 1/)).toBeNull();

    // Expand Create Account drawer and create custom account
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    fireEvent.change(screen.getByLabelText('Account code'), {
      target: { value: 'TAX_LIABILITY' },
    });
    fireEvent.change(screen.getByLabelText('Account name'), {
      target: { value: 'Sales Tax Payable' },
    });
    fireEvent.change(screen.getByLabelText('Account type'), {
      target: { value: 'LIABILITY' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    await screen.findByText(/Created account/i);
    expect(screen.getByText(/Sales Tax Payable/)).toBeInTheDocument();

    // Account codes summary merges ledger codes and in-session created account without GET /admin/billing/accounts
    fireEvent.click(screen.getByRole('button', { name: 'Account codes (3)' }));
    expect(screen.getByText('ACCOUNTS_RECEIVABLE')).toBeInTheDocument();
    expect(screen.getByText('USAGE_REVENUE')).toBeInTheDocument();
    expect(screen.getAllByText('TAX_LIABILITY')).toHaveLength(2);
    expect(
      fetchMock.mock.calls.some(
        ([u, i]) =>
          String(u) === '/admin/billing/accounts' && (i?.method ?? 'GET') === 'GET',
      ),
    ).toBe(false);
  });

  it('groups journal lines by entry_id, supports row expansion, surfaces 409/404 errors, and triggers JSON & PDF Blob downloads', async () => {
    const token = createTestJwt('ADMIN', 'admin@acme.io');

    const createdBlobs: Blob[] = [];
    URL.createObjectURL = vi.fn((obj: Blob | MediaSource) => {
      createdBlobs.push(obj as Blob);
      return `blob:mock-${createdBlobs.length}`;
    });
    const revokeSpy = vi.fn();
    URL.revokeObjectURL = revokeSpy;

    const downloadedAnchors: { download: string; href: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloadedAnchors.push({ download: this.download, href: this.href });
    });

    let pdfFail = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/billing/invoices') {
        return jsonResponse({
          invoices: [
            {
              id: 'inv-abc-1',
              totalMinor: 250000,
              snapshot: {
                tenant_id: TEST_TENANT_ID,
                period: '2026-12',
                period_start: '2026-12-01T00:00:00Z',
                period_end: '2027-01-01T00:00:00Z',
                currency_code: 'USD',
                usage_quantity: 50000,
                model: 'OVERAGE',
                pricing_config: { included: 10000, overage_minor: 5 },
                base_minor: 50000,
                usage_minor: 200000,
                total_minor: 250000,
              },
            },
          ],
        });
      }
      if (url === '/admin/billing/ledger') {
        return jsonResponse({
          entries: [
            {
              entry_id: 'je-grp-1',
              entry_type: 'invoice.generated',
              occurred_at: '2026-12-09T12:00:00Z',
              account_code: 'ACCOUNTS_RECEIVABLE',
              debit_minor: 250000,
              credit_minor: 0,
            },
            {
              entry_id: 'je-grp-1',
              entry_type: 'invoice.generated',
              occurred_at: '2026-12-09T12:00:00Z',
              account_code: 'USAGE_REVENUE',
              debit_minor: 0,
              credit_minor: 250000,
            },
          ],
        });
      }
      if (url === '/admin/billing/invoices/generate' && init?.method === 'POST') {
        return jsonResponse(
          {
            error: {
              code: 'INVOICE_EXISTS',
              message: 'An invoice already exists for this period',
              request_id: 'req-billing-409',
            },
          },
          409,
        );
      }
      if (url === '/admin/billing/invoices/inv-abc-1/pdf') {
        const headers = init?.headers as Headers;
        expect(headers.get('Authorization')).toBe(`Bearer ${token}`);
        expect(headers.get('Accept')).toBe('application/pdf');
        if (pdfFail) {
          return jsonResponse(
            {
              error: {
                code: 'NOT_FOUND',
                message: 'Invoice not found',
                request_id: 'req-pdf-404',
              },
            },
            404,
          );
        }
        return new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await loginAndOpenBilling('ADMIN', 'admin@acme.io', fetchMock);

    await screen.findByText('Balanced (1 entries · 2 lines)');
    expect(screen.queryByText('ACCOUNTS_RECEIVABLE')).toBeNull();

    // Expand journal entry lines via button
    const linesBtn = screen.getByRole('button', { name: 'Lines (2)' });
    expect(linesBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(linesBtn);
    expect(linesBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('ACCOUNTS_RECEIVABLE')).toBeInTheDocument();
    expect(screen.getByText('USAGE_REVENUE')).toBeInTheDocument();

    // Collapse via row click
    fireEvent.click(screen.getByText('2026-12-09T12:00:00Z'));
    expect(screen.queryByText('ACCOUNTS_RECEIVABLE')).toBeNull();

    // 409 INVOICE_EXISTS surfaces inline ErrorEnvelope with request_id
    fireEvent.click(screen.getByRole('button', { name: 'Generate invoice' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('INVOICE_EXISTS');
    expect(alert).toHaveTextContent('request_id: req-billing-409');

    // Deterministic JSON Blob download
    fireEvent.click(screen.getByRole('button', { name: 'Download JSON' }));
    expect(downloadedAnchors[0]).toEqual({
      download: 'invoice-2026-12.json',
      href: 'blob:mock-1',
    });
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-1');
    const jsonText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(createdBlobs[0]!);
    });
    expect(JSON.parse(jsonText).total_minor).toBe(250000);

    // Authenticated PDF Blob download
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => {
      expect(downloadedAnchors[1]).toEqual({
        download: 'invoice-inv-abc-1.pdf',
        href: 'blob:mock-2',
      });
    });
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-2');

    // PDF 404 surfaces ErrorEnvelope
    pdfFail = true;
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts.some((el) => el.textContent?.includes('req-pdf-404'))).toBe(true);
    });
  });

  it('omits all mutation controls for VIEWER while preserving JSON/PDF downloads and ledger inspection', async () => {
    const token = createTestJwt('VIEWER', 'viewer@acme.io');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/admin/auth/login') {
        return jsonResponse({ token, token_type: 'Bearer' });
      }
      if (url === '/admin/billing/invoices') {
        return jsonResponse({
          invoices: [
            {
              id: 'inv-v-1',
              totalMinor: 500,
              snapshot: {
                tenant_id: TEST_TENANT_ID,
                period: '2026-12',
                period_start: '2026-12-01T00:00:00Z',
                period_end: '2027-01-01T00:00:00Z',
                currency_code: 'USD',
                usage_quantity: 10,
                model: 'FLAT',
                pricing_config: { flat_minor: 500 },
                base_minor: 500,
                usage_minor: 0,
                total_minor: 500,
              },
            },
          ],
        });
      }
      if (url === '/admin/billing/ledger') {
        return jsonResponse({
          entries: [
            {
              entry_id: 'je-v-1',
              entry_type: 'invoice.generated',
              occurred_at: '2026-12-09T10:00:00Z',
              account_code: 'ACCOUNTS_RECEIVABLE',
              debit_minor: 500,
              credit_minor: 0,
            },
            {
              entry_id: 'je-v-1',
              entry_type: 'invoice.generated',
              occurred_at: '2026-12-09T10:00:00Z',
              account_code: 'USAGE_REVENUE',
              debit_minor: 0,
              credit_minor: 500,
            },
          ],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    await loginAndOpenBilling('VIEWER', 'viewer@acme.io', fetchMock);

    expect(await screen.findAllByText('FLAT')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /generate invoice/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /create account/i })).toBeNull();
    expect(screen.queryByLabelText('Billing period (UTC)')).toBeNull();

    expect(screen.getByRole('button', { name: 'Download JSON' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Lines (2)' }));
    expect(screen.getByText('ACCOUNTS_RECEIVABLE')).toBeInTheDocument();
  });
});
