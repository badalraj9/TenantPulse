import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { ApiError } from '../api/client';
import type {
  AccountResponse,
  AccountType,
  InvoiceResponse,
  JwtClaims,
  LedgerRow,
} from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { RbacGate } from '../auth/rbac';
import {
  formatInteger,
  formatMinorCurrency,
  formatPrettyJson,
  toBigIntStrict,
  verifyLedgerBalance,
} from '../lib/format';
import { GlassOrb } from './GlassOrb';

export interface BillingViewProps {
  claims: JwtClaims;
}

interface UiErrorState {
  code: string;
  message: string;
  requestId?: string;
}

interface GroupedJournalEntry {
  entry_id: string;
  entry_type: string;
  occurred_at: string;
  totalDebitMinor: bigint;
  totalCreditMinor: bigint;
  balanced: boolean;
  lines: LedgerRow[];
}

interface KnownAccountSummary {
  code: string;
  name?: string;
  accountType?: AccountType;
  source: 'ledger' | 'created' | 'both';
}

const ACCOUNT_TYPE_OPTIONS: readonly AccountType[] = ['ASSET', 'REVENUE', 'LIABILITY'];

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

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    document.body.removeChild(anchor);
    URL.revokeObjectURL(objectUrl);
  }
}

function groupLedgerEntries(entries: readonly LedgerRow[]): GroupedJournalEntry[] {
  const groups = new Map<string, GroupedJournalEntry>();

  for (const row of entries) {
    const debit = toBigIntStrict(row.debit_minor);
    const credit = toBigIntStrict(row.credit_minor);
    const existing = groups.get(row.entry_id);
    if (existing !== undefined) {
      existing.totalDebitMinor += debit;
      existing.totalCreditMinor += credit;
      existing.balanced = existing.totalDebitMinor === existing.totalCreditMinor;
      existing.lines.push(row);
    } else {
      groups.set(row.entry_id, {
        entry_id: row.entry_id,
        entry_type: row.entry_type,
        occurred_at: row.occurred_at,
        totalDebitMinor: debit,
        totalCreditMinor: credit,
        balanced: debit === credit,
        lines: [row],
      });
    }
  }

  return Array.from(groups.values());
}

