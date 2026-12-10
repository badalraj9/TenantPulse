import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Database,
  FilePlus2,
  Gauge,
  RefreshCw,
  Scale,
  Server,
  ShieldAlert,
  Timer,
  Webhook as WebhookIcon,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ApiError } from '../api/client';
import type {
  DlqEntry,
  HealthResponse,
  InvoiceResponse,
  JwtClaims,
  LedgerResponse,
  TelemetryOverviewResponse,
  WebhookEndpoint,
} from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { RbacGate } from '../auth/rbac';
import {
  formatBasisPointsPercent,
  formatInteger,
  formatMinorCurrency,
  formatQuotaRatio,
  getUtcMonthResetDays,
  verifyLedgerBalance,
} from '../lib/format';
import { GlassOrb } from './GlassOrb';

export interface OverviewViewProps {
  claims: JwtClaims;
}

interface UiErrorState {
  code: string;
  message: string;
  requestId?: string;
}

function toErrorState(reason: unknown, fallbackCode: string): UiErrorState {
  if (reason instanceof ApiError) {
    return {
      code: reason.code,
      message: reason.message,
      ...(reason.requestId !== undefined ? { requestId: reason.requestId } : {}),
    };
  }
  if (reason instanceof Error) {
    return {
      code: fallbackCode,
      message: reason.message,
    };
  }
  return {
    code: fallbackCode,
    message: 'Request failed',
  };
}

interface InlineErrorBannerProps {
  error: UiErrorState;
}

