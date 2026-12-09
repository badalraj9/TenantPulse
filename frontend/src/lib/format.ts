import type { LedgerRow } from '../api/types';

const MS_PER_DAY = 86_400_000;
const ISO_MINUTE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const ISO_INSTANT_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/i;

function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function toBigIntStrict(value: bigint | number | string): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error('Expected a finite safe integer value');
    }
    return BigInt(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error('Expected an integer string value');
    }
    return BigInt(trimmed);
  }
  throw new Error('Unsupported numeric value');
}

export function formatInteger(value: bigint | number | string): string {
  const n = toBigIntStrict(value);
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  return `${sign}${groupDigits(abs.toString())}`;
}

export function formatBasisPointsPercent(bps: bigint | number | string): string {
  const value = toBigIntStrict(bps);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const whole = abs / 100n;
  const frac = abs % 100n;
  return `${sign}${groupDigits(whole.toString())}.${frac.toString().padStart(2, '0')}%`;
}

export interface QuotaRatioDisplay {
  used: bigint;
  limit: bigint;
  remaining: bigint;
  percentLabel: string;
  barPercent: number;
  isColdStart: boolean;
}

export function formatQuotaRatio(
  remaining: bigint | number | string,
  limit: bigint | number | string,
): QuotaRatioDisplay {
  const rem = toBigIntStrict(remaining);
  const lim = toBigIntStrict(limit);

  if (lim <= 0n) {
    return {
      used: 0n,
      limit: lim,
      remaining: rem,
      percentLabel: '0.0%',
      barPercent: 0,
      isColdStart: true,
    };
  }

  const rawUsed = lim - rem;
  const used = rawUsed < 0n ? 0n : rawUsed;
  const tenths = (used * 1000n) / lim;
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const rawBar = (used * 100n) / lim;
  const clampedBar = rawBar > 100n ? 100n : rawBar < 0n ? 0n : rawBar;

  return {
    used,
    limit: lim,
    remaining: rem,
    percentLabel: `${groupDigits(whole.toString())}.${frac.toString()}%`,
    barPercent: Number(clampedBar),
    isColdStart: false,
  };
}

export function formatMinorCurrency(
  minor: bigint | number | string,
  currencyCode: string,
): string {
  const amount = toBigIntStrict(minor);
  const code = currencyCode.trim().toUpperCase() || 'USD';
  const sign = amount < 0n ? '-' : '';
  const abs = amount < 0n ? -amount : amount;
  const major = abs / 100n;
  const frac = abs % 100n;
  return `${code} ${sign}${groupDigits(major.toString())}.${frac.toString().padStart(2, '0')}`;
}

export interface LedgerBalanceSummary {
  totalDebitMinor: bigint;
  totalCreditMinor: bigint;
  lineCount: number;
  entryCount: number;
  balanced: boolean;
  empty: boolean;
}

export function verifyLedgerBalance(entries: readonly LedgerRow[]): LedgerBalanceSummary {
  let totalDebitMinor = 0n;
  let totalCreditMinor = 0n;
  const entryIds = new Set<string>();

  for (const row of entries) {
    totalDebitMinor += toBigIntStrict(row.debit_minor);
    totalCreditMinor += toBigIntStrict(row.credit_minor);
    entryIds.add(row.entry_id);
  }

  return {
    totalDebitMinor,
    totalCreditMinor,
    lineCount: entries.length,
    entryCount: entryIds.size,
    balanced: totalDebitMinor === totalCreditMinor,
    empty: entries.length === 0,
  };
}

export function getUtcMonthResetDays(now: Date = new Date()): {
  daysRemaining: number;
  periodLabel: string;
  countdownLabel: string;
} {
  const year = now.getUTCFullYear();
  const monthIndex = now.getUTCMonth();
  const dayOfMonth = now.getUTCDate();

  const todayUtcMs = Date.UTC(year, monthIndex, dayOfMonth);
  const nextMonthUtcMs = Date.UTC(year, monthIndex + 1, 1);
  const daysRemaining = Math.round((nextMonthUtcMs - todayUtcMs) / MS_PER_DAY);
  const periodLabel = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
  const unit = daysRemaining === 1 ? 'day' : 'days';

  return {
    daysRemaining,
    periodLabel,
    countdownLabel: `Resets in ${daysRemaining} ${unit} (UTC)`,
  };
}

export function toUtcIsoInstant(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) {
    return undefined;
  }

  let candidate: string;
  if (ISO_MINUTE_RE.test(trimmed)) {
    candidate = `${trimmed}:00Z`;
  } else if (ISO_INSTANT_RE.test(trimmed)) {
    candidate = trimmed;
  } else {
    throw new Error('Timestamp must be a valid UTC ISO-8601 instant');
  }

  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('Timestamp must be a valid UTC ISO-8601 instant');
  }

  const iso = parsed.toISOString();
  if (candidate.endsWith('Z') || candidate.endsWith('z')) {
    if (iso.slice(0, 10) !== candidate.slice(0, 10)) {
      throw new Error('Timestamp calendar date is invalid');
    }
  }

  return iso;
}

export function formatPrettyJson(raw: string | null | undefined): string {
  if (raw == null) {
    return '--';
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return '--';
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}