function InlineErrorBanner({ error }: { error: UiErrorState }): ReactElement {
  return (
    <div
      role="alert"
      className="rounded-xl border border-rose-900/15 bg-rose-50/85 px-3.5 py-2.5 text-xs text-rose-950"
    >
      <div className="flex items-start gap-2.5">
        <GlassOrb tone="rose" active size="sm" className="mt-0.5" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-rose-900/15 bg-white/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-rose-800">
              {error.code}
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

export function BillingView({ claims }: BillingViewProps): ReactElement {
  const { apiClient } = useAuth();
  const requestSeqRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [invoices, setInvoices] = useState<InvoiceResponse[] | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<LedgerRow[] | null>(null);
  const [invoicesError, setInvoicesError] = useState<UiErrorState | null>(null);
  const [ledgerError, setLedgerError] = useState<UiErrorState | null>(null);

  const [pricingConfigOpen, setPricingConfigOpen] = useState(false);

  const [periodInput, setPeriodInput] = useState('');
  const [generatingInvoice, setGeneratingInvoice] = useState(false);
  const [generatedInvoice, setGeneratedInvoice] = useState<InvoiceResponse | null>(null);
  const [generateError, setGenerateError] = useState<UiErrorState | null>(null);

  const [createAccountOpen, setCreateAccountOpen] = useState(false);
  const [accountCode, setAccountCode] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('ASSET');
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [createdAccounts, setCreatedAccounts] = useState<AccountResponse[]>([]);
  const [createdAccountBanner, setCreatedAccountBanner] = useState<AccountResponse | null>(null);
  const [accountError, setAccountError] = useState<UiErrorState | null>(null);
  const [accountSummaryOpen, setAccountSummaryOpen] = useState(false);

  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<UiErrorState | null>(null);

  const [expandedEntryIds, setExpandedEntryIds] = useState<Record<string, boolean>>({});

  const loadBillingData = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);

    const [invoicesRes, ledgerRes] = await Promise.allSettled([
      apiClient.getInvoices(),
      apiClient.getLedger(),
    ]);

    if (seq !== requestSeqRef.current) {
      return;
    }

    if (invoicesRes.status === 'fulfilled') {
      setInvoices(invoicesRes.value.invoices);
      setInvoicesError(null);
    } else {
      setInvoicesError(toErrorState(invoicesRes.reason, 'INVOICES_ERROR'));
    }

    if (ledgerRes.status === 'fulfilled') {
      setLedgerEntries(ledgerRes.value.entries);
      setLedgerError(null);
    } else {
      setLedgerError(toErrorState(ledgerRes.reason, 'LEDGER_ERROR'));
    }

    setLoading(false);
  }, [apiClient]);

  useEffect(() => {
    void loadBillingData();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadBillingData]);

  async function handleGenerateInvoice(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (generatingInvoice) {
      return;
    }
    setGeneratingInvoice(true);
    setGenerateError(null);
    setGeneratedInvoice(null);

    const trimmedPeriod = periodInput.trim();
    try {
      const created = await apiClient.generateInvoice(
        trimmedPeriod.length > 0 ? trimmedPeriod : undefined,
      );
      setGeneratedInvoice(created);
      await loadBillingData();
    } catch (error) {
      setGenerateError(toErrorState(error, 'INVOICE_ERROR'));
    } finally {
      setGeneratingInvoice(false);
    }
  }

  async function handleCreateAccount(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (creatingAccount) {
      return;
    }
    setCreatingAccount(true);
    setAccountError(null);
    setCreatedAccountBanner(null);

    try {
      const created = await apiClient.createBillingAccount({
        code: accountCode.trim(),
        name: accountName.trim(),
        account_type: accountType,
      });
      setCreatedAccounts((prev) => {
        const filtered = prev.filter((item) => item.code !== created.code);
        return [...filtered, created];
      });
      setCreatedAccountBanner(created);
      setAccountCode('');
      setAccountName('');
    } catch (error) {
      setAccountError(toErrorState(error, 'ACCOUNT_ERROR'));
    } finally {
      setCreatingAccount(false);
    }
  }

  function handleDownloadJson(invoice: InvoiceResponse): void {
    setDownloadError(null);
    const filename = `invoice-${invoice.snapshot.period || invoice.id}.json`;
    const blob = new Blob([JSON.stringify(invoice.snapshot, null, 2)], {
      type: 'application/json',
    });
    triggerBlobDownload(blob, filename);
  }

  async function handleDownloadPdf(invoice: InvoiceResponse): Promise<void> {
    if (downloadingPdfId !== null) {
      return;
    }
    setDownloadingPdfId(invoice.id);
    setDownloadError(null);
    try {
      const pdfBlob = await apiClient.downloadInvoicePdf(invoice.id);
      triggerBlobDownload(pdfBlob, `invoice-${invoice.id}.pdf`);
    } catch (error) {
      setDownloadError(toErrorState(error, 'PDF_DOWNLOAD_ERROR'));
    } finally {
      setDownloadingPdfId(null);
    }
  }

  function toggleJournalEntry(entryId: string): void {
    setExpandedEntryIds((prev) => ({
      ...prev,
      [entryId]: !prev[entryId],
    }));
  }

  const latestInvoice = invoices !== null && invoices.length > 0 ? invoices[0] : undefined;
  const ledgerSummary = useMemo(
    () => (ledgerEntries !== null ? verifyLedgerBalance(ledgerEntries) : null),
    [ledgerEntries],
  );
  const groupedEntries = useMemo(
    () => (ledgerEntries !== null ? groupLedgerEntries(ledgerEntries) : []),
    [ledgerEntries],
  );

  const knownAccounts = useMemo<KnownAccountSummary[]>(() => {
    const merged = new Map<string, KnownAccountSummary>();

    if (ledgerEntries !== null) {
      for (const row of ledgerEntries) {
        if (row.account_code !== null && row.account_code.trim().length > 0) {
          const code = row.account_code.trim();
          if (!merged.has(code)) {
            merged.set(code, { code, source: 'ledger' });
          }
        }
      }
    }

    for (const acc of createdAccounts) {
      const existing = merged.get(acc.code);
      if (existing !== undefined) {
        merged.set(acc.code, {
          code: acc.code,
          name: acc.name,
          accountType: acc.accountType,
          source: 'both',
        });
      } else {
        merged.set(acc.code, {
          code: acc.code,
          name: acc.name,
          accountType: acc.accountType,
          source: 'created',
        });
      }
    }

    return Array.from(merged.values());
  }, [ledgerEntries, createdAccounts]);

  return (
    <div className="space-y-5">
      <section aria-label="Billing & Ledger" className="tp-island rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <GlassOrb tone="amber" active size="md" className="mt-1" />
            <div>
              <h1 className="text-base font-semibold tracking-tight text-slate-900">
                Billing &amp; Ledger
              </h1>
              <p className="mt-0.5 text-xs text-slate-600">
                Active plan snapshot, period invoicing, custom accounts, and immutable double-entry
                ledger.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadBillingData()}
            className="tp-nav-pill cursor-pointer rounded-xl border border-slate-900/10 bg-[#FAFBFD] px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.06)] hover:border-slate-900/20 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        <hr className="tp-hairline my-4" />

        <div className="tp-recessed rounded-xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium text-slate-600">
                Active Pricing Plan Snapshot
              </p>
              {latestInvoice !== undefined ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span className="rounded-md border border-slate-900/10 bg-[#FAFBFD] px-2 py-0.5 font-mono text-xs font-semibold text-slate-950">
                    {latestInvoice.snapshot.model}
                  </span>
                  <span className="text-xs text-slate-600">
                    Latest snapshot: {latestInvoice.snapshot.period} (
                    {latestInvoice.snapshot.currency_code})
                  </span>
                </div>
              ) : (
                invoices !== null && (
                  <p className="mt-1.5 text-xs text-slate-600">
                    No invoice snapshots yet — standalone pricing_plans endpoint is not exposed
                    in v0.1.0
                  </p>
                )
              )}
              {invoices === null && invoicesError === null && (
                <p className="mt-1.5 text-xs text-slate-500">Loading pricing snapshot...</p>
              )}
            </div>

            {latestInvoice !== undefined && (
              <button
                type="button"
                aria-expanded={pricingConfigOpen}
                onClick={() => setPricingConfigOpen((prev) => !prev)}
                className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
              >
                {pricingConfigOpen ? 'Hide pricing_config' : 'Inspect pricing_config'}
              </button>
            )}
          </div>

          {latestInvoice !== undefined && pricingConfigOpen && (
            <pre className="tp-drawer mt-3 overflow-x-auto rounded-lg border border-slate-900/[0.08] bg-[#FAFBFD] p-3 font-mono text-[11px] text-slate-800">
              {formatPrettyJson(JSON.stringify(latestInvoice.snapshot.pricing_config))}
            </pre>
          )}
        </div>

        <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
          <div className="mt-4 space-y-4">
            <form
              onSubmit={(event) => void handleGenerateInvoice(event)}
              className="tp-recessed flex flex-wrap items-end gap-3 rounded-xl p-4"
            >
              <div className="min-w-[220px] flex-1 space-y-1">
                <label
                  htmlFor="tp-billing-period"
                  className="block text-xs font-medium text-slate-700"
                >
                  Billing period (UTC)
                </label>
                <input
                  id="tp-billing-period"
                  name="period"
                  type="text"
                  value={periodInput}
                  onChange={(event) => setPeriodInput(event.target.value)}
                  placeholder="YYYY-MM (default current UTC)"
                  className="w-full rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </div>

              <button
                type="submit"
                disabled={generatingInvoice}
                className="tp-nav-pill cursor-pointer rounded-xl border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_4px_rgba(15,23,42,0.16)] hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {generatingInvoice ? 'Generating...' : 'Generate invoice'}
              </button>

              <button
                type="button"
                aria-expanded={createAccountOpen}
                onClick={() => setCreateAccountOpen((prev) => !prev)}
                className="tp-nav-pill cursor-pointer rounded-xl border border-slate-900/10 bg-[#FAFBFD] px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
              >
                Create Account
              </button>
            </form>

            {generatedInvoice !== null && (
              <div
                role="status"
                aria-label="Invoice generated"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-900/15 bg-emerald-50/80 px-4 py-3 text-xs text-emerald-950"
              >
                <div className="flex items-center gap-2.5">
                  <GlassOrb tone="emerald" active size="sm" />
                  <span className="font-semibold">Invoice generated</span>
                  <span className="font-mono text-[11px] text-emerald-900">
                    {generatedInvoice.id}
                  </span>
                  <span className="text-emerald-800">
                    ({generatedInvoice.snapshot.period})
                  </span>
                </div>
                <span className="tabular-nums font-mono font-semibold text-emerald-950">
                  {formatMinorCurrency(
                    generatedInvoice.totalMinor,
                    generatedInvoice.snapshot.currency_code,
                  )}
                </span>
              </div>
            )}

            {generateError !== null && <InlineErrorBanner error={generateError} />}

            {createAccountOpen && (
              <form
                aria-label="Create custom ledger account"
                onSubmit={(event) => void handleCreateAccount(event)}
                className="tp-drawer tp-recessed space-y-3 rounded-xl p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-900">
                    Create Custom Ledger Account
                  </p>
                  <span className="font-mono text-[10px] text-slate-500">
                    POST /admin/billing/accounts
                  </span>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="tp-account-code"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Account code
                    </label>
                    <input
                      id="tp-account-code"
                      name="code"
                      type="text"
                      required
                      value={accountCode}
                      onChange={(event) => setAccountCode(event.target.value)}
                      placeholder="TAX_LIABILITY"
                      className="w-full rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="tp-account-name"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Account name
                    </label>
                    <input
                      id="tp-account-name"
                      name="name"
                      type="text"
                      required
                      value={accountName}
                      onChange={(event) => setAccountName(event.target.value)}
                      placeholder="Sales Tax Payable"
                      className="w-full rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="tp-account-type"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Account type
                    </label>
                    <select
                      id="tp-account-type"
                      name="account_type"
                      value={accountType}
                      onChange={(event) => setAccountType(event.target.value as AccountType)}
                      className="w-full rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900/30 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                    >
                      {ACCOUNT_TYPE_OPTIONS.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={creatingAccount}
                    className="tp-nav-pill cursor-pointer rounded-xl border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {creatingAccount ? 'Creating...' : 'Create account'}
                  </button>
                </div>

                {createdAccountBanner !== null && (
                  <div
                    role="status"
                    className="flex items-center gap-2 rounded-lg border border-emerald-900/15 bg-emerald-50/80 px-3 py-2 text-xs text-emerald-950"
                  >
                    <GlassOrb tone="emerald" active size="sm" />
                    <span>
                      Created account{' '}
                      <span className="font-mono font-semibold">
                        {createdAccountBanner.code}
                      </span>{' '}
                      ({createdAccountBanner.name} · {createdAccountBanner.accountType})
                    </span>
                  </div>
                )}

                {accountError !== null && <InlineErrorBanner error={accountError} />}
              </form>
            )}
          </div>
        </RbacGate>
      </section>

      <section aria-label="Invoices" className="tp-island rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Invoices &amp; Statements
          </h2>
          <span className="font-mono text-[10px] text-slate-500">
            GET /admin/billing/invoices
          </span>
        </div>

        <hr className="tp-hairline my-4" />

        {invoicesError !== null && (
          <div className="mb-4">
            <InlineErrorBanner error={invoicesError} />
          </div>
        )}

        {downloadError !== null && (
          <div className="mb-4">
            <InlineErrorBanner error={downloadError} />
          </div>
        )}

        {invoices === null ? (
          invoicesError === null && (
            <p className="text-xs text-slate-500">Loading invoices...</p>
          )
        ) : invoices.length === 0 ? (
          <p className="text-xs text-slate-500">No invoices generated yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/[0.08] text-[11px] font-semibold text-slate-500">
                  <th className="py-2 pr-4">Period</th>
                  <th className="py-2 pr-4">Model</th>
                  <th className="py-2 pr-4 text-right">Usage</th>
                  <th className="py-2 pr-4 text-right">Base</th>
                  <th className="py-2 pr-4 text-right">Usage Fee</th>
                  <th className="py-2 pr-4 text-right">Total</th>
                  <th className="py-2 text-right">Downloads</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/[0.06]">
                {invoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td className="tabular-nums py-2.5 pr-4 font-mono font-medium text-slate-900">
                      {invoice.snapshot.period}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-slate-700">
                      {invoice.snapshot.model}
                    </td>
                    <td className="tabular-nums py-2.5 pr-4 text-right font-mono text-slate-800">
                      {formatInteger(invoice.snapshot.usage_quantity)}
                    </td>
                    <td className="tabular-nums py-2.5 pr-4 text-right font-mono text-slate-800">
                      {formatMinorCurrency(
                        invoice.snapshot.base_minor,
                        invoice.snapshot.currency_code,
                      )}
                    </td>
                    <td className="tabular-nums py-2.5 pr-4 text-right font-mono text-slate-800">
                      {formatMinorCurrency(
                        invoice.snapshot.usage_minor,
                        invoice.snapshot.currency_code,
                      )}
                    </td>
                    <td className="tabular-nums py-2.5 pr-4 text-right font-mono font-semibold text-slate-950">
                      {formatMinorCurrency(
                        invoice.totalMinor,
                        invoice.snapshot.currency_code,
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDownloadJson(invoice)}
                          className="tp-nav-pill cursor-pointer rounded-md border border-slate-900/10 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
                        >
                          Download JSON
                        </button>
                        <button
                          type="button"
                          disabled={downloadingPdfId === invoice.id}
                          onClick={() => void handleDownloadPdf(invoice)}
                          className="tp-nav-pill cursor-pointer rounded-md border border-slate-900/10 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-slate-900/20 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {downloadingPdfId === invoice.id ? 'Downloading...' : 'Download PDF'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        aria-label="Immutable Double-Entry Journal"
        className="tp-island rounded-2xl p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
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
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Immutable Double-Entry Journal
            </h2>
          </div>

          {ledgerSummary !== null && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="tabular-nums font-semibold text-slate-900">
                {ledgerSummary.empty
                  ? 'No entries yet'
                  : ledgerSummary.balanced
                    ? `Balanced (${formatInteger(ledgerSummary.entryCount)} entries · ${formatInteger(ledgerSummary.lineCount)} lines)`
                    : 'Imbalance detected'}
              </span>
              <span className="tabular-nums font-mono text-[11px] text-slate-600">
                Debits: {formatInteger(ledgerSummary.totalDebitMinor)} · Credits:{' '}
                {formatInteger(ledgerSummary.totalCreditMinor)}
              </span>
            </div>
          )}
        </div>

        {knownAccounts.length > 0 && (
          <div className="mt-3">
            <button
              type="button"
              aria-expanded={accountSummaryOpen}
              onClick={() => setAccountSummaryOpen((prev) => !prev)}
              className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
            >
              {accountSummaryOpen
                ? 'Hide account codes'
                : `Account codes (${formatInteger(knownAccounts.length)})`}
            </button>

            {accountSummaryOpen && (
              <ul className="tp-recessed mt-2 flex flex-wrap gap-2 rounded-xl p-3">
                {knownAccounts.map((acc) => (
                  <li
                    key={acc.code}
                    className="rounded-md border border-slate-900/[0.08] bg-[#FAFBFD] px-2.5 py-1 font-mono text-[11px] text-slate-800"
                  >
                    <span>{acc.code}</span>
                    {acc.accountType !== undefined && (
                      <span className="ml-1.5 text-[10px] text-slate-500">
                        ({acc.accountType})
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <hr className="tp-hairline my-4" />

        {ledgerError !== null && (
          <div className="mb-4">
            <InlineErrorBanner error={ledgerError} />
          </div>
        )}

        {ledgerEntries === null ? (
          ledgerError === null && (
            <p className="text-xs text-slate-500">Loading ledger entries...</p>
          )
        ) : groupedEntries.length === 0 ? (
          <p className="text-xs text-slate-500">No journal entries recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/[0.08] text-[11px] font-semibold text-slate-500">
                  <th className="py-2 pr-4">Occurred (UTC)</th>
                  <th className="py-2 pr-4">Entry Type</th>
                  <th className="py-2 pr-4">Entry ID</th>
                  <th className="py-2 pr-4 text-right">Debits (minor)</th>
                  <th className="py-2 pr-4 text-right">Credits (minor)</th>
                  <th className="py-2 pr-4">Check</th>
                  <th className="py-2 text-right">Lines</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/[0.06]">
                {groupedEntries.map((entry) => {
                  const isExpanded = Boolean(expandedEntryIds[entry.entry_id]);
                  return (
                    <Fragment key={entry.entry_id}>
                      <tr
                        onClick={() => toggleJournalEntry(entry.entry_id)}
                        className="cursor-pointer transition-colors hover:bg-slate-900/[0.025]"
                      >
                        <td className="tabular-nums py-2.5 pr-4 font-mono text-slate-700">
                          {entry.occurred_at}
                        </td>
                        <td className="py-2.5 pr-4 font-mono font-medium text-slate-900">
                          {entry.entry_type}
                        </td>
                        <td className="py-2.5 pr-4 font-mono text-slate-600">
                          {entry.entry_id}
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 text-right font-mono font-semibold text-slate-900">
                          {formatInteger(entry.totalDebitMinor)}
                        </td>
                        <td className="tabular-nums py-2.5 pr-4 text-right font-mono font-semibold text-slate-900">
                          {formatInteger(entry.totalCreditMinor)}
                        </td>
                        <td className="py-2.5 pr-4">
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-700">
                            <GlassOrb
                              tone={entry.balanced ? 'emerald' : 'rose'}
                              active
                              size="sm"
                            />
                            <span>{entry.balanced ? 'Balanced' : 'Imbalanced'}</span>
                          </span>
                        </td>
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleJournalEntry(entry.entry_id);
                            }}
                            className="tp-nav-pill cursor-pointer rounded-md border border-slate-900/10 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:border-slate-900/20 hover:text-slate-950"
                          >
                            {isExpanded
                              ? 'Hide lines'
                              : `Lines (${formatInteger(entry.lines.length)})`}
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={7} className="pb-3 pt-1">
                            <div className="tp-drawer tp-recessed rounded-xl p-3.5">
                              <table className="w-full border-collapse text-left text-[11px]">
                                <thead>
                                  <tr className="border-b border-slate-900/[0.08] font-semibold text-slate-500">
                                    <th className="py-1.5 pr-4">Account</th>
                                    <th className="py-1.5 pr-4">Entry ID</th>
                                    <th className="py-1.5 pr-4 text-right">Debit (minor)</th>
                                    <th className="py-1.5 text-right">Credit (minor)</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-900/[0.06]">
                                  {entry.lines.map((line, index) => (
                                    <tr
                                      key={`${line.entry_id}:${line.account_code ?? 'none'}:${index}`}
                                    >
                                      <td className="py-1.5 pr-4 font-mono font-medium text-slate-900">
                                        {line.account_code ?? '--'}
                                      </td>
                                      <td className="py-1.5 pr-4 font-mono text-slate-600">
                                        {line.entry_id}
                                      </td>
                                      <td className="tabular-nums py-1.5 pr-4 text-right font-mono text-slate-800">
                                        {formatInteger(line.debit_minor)}
                                      </td>
                                      <td className="tabular-nums py-1.5 text-right font-mono text-slate-800">
                                        {formatInteger(line.credit_minor)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
