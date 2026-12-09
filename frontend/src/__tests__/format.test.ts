import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client';
import type { LedgerRow } from '../api/types';
import {
  formatBasisPointsPercent,
  formatInteger,
  formatMinorCurrency,
  formatPrettyJson,
  formatQuotaRatio,
  getUtcMonthResetDays,
  toBigIntStrict,
  toUtcIsoInstant,
  verifyLedgerBalance,
} from '../lib/format';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('format.ts deterministic BigInt utilities', () => {
  it('parses strict integers with toBigIntStrict and rejects floats or garbage', () => {
    expect(toBigIntStrict(0)).toBe(0n);
    expect(toBigIntStrict(42100)).toBe(42100n);
    expect(toBigIntStrict(-500)).toBe(-500n);
    expect(toBigIntStrict('9007199254740993123')).toBe(9007199254740993123n);
    expect(toBigIntStrict('  -1000  ')).toBe(-1000n);
    expect(toBigIntStrict(12345678901234567890n)).toBe(12345678901234567890n);

    expect(() => toBigIntStrict(12.34)).toThrow();
    expect(() => toBigIntStrict(Number.NaN)).toThrow();
    expect(() => toBigIntStrict(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => toBigIntStrict(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => toBigIntStrict('12.34')).toThrow();
    expect(() => toBigIntStrict('')).toThrow();
    expect(() => toBigIntStrict('abc')).toThrow();
  });

  it('formats exact thousands-grouped integers including values larger than MAX_SAFE_INTEGER', () => {
    expect(formatInteger(0)).toBe('0');
    expect(formatInteger(999)).toBe('999');
    expect(formatInteger(42100)).toBe('42,100');
    expect(formatInteger(-1234567)).toBe('-1,234,567');
    expect(formatInteger('9007199254740993123')).toBe('9,007,199,254,740,993,123');
    expect(formatInteger(12345678901234567890n)).toBe('12,345,678,901,234,567,890');
  });

  it('formats basis points percentages deterministically', () => {
    expect(formatBasisPointsPercent(0)).toBe('0.00%');
    expect(formatBasisPointsPercent(5)).toBe('0.05%');
    expect(formatBasisPointsPercent(25)).toBe('0.25%');
    expect(formatBasisPointsPercent(250)).toBe('2.50%');
    expect(formatBasisPointsPercent(10000)).toBe('100.00%');
    expect(formatBasisPointsPercent('12345')).toBe('123.45%');
  });

  it('computes quota ratio for cold-start limit === 0 and active quotas', () => {
    expect(formatQuotaRatio(0, 0)).toEqual({
      used: 0n,
      limit: 0n,
      remaining: 0n,
      percentLabel: '0.0%',
      barPercent: 0,
      isColdStart: true,
    });

    expect(formatQuotaRatio(5790, 10000)).toEqual({
      used: 4210n,
      limit: 10000n,
      remaining: 5790n,
      percentLabel: '42.1%',
      barPercent: 42,
      isColdStart: false,
    });

    expect(formatQuotaRatio('0', '5000000000000')).toEqual({
      used: 5000000000000n,
      limit: 5000000000000n,
      remaining: 0n,
      percentLabel: '100.0%',
      barPercent: 100,
      isColdStart: false,
    });

    expect(formatQuotaRatio(-200, 1000)).toEqual({
      used: 1200n,
      limit: 1000n,
      remaining: -200n,
      percentLabel: '120.0%',
      barPercent: 100,
      isColdStart: false,
    });
  });

  it('formats minor currency units with exact BigInt integer division', () => {
    expect(formatMinorCurrency(0, 'USD')).toBe('USD 0.00');
    expect(formatMinorCurrency(500, 'USD')).toBe('USD 5.00');
    expect(formatMinorCurrency(123405, 'inr')).toBe('INR 1,234.05');
    expect(formatMinorCurrency(-505, 'USD')).toBe('USD -5.05');
    expect(formatMinorCurrency('900719925474099305', 'USD')).toBe(
      'USD 9,007,199,254,740,993.05',
    );
  });

  it('verifies ledger balance across empty, balanced, and imbalanced entries', () => {
    expect(verifyLedgerBalance([])).toEqual({
      totalDebitMinor: 0n,
      totalCreditMinor: 0n,
      lineCount: 0,
      entryCount: 0,
      balanced: true,
      empty: true,
    });

    const balancedRows: LedgerRow[] = [
      {
        entry_id: 'e1',
        entry_type: 'invoice.generated',
        occurred_at: '2026-12-01T00:00:00Z',
        account_code: 'ACCOUNTS_RECEIVABLE',
        debit_minor: 5000,
        credit_minor: 0,
      },
      {
        entry_id: 'e1',
        entry_type: 'invoice.generated',
        occurred_at: '2026-12-01T00:00:00Z',
        account_code: 'USAGE_REVENUE',
        debit_minor: 0,
        credit_minor: 5000,
      },
      {
        entry_id: 'e2',
        entry_type: 'invoice.generated',
        occurred_at: '2026-12-02T00:00:00Z',
        account_code: null,
        debit_minor: 1250,
        credit_minor: 0,
      },
      {
        entry_id: 'e2',
        entry_type: 'invoice.generated',
        occurred_at: '2026-12-02T00:00:00Z',
        account_code: 'USAGE_REVENUE',
        debit_minor: 0,
        credit_minor: 1250,
      },
    ];

    expect(verifyLedgerBalance(balancedRows)).toEqual({
      totalDebitMinor: 6250n,
      totalCreditMinor: 6250n,
      lineCount: 4,
      entryCount: 2,
      balanced: true,
      empty: false,
    });

    const imbalancedRows: LedgerRow[] = [
      {
        entry_id: 'e3',
        entry_type: 'adjustment',
        occurred_at: '2026-12-03T00:00:00Z',
        account_code: 'ACCOUNTS_RECEIVABLE',
        debit_minor: 1000,
        credit_minor: 0,
      },
      {
        entry_id: 'e3',
        entry_type: 'adjustment',
        occurred_at: '2026-12-03T00:00:00Z',
        account_code: 'USAGE_REVENUE',
        debit_minor: 0,
        credit_minor: 999,
      },
    ];

    expect(verifyLedgerBalance(imbalancedRows)).toEqual({
      totalDebitMinor: 1000n,
      totalCreditMinor: 999n,
      lineCount: 2,
      entryCount: 1,
      balanced: false,
      empty: false,
    });
  });

  it('calculates UTC month reset days across month end, year rollover, and leap February', () => {
    expect(getUtcMonthResetDays(new Date('2026-12-01T15:30:00Z'))).toEqual({
      daysRemaining: 31,
      periodLabel: '2026-12',
      countdownLabel: 'Resets in 31 days (UTC)',
    });

    expect(getUtcMonthResetDays(new Date('2026-12-31T23:59:59Z'))).toEqual({
      daysRemaining: 1,
      periodLabel: '2026-12',
      countdownLabel: 'Resets in 1 day (UTC)',
    });

    expect(getUtcMonthResetDays(new Date('2024-02-01T00:00:00Z'))).toEqual({
      daysRemaining: 29,
      periodLabel: '2024-02',
      countdownLabel: 'Resets in 29 days (UTC)',
    });
  });

  it('normalizes UTC ISO instants and rejects invalid timestamps', () => {
    expect(toUtcIsoInstant('')).toBeUndefined();
    expect(toUtcIsoInstant('   ')).toBeUndefined();
    expect(toUtcIsoInstant('2026-12-09T14:30')).toBe('2026-12-09T14:30:00.000Z');
    expect(toUtcIsoInstant('2026-12-09T14:30:00Z')).toBe('2026-12-09T14:30:00.000Z');
    expect(toUtcIsoInstant('2026-12-09T14:30:00+02:00')).toBe('2026-12-09T12:30:00.000Z');

    expect(() => toUtcIsoInstant('not-a-timestamp')).toThrow();
    expect(() => toUtcIsoInstant('2026-12-09')).toThrow();
    expect(() => toUtcIsoInstant('2026-02-30T10:00')).toThrow();
  });

  it('pretty-prints valid JSON and falls back cleanly on null or raw strings', () => {
    expect(formatPrettyJson(null)).toBe('--');
    expect(formatPrettyJson(undefined)).toBe('--');
    expect(formatPrettyJson('   ')).toBe('--');
    expect(formatPrettyJson('{"route":"/v1/events","ok":true}')).toBe(
      '{\n  "route": "/v1/events",\n  "ok": true\n}',
    );
    expect(formatPrettyJson('not-json')).toBe('not-json');
  });
});

describe('ApiClient F1-T2 endpoints', () => {
  it('calls billing, webhook, and usage endpoints with Bearer auth and clean query params', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === '/admin/billing/ledger') {
        return jsonResponse({ entries: [] });
      }
      if (url === '/admin/billing/invoices/generate') {
        return jsonResponse(
          {
            id: 'inv-1',
            totalMinor: 500,
            snapshot: {
              tenant_id: 't1',
              period: '2026-12',
              period_start: '2026-12-01T00:00:00Z',
              period_end: '2027-01-01T00:00:00Z',
              currency_code: 'USD',
              usage_quantity: 100,
              model: 'FLAT',
              pricing_config: { base_minor: 500 },
              base_minor: 500,
              usage_minor: 0,
              total_minor: 500,
            },
          },
          201,
        );
      }
      if (url === '/admin/webhooks/endpoints') {
        return jsonResponse({ endpoints: [] });
      }
      if (url === '/admin/webhooks/dlq') {
        return jsonResponse({ entries: [] });
      }
      if (url.startsWith('/admin/usage/events')) {
        return jsonResponse({ events: [] });
      }
      if (url.startsWith('/admin/usage/rollups')) {
        return jsonResponse({ rollups: [] });
      }
      return jsonResponse({}, 404);
    });

    const client = createApiClient({
      getToken: () => 'jwt-f1-t2',
      fetchImpl: fetchMock,
    });

    expect(await client.getLedger()).toEqual({ entries: [] });

    const generatedDefault = await client.generateInvoice();
    expect(generatedDefault.id).toBe('inv-1');
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe('{}');

    await client.generateInvoice('2026-11');
    expect(fetchMock.mock.calls[2]?.[1]?.body).toBe('{"period":"2026-11"}');

    expect(await client.getWebhookEndpoints()).toEqual({ endpoints: [] });
    expect(await client.getWebhookDlq()).toEqual({ entries: [] });

    await client.getUsageEvents({
      metric_name: '   ',
      from: '',
      to: '2026-12-10T00:00:00.000Z',
      limit: 250,
    });
    expect(fetchMock.mock.calls[5]?.[0]).toBe(
      '/admin/usage/events?to=2026-12-10T00%3A00%3A00.000Z&limit=250',
    );

    await client.getUsageEvents();
    expect(fetchMock.mock.calls[6]?.[0]).toBe('/admin/usage/events');

    await client.getUsageRollups({
      granularity: 'hour',
      metric_name: 'api.requests',
      from: '2026-12-01T00:00:00.000Z',
      limit: 100,
    });
    expect(fetchMock.mock.calls[7]?.[0]).toBe(
      '/admin/usage/rollups?granularity=hour&metric_name=api.requests&from=2026-12-01T00%3A00%3A00.000Z&limit=100',
    );

    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer jwt-f1-t2');
    }
  });
});