function InlineErrorBanner({ error }: InlineErrorBannerProps): ReactElement {
  return (
    <div
      role="alert"
      className="rounded-xl border border-rose-900/15 bg-rose-50/90 px-4 py-3 text-xs text-rose-950"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle
          aria-hidden="true"
          className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
          strokeWidth={2}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] font-semibold text-rose-800">
              {error.code}
            </span>
            <span aria-hidden="true" className="text-rose-300">
              ·
            </span>
            <span className="font-medium text-rose-900">{error.message}</span>
          </div>
          {error.requestId !== undefined && error.requestId.length > 0 && (
            <p className="font-mono text-[10px] text-rose-700/90">
              request_id: {error.requestId}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export function OverviewView({ claims }: OverviewViewProps): ReactElement {
  const { apiClient } = useAuth();
  const requestSeqRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<TelemetryOverviewResponse | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [endpoints, setEndpoints] = useState<WebhookEndpoint[] | null>(null);
  const [dlqEntries, setDlqEntries] = useState<DlqEntry[] | null>(null);

  const [overviewError, setOverviewError] = useState<UiErrorState | null>(null);
  const [healthError, setHealthError] = useState<UiErrorState | null>(null);
  const [ledgerError, setLedgerError] = useState<UiErrorState | null>(null);
  const [webhookError, setWebhookError] = useState<UiErrorState | null>(null);

  const [ledgerDetailOpen, setLedgerDetailOpen] = useState(false);
  const [generatingInvoice, setGeneratingInvoice] = useState(false);
  const [invoiceResult, setInvoiceResult] = useState<InvoiceResponse | null>(null);
  const [invoiceError, setInvoiceError] = useState<UiErrorState | null>(null);

  const loadAll = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);

    const [overviewRes, healthRes, ledgerRes, endpointsRes, dlqRes] =
      await Promise.allSettled([
        apiClient.getTelemetryOverview(),
        apiClient.getHealth(),
        apiClient.getLedger(),
        apiClient.getWebhookEndpoints(),
        apiClient.getWebhookDlq(),
      ]);

    if (seq !== requestSeqRef.current) {
      return;
    }

    if (overviewRes.status === 'fulfilled') {
      setOverview(overviewRes.value);
      setOverviewError(null);
    } else {
      setOverviewError(toErrorState(overviewRes.reason, 'TELEMETRY_ERROR'));
    }

    if (healthRes.status === 'fulfilled') {
      setHealth(healthRes.value);
      setHealthError(null);
    } else {
      setHealthError(toErrorState(healthRes.reason, 'HEALTH_ERROR'));
    }

    if (ledgerRes.status === 'fulfilled') {
      setLedger(ledgerRes.value);
      setLedgerError(null);
    } else {
      setLedgerError(toErrorState(ledgerRes.reason, 'LEDGER_ERROR'));
    }

    if (endpointsRes.status === 'fulfilled' && dlqRes.status === 'fulfilled') {
      setEndpoints(endpointsRes.value.endpoints);
      setDlqEntries(dlqRes.value.entries);
      setWebhookError(null);
    } else {
      if (endpointsRes.status === 'fulfilled') {
        setEndpoints(endpointsRes.value.endpoints);
      }
      if (dlqRes.status === 'fulfilled') {
        setDlqEntries(dlqRes.value.entries);
      }
      const reason =
        endpointsRes.status === 'rejected'
          ? endpointsRes.reason
          : dlqRes.status === 'rejected'
            ? dlqRes.reason
            : null;
      setWebhookError(toErrorState(reason, 'WEBHOOK_ERROR'));
    }

    setLoading(false);
  }, [apiClient]);

  useEffect(() => {
    void loadAll();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadAll]);

  async function handleGenerateInvoice(): Promise<void> {
    if (generatingInvoice) {
      return;
    }
    setGeneratingInvoice(true);
    setInvoiceError(null);
    setInvoiceResult(null);

    try {
      const created = await apiClient.generateInvoice();
      setInvoiceResult(created);
      try {
        const refreshedLedger = await apiClient.getLedger();
        setLedger(refreshedLedger);
        setLedgerError(null);
      } catch (ledgerErr) {
        setLedgerError(toErrorState(ledgerErr, 'LEDGER_ERROR'));
      }
    } catch (err) {
      setInvoiceError(toErrorState(err, 'INVOICE_ERROR'));
    } finally {
      setGeneratingInvoice(false);
    }
  }

  const isDegradedLocal = overview?.redis.mode === 'degraded-local';
  const quotaDisplay =
    overview !== null
      ? formatQuotaRatio(overview.quota.remaining, overview.quota.limit)
      : null;
  const resetInfo = getUtcMonthResetDays();
  const ledgerSummary = ledger !== null ? verifyLedgerBalance(ledger.entries) : null;

  const activeEndpointsCount =
    endpoints !== null ? endpoints.filter((endpoint) => endpoint.active).length : null;
  const pendingDlqCount =
    dlqEntries !== null
      ? dlqEntries.filter((entry) => entry.status === 'PENDING').length
      : null;

  return (
    <div className="space-y-6">
      <section aria-label="Overview & Telemetry" className="tp-island rounded-2xl p-6 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <span
              aria-hidden="true"
              className="mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-900/10 bg-slate-100/90 text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.95)]"
            >
              <Gauge className="h-5 w-5" strokeWidth={1.9} />
            </span>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-950">
                Overview &amp; Telemetry
              </h1>
              <p className="mt-0.5 text-xs text-slate-600">
                Real-time gateway throughput, rate-limit latency, quota utilization, and ledger
                health.
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-3 text-xs font-medium text-slate-700">
                <span className="inline-flex items-center gap-1.5">
                  <GlassOrb
                    tone={
                      overview === null
                        ? 'slate'
                        : isDegradedLocal
                          ? 'amber'
                          : 'emerald'
                    }
                    active={overview !== null}
                    size="sm"
                  />
                  <Server aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" strokeWidth={2} />
                  <span>
                    {overview === null
                      ? 'Redis telemetry pending'
                      : isDegradedLocal
                        ? 'Degraded local fallback'
                        : 'Redis Lua live'}
                  </span>
                </span>

                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>

                <span className="inline-flex items-center gap-1.5">
                  <GlassOrb
                    tone={
                      health === null
                        ? 'slate'
                        : health.postgres === 'UP'
                          ? 'emerald'
                          : 'rose'
                    }
                    active={health !== null}
                    size="sm"
                  />
                  <Database aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" strokeWidth={2} />
                  <span>
                    {health === null
                      ? 'Postgres check pending'
                      : health.postgres === 'UP'
                        ? 'Postgres UP'
                        : 'Postgres DOWN'}
                  </span>
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
              <button
                type="button"
                disabled={generatingInvoice}
                onClick={() => void handleGenerateInvoice()}
                className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-950 bg-slate-950 px-4 py-2 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_4px_12px_-4px_rgba(15,23,42,0.4)] hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <FilePlus2 aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
                <span>{generatingInvoice ? 'Generating...' : 'Generate invoice'}</span>
              </button>
            </RbacGate>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAll()}
              className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-900/12 bg-white px-4 py-2 text-xs font-semibold text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_6px_-2px_rgba(15,23,42,0.12)] hover:border-slate-900/24 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-3.5 w-3.5 text-slate-500 ${loading ? 'animate-spin' : ''}`}
                strokeWidth={2}
              />
              <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {isDegradedLocal && (
          <div
            role="status"
            aria-label="Redis degraded mode warning"
            className="mt-5 flex items-start gap-3 rounded-xl border border-amber-900/20 bg-amber-50/95 px-4 py-3 text-xs text-amber-950"
          >
            <AlertTriangle
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-600"
              strokeWidth={2}
            />
            <div>
              <p className="font-semibold text-amber-950">
                Redis circuit breaker open — degraded-local rate limiting active
              </p>
              <p className="mt-0.5 text-[11px] text-amber-800">
                Rate-limit decisions are falling back to per-node in-memory token buckets until
                Redis recovers.
              </p>
            </div>
          </div>
        )}

        {invoiceResult !== null && (
          <div
            role="status"
            aria-label="Invoice generated"
            className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-900/15 bg-emerald-50/90 px-4 py-3 text-xs text-emerald-950"
          >
            <div className="flex flex-wrap items-center gap-2">
              <CheckCircle2
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-emerald-700"
                strokeWidth={2}
              />
              <span className="font-semibold">Invoice generated</span>
              <span className="font-mono text-[11px] text-emerald-900">
                {invoiceResult.id}
              </span>
              <span className="text-emerald-800">({invoiceResult.snapshot.period})</span>
            </div>
            <span className="tabular-nums font-mono font-semibold text-emerald-950">
              {formatMinorCurrency(
                invoiceResult.totalMinor,
                invoiceResult.snapshot.currency_code,
              )}
            </span>
          </div>
        )}

        {invoiceError !== null && (
          <div className="mt-4">
            <InlineErrorBanner error={invoiceError} />
          </div>
        )}

        {healthError !== null && (
          <div className="mt-4">
            <InlineErrorBanner error={healthError} />
          </div>
        )}
      </section>

      <section aria-label="Operational metrics" className="tp-island rounded-2xl p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold tracking-tight text-slate-900">
            Operational metrics
          </h2>
          <span className="font-mono text-[11px] text-slate-500">
            GET /admin/telemetry/overview
          </span>
        </div>

        <hr className="tp-hairline my-4" />

        {overviewError !== null && (
          <div className="mb-4">
            <InlineErrorBanner error={overviewError} />
          </div>
        )}

        {overview !== null && quotaDisplay !== null ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="tp-recessed rounded-xl p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-600">Throughput</p>
                <Zap aria-hidden="true" className="h-4 w-4 text-slate-400" strokeWidth={2} />
              </div>
              <p className="tabular-nums mt-2.5 text-2xl font-bold tracking-tight text-slate-950">
                {formatInteger(overview.requests_per_minute)}{' '}
                <span className="text-xs font-medium text-slate-500">req/min</span>
              </p>
              <p className="tabular-nums mt-2 text-[11px] text-slate-600">
                Total: {formatInteger(overview.requests_total)} requests
              </p>
            </div>

            <div className="tp-recessed rounded-xl p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-600">Rate-limit latency</p>
                <Timer aria-hidden="true" className="h-4 w-4 text-slate-400" strokeWidth={2} />
              </div>
              <div className="mt-2.5 flex items-baseline gap-5">
                <div>
                  <span className="text-[11px] font-semibold text-slate-500">p50</span>
                  <p className="tabular-nums text-2xl font-bold tracking-tight text-slate-950">
                    {formatInteger(overview.rate_limit_latency_ms.p50)}{' '}
                    <span className="text-xs font-medium text-slate-500">ms</span>
                  </p>
                </div>
                <div>
                  <span className="text-[11px] font-semibold text-slate-500">p95</span>
                  <p className="tabular-nums text-2xl font-bold tracking-tight text-slate-950">
                    {formatInteger(overview.rate_limit_latency_ms.p95)}{' '}
                    <span className="text-xs font-medium text-slate-500">ms</span>
                  </p>
                </div>
              </div>
            </div>

            <div className="tp-recessed rounded-xl p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-600">429 hit rate</p>
                <ShieldAlert
                  aria-hidden="true"
                  className="h-4 w-4 text-slate-400"
                  strokeWidth={2}
                />
              </div>
              <p className="tabular-nums mt-2.5 text-2xl font-bold tracking-tight text-slate-950">
                {formatBasisPointsPercent(overview.rate_limit.hit_rate_bps)}
              </p>
              <p className="tabular-nums mt-2 text-[11px] text-slate-600">
                {formatInteger(overview.rate_limit.rejected)} 429s rejected
              </p>
            </div>

            <div className="tp-recessed rounded-xl p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-600">Monthly quota</p>
                <span className="tabular-nums font-mono text-xs font-bold text-slate-950">
                  {quotaDisplay.percentLabel}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Monthly quota utilization"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={quotaDisplay.barPercent}
                className="mt-3.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-900/12 shadow-[inset_0_1px_2px_rgba(15,23,42,0.12)]"
              >
                <div
                  style={{
                    width: `${Math.min(100, Math.max(0, quotaDisplay.barPercent))}%`,
                  }}
                  className="tp-quota-fill h-full rounded-full bg-gradient-to-r from-emerald-600 to-emerald-500 transition-[width] duration-300"
                />
              </div>
              <p className="tabular-nums mt-2.5 text-[11px] font-medium text-slate-700">
                {quotaDisplay.isColdStart
                  ? '0 / 0 (awaiting /v1 traffic)'
                  : `${formatInteger(quotaDisplay.used)} / ${formatInteger(quotaDisplay.limit)} requests`}
              </p>
              {!quotaDisplay.isColdStart && (
                <p className="tabular-nums mt-0.5 text-[11px] text-slate-500">
                  {resetInfo.countdownLabel}
                </p>
              )}
            </div>
          </div>
        ) : (
          overviewError === null && (
            <p className="text-xs text-slate-500">Loading operational metrics...</p>
          )
        )}
      </section>

      <section
        aria-label="Ledger & webhook delivery"
        className="tp-island rounded-2xl p-6 sm:p-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold tracking-tight text-slate-900">
            Ledger &amp; webhook delivery
          </h2>
          <span className="font-mono text-[11px] text-slate-500">
            /admin/billing/ledger · /admin/webhooks
          </span>
        </div>

        <hr className="tp-hairline my-4" />

        <div className="grid gap-4 md:grid-cols-2">
          <div className="tp-recessed rounded-xl p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Scale aria-hidden="true" className="h-4 w-4 text-slate-500" strokeWidth={2} />
                <p className="text-xs font-semibold text-slate-700">
                  Double-entry ledger invariant
                </p>
              </div>
              <GlassOrb
                tone={
                  ledgerSummary === null
                    ? 'slate'
                    : ledgerSummary.empty
                      ? 'slate'
                      : ledgerSummary.balanced
                        ? 'emerald'
                        : 'rose'
                }
                active={ledgerSummary !== null && !ledgerSummary.empty}
                size="sm"
              />
            </div>

            {ledgerError !== null && (
              <div className="mt-3">
                <InlineErrorBanner error={ledgerError} />
              </div>
            )}

            {ledgerSummary !== null ? (
              <div className="mt-3 space-y-3">
                <p className="tabular-nums text-sm font-bold text-slate-950">
                  {ledgerSummary.empty
                    ? 'No entries yet'
                    : ledgerSummary.balanced
                      ? `Balanced (${formatInteger(ledgerSummary.entryCount)} entries · ${formatInteger(ledgerSummary.lineCount)} lines)`
                      : 'Imbalance detected'}
                </p>

                <button
                  type="button"
                  aria-expanded={ledgerDetailOpen}
                  onClick={() => setLedgerDetailOpen((prev) => !prev)}
                  className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-900/12 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.06)] hover:border-slate-900/22 hover:text-slate-950"
                >
                  <span>
                    {ledgerDetailOpen ? 'Hide ledger totals' : 'Inspect ledger totals'}
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-200 ${
                      ledgerDetailOpen ? 'rotate-180' : ''
                    }`}
                    strokeWidth={2}
                  />
                </button>

                {ledgerDetailOpen && (
                  <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-900/[0.09] bg-[#FAFBFD] p-3.5 text-xs">
                    <div>
                      <dt className="text-[11px] font-medium text-slate-500">
                        Total debits (minor)
                      </dt>
                      <dd className="tabular-nums mt-1 font-mono text-sm font-bold text-slate-950">
                        {formatInteger(ledgerSummary.totalDebitMinor)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-medium text-slate-500">
                        Total credits (minor)
                      </dt>
                      <dd className="tabular-nums mt-1 font-mono text-sm font-bold text-slate-950">
                        {formatInteger(ledgerSummary.totalCreditMinor)}
                      </dd>
                    </div>
                  </dl>
                )}
              </div>
            ) : (
              ledgerError === null && (
                <p className="mt-2.5 text-xs text-slate-500">Loading ledger state...</p>
              )
            )}
          </div>

          <div className="tp-recessed rounded-xl p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <WebhookIcon
                  aria-hidden="true"
                  className="h-4 w-4 text-slate-500"
                  strokeWidth={2}
                />
                <p className="text-xs font-semibold text-slate-700">
                  Webhook endpoints &amp; DLQ
                </p>
              </div>
              <GlassOrb
                tone={
                  pendingDlqCount === null
                    ? 'slate'
                    : pendingDlqCount > 0
                      ? 'amber'
                      : 'emerald'
                }
                active={pendingDlqCount !== null}
                size="sm"
              />
            </div>

            {webhookError !== null && (
              <div className="mt-3">
                <InlineErrorBanner error={webhookError} />
              </div>
            )}

            {activeEndpointsCount !== null && pendingDlqCount !== null ? (
              <p className="tabular-nums mt-3 text-sm font-bold text-slate-950">
                {formatInteger(activeEndpointsCount)} active endpoints ·{' '}
                {formatInteger(pendingDlqCount)} pending DLQ
              </p>
            ) : (
              webhookError === null && (
                <p className="mt-2.5 text-xs text-slate-500">
                  Loading webhook endpoints and DLQ...
                </p>
              )
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
