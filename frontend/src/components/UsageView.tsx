import {
  AlertCircle,
  BarChart3,
  ChevronDown,
  Filter,
  Info,
  RotateCcw,
  Rows3,
  SlidersHorizontal,
} from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { ApiError } from '../api/client';
import type {
  RollupGranularity,
  UsageEventItem,
  UsageQueryParams,
  UsageRollupItem,
} from '../api/types';
import { useAuth } from '../auth/AuthContext';
import {
  formatInteger,
  formatPrettyJson,
  toBigIntStrict,
  toUtcIsoInstant,
} from '../lib/format';

type LimitOption = 100 | 250 | 500;

interface UiErrorState {
  code: string;
  message: string;
  requestId?: string;
}

const LIMIT_OPTIONS: readonly LimitOption[] = [100, 250, 500];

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

function parseLimitOption(raw: string): LimitOption {
  if (raw === '250') {
    return 250;
  }
  if (raw === '500') {
    return 500;
  }
  return 100;
}

interface FilterValues {
  metricName: string;
  fromInput: string;
  toInput: string;
  granularity: RollupGranularity;
  limit: LimitOption;
}

export function UsageView(): ReactElement {
  const { apiClient } = useAuth();
  const requestSeqRef = useRef(0);

  const [metricName, setMetricName] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [granularity, setGranularity] = useState<RollupGranularity>('hour');
  const [limit, setLimit] = useState<LimitOption>(100);

  const [loading, setLoading] = useState(true);
  const [events, setEvents] = useState<UsageEventItem[]>([]);
  const [rollups, setRollups] = useState<UsageRollupItem[]>([]);
  const [expandedEventIds, setExpandedEventIds] = useState<Record<string, boolean>>({});
  const [errorState, setErrorState] = useState<UiErrorState | null>(null);

  const fetchUsageData = useCallback(
    async (filters: FilterValues) => {
      let fromIso: string | undefined;
      let toIso: string | undefined;
      try {
        fromIso = toUtcIsoInstant(filters.fromInput);
        toIso = toUtcIsoInstant(filters.toInput);
      } catch (err) {
        setErrorState({
          code: 'INVALID_USAGE_FILTER',
          message: err instanceof Error ? err.message : 'Invalid UTC timestamp filter',
        });
        setLoading(false);
        return;
      }

      if (
        fromIso !== undefined &&
        toIso !== undefined &&
        Date.parse(fromIso) > Date.parse(toIso)
      ) {
        setErrorState({
          code: 'INVALID_USAGE_FILTER',
          message: 'from must not be after to',
        });
        setLoading(false);
        return;
      }

      const seq = ++requestSeqRef.current;
      setLoading(true);
      setErrorState(null);

      const trimmedMetric = filters.metricName.trim();
      const baseParams: UsageQueryParams = {
        ...(trimmedMetric.length > 0 ? { metric_name: trimmedMetric } : {}),
        ...(fromIso !== undefined ? { from: fromIso } : {}),
        ...(toIso !== undefined ? { to: toIso } : {}),
        limit: filters.limit,
      };

      const [eventsRes, rollupsRes] = await Promise.allSettled([
        apiClient.getUsageEvents(baseParams),
        apiClient.getUsageRollups({
          ...baseParams,
          granularity: filters.granularity,
        }),
      ]);

      if (seq !== requestSeqRef.current) {
        return;
      }

      if (eventsRes.status === 'fulfilled') {
        setEvents(eventsRes.value.events);
      }
      if (rollupsRes.status === 'fulfilled') {
        setRollups(rollupsRes.value.rollups);
      }

      if (eventsRes.status === 'rejected') {
        setErrorState(toErrorState(eventsRes.reason, 'USAGE_EVENTS_ERROR'));
      } else if (rollupsRes.status === 'rejected') {
        setErrorState(toErrorState(rollupsRes.reason, 'USAGE_ROLLUPS_ERROR'));
      }

      setLoading(false);
    },
    [apiClient],
  );

  useEffect(() => {
    void fetchUsageData({
      metricName: '',
      fromInput: '',
      toInput: '',
      granularity: 'hour',
      limit: 100,
    });
    return () => {
      requestSeqRef.current += 1;
    };
  }, [fetchUsageData]);

  function handleApply(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void fetchUsageData({
      metricName,
      fromInput,
      toInput,
      granularity,
      limit,
    });
  }

  function handleReset(): void {
    setMetricName('');
    setFromInput('');
    setToInput('');
    setGranularity('hour');
    setLimit(100);
    setExpandedEventIds({});
    void fetchUsageData({
      metricName: '',
      fromInput: '',
      toInput: '',
      granularity: 'hour',
      limit: 100,
    });
  }

  function handleGranularityChange(nextGranularity: RollupGranularity): void {
    setGranularity(nextGranularity);
    void fetchUsageData({
      metricName,
      fromInput,
      toInput,
      granularity: nextGranularity,
      limit,
    });
  }

  function toggleEventDetails(id: string): void {
    setExpandedEventIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }

  const totalRollupUnits = rollups.reduce(
    (sum, item) => sum + toBigIntStrict(item.total_quantity),
    0n,
  );

  return (
    <div className="space-y-6">
      <section aria-label="Usage & Events" className="tp-island rounded-2xl p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-900/10 bg-slate-100/90 text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.95)]"
            >
              <SlidersHorizontal className="h-4 w-4" strokeWidth={2} />
            </span>
            <div>
              <h2 className="text-sm font-bold tracking-tight text-slate-950">
                Query &amp; Rollup Filters
              </h2>
              <p className="text-xs text-slate-600">
                Filterable raw usage stream and UTC aggregated BIGINT rollup buckets.
              </p>
            </div>
          </div>
          <span className="font-mono text-[11px] font-medium text-slate-500">
            /admin/usage/events · /rollups
          </span>
        </div>

        <hr className="tp-hairline my-4" />

        <form onSubmit={handleApply} className="grid gap-3.5 md:grid-cols-12 md:items-end">
          <div className="space-y-1.5 md:col-span-3">
            <label
              htmlFor="tp-usage-metric"
              className="block text-xs font-semibold text-slate-700"
            >
              Metric name
            </label>
            <input
              id="tp-usage-metric"
              name="metric_name"
              type="text"
              value={metricName}
              onChange={(event) => setMetricName(event.target.value)}
              placeholder="api.requests"
              className="tp-input w-full rounded-xl px-3 py-2 font-mono text-xs text-slate-950 placeholder:text-slate-400"
            />
          </div>

          <div className="space-y-1.5 md:col-span-3">
            <label
              htmlFor="tp-usage-from"
              className="block text-xs font-semibold text-slate-700"
            >
              From (UTC)
            </label>
            <input
              id="tp-usage-from"
              name="from"
              type="text"
              value={fromInput}
              onChange={(event) => setFromInput(event.target.value)}
              placeholder="2026-12-01T00:00:00Z"
              className="tp-input w-full rounded-xl px-3 py-2 font-mono text-xs text-slate-950 placeholder:text-slate-400"
            />
          </div>

          <div className="space-y-1.5 md:col-span-3">
            <label
              htmlFor="tp-usage-to"
              className="block text-xs font-semibold text-slate-700"
            >
              To (UTC)
            </label>
            <input
              id="tp-usage-to"
              name="to"
              type="text"
              value={toInput}
              onChange={(event) => setToInput(event.target.value)}
              placeholder="2026-12-31T23:59:59Z"
              className="tp-input w-full rounded-xl px-3 py-2 font-mono text-xs text-slate-950 placeholder:text-slate-400"
            />
          </div>

          <div className="space-y-1.5 md:col-span-3">
            <span className="block text-xs font-semibold text-slate-700">
              Rollup granularity
            </span>
            <div
              role="group"
              aria-label="Rollup granularity"
              className="tp-droplet-track flex items-center gap-1 rounded-xl p-1"
            >
              <button
                type="button"
                aria-pressed={granularity === 'hour'}
                onClick={() => handleGranularityChange('hour')}
                className={
                  granularity === 'hour'
                    ? 'tp-nav-pill flex-1 cursor-pointer rounded-lg border border-slate-900/12 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_6px_-2px_rgba(15,23,42,0.16)]'
                    : 'tp-nav-pill flex-1 cursor-pointer rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900'
                }
              >
                Hourly
              </button>
              <button
                type="button"
                aria-pressed={granularity === 'day'}
                onClick={() => handleGranularityChange('day')}
                className={
                  granularity === 'day'
                    ? 'tp-nav-pill flex-1 cursor-pointer rounded-lg border border-slate-900/12 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_6px_-2px_rgba(15,23,42,0.16)]'
                    : 'tp-nav-pill flex-1 cursor-pointer rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900'
                }
              >
                Daily
              </button>
            </div>
          </div>

          <div className="space-y-1.5 md:col-span-2">
            <label
              htmlFor="tp-usage-limit"
              className="block text-xs font-semibold text-slate-700"
            >
              Row limit
            </label>
            <select
              id="tp-usage-limit"
              name="limit"
              value={String(limit)}
              onChange={(event) => setLimit(parseLimitOption(event.target.value))}
              className="tp-input w-full rounded-xl px-3 py-2 font-mono text-xs text-slate-950"
            >
              {LIMIT_OPTIONS.map((option) => (
                <option key={option} value={String(option)}>
                  {option}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 md:col-span-10 md:justify-end">
            <button
              type="submit"
              disabled={loading}
              className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-950 bg-slate-950 px-4 py-2 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_4px_12px_-4px_rgba(15,23,42,0.4)] hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Filter aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
              <span>{loading ? 'Applying...' : 'Apply'}</span>
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-900/12 bg-white px-4 py-2 text-xs font-semibold text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_6px_-2px_rgba(15,23,42,0.12)] hover:border-slate-900/24 hover:text-slate-950"
            >
              <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 text-slate-500" strokeWidth={2} />
              <span>Reset</span>
            </button>
          </div>
        </form>

        <div className="tp-recessed mt-5 flex items-center gap-2.5 rounded-xl px-4 py-3 text-[11px] text-slate-700">
          <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" strokeWidth={2} />
          <span>
            Deduplication ratio: Not exposed by v0.1.0 API (duplicate drops are returned per
            POST /v1/events batch as {'{ accepted, duplicates }'})
          </span>
        </div>

        {errorState !== null && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-900/15 bg-rose-50/90 px-4 py-3 text-xs text-rose-950"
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
                    {errorState.code}
                  </span>
                  <span aria-hidden="true" className="text-rose-300">
                    ·
                  </span>
                  <span className="font-medium text-rose-900">{errorState.message}</span>
                </div>
                {errorState.requestId !== undefined && errorState.requestId.length > 0 && (
                  <p className="font-mono text-[10px] text-rose-700/90">
                    request_id: {errorState.requestId}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      <section
        aria-label="Aggregated Rollup Summary"
        className="tp-island rounded-2xl p-6 sm:p-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 aria-hidden="true" className="h-4 w-4 text-slate-500" strokeWidth={2} />
            <h2 className="text-sm font-bold tracking-tight text-slate-900">
              Aggregated Rollup Summary ({granularity === 'hour' ? 'Hourly' : 'Daily'})
            </h2>
          </div>
          <span className="tabular-nums font-mono text-xs font-semibold text-slate-800">
            Visible total: {formatInteger(totalRollupUnits)}
          </span>
        </div>

        <hr className="tp-hairline my-4" />

        {rollups.length === 0 ? (
          <p className="text-xs text-slate-500">
            {loading ? 'Loading rollup buckets...' : 'No rollup buckets match the current filters.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/[0.09] text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pr-4">Metric</th>
                  <th className="py-2.5 pr-4">Bucket (UTC)</th>
                  <th className="py-2.5 text-right">Total quantity</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/[0.06]">
                {rollups.map((row) => (
                  <tr
                    key={`${row.metric_name}:${row.bucket}`}
                    className="transition-colors hover:bg-slate-900/[0.025]"
                  >
                    <td className="py-3 pr-4 font-mono font-semibold text-slate-950">
                      {row.metric_name}
                    </td>
                    <td className="tabular-nums py-3 pr-4 font-mono text-slate-700">
                      {row.bucket}
                    </td>
                    <td className="tabular-nums py-3 text-right font-mono font-bold text-slate-950">
                      {formatInteger(row.total_quantity)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label="Raw Event Feed" className="tp-island rounded-2xl p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Rows3 aria-hidden="true" className="h-4 w-4 text-slate-500" strokeWidth={2} />
            <h2 className="text-sm font-bold tracking-tight text-slate-900">Raw Event Feed</h2>
          </div>
          <span className="tabular-nums font-mono text-xs text-slate-600">
            {formatInteger(events.length)} events shown
          </span>
        </div>

        <hr className="tp-hairline my-4" />

        {events.length === 0 ? (
          <p className="text-xs text-slate-500">
            {loading ? 'Loading raw events...' : 'No raw events match the current filters.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-900/[0.09] text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pr-4">Occurred (UTC)</th>
                  <th className="py-2.5 pr-4">Metric</th>
                  <th className="py-2.5 pr-4 text-right">Quantity</th>
                  <th className="py-2.5 text-right">Inspection</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/[0.06]">
                {events.map((item) => {
                  const isExpanded = Boolean(expandedEventIds[item.id]);
                  return (
                    <Fragment key={item.id}>
                      <tr
                        onClick={() => toggleEventDetails(item.id)}
                        className="cursor-pointer transition-colors hover:bg-slate-900/[0.025]"
                      >
                        <td className="tabular-nums py-3 pr-4 font-mono text-slate-700">
                          {item.occurred_at}
                        </td>
                        <td className="py-3 pr-4 font-mono font-semibold text-slate-950">
                          {item.metric_name}
                        </td>
                        <td className="tabular-nums py-3 pr-4 text-right font-mono font-bold text-slate-950">
                          {formatInteger(item.quantity)}
                        </td>
                        <td className="py-3 text-right">
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleEventDetails(item.id);
                            }}
                            className="tp-nav-pill inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-900/12 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.05)] hover:border-slate-900/24 hover:text-slate-950"
                          >
                            <span>{isExpanded ? 'Hide' : 'Details'}</span>
                            <ChevronDown
                              aria-hidden="true"
                              className={`h-3 w-3 text-slate-400 transition-transform duration-200 ${
                                isExpanded ? 'rotate-180' : ''
                              }`}
                              strokeWidth={2.2}
                            />
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={4} className="pb-3.5 pt-1">
                            <div className="tp-drawer tp-recessed space-y-2.5 rounded-xl p-4 text-[11px]">
                              <div className="grid gap-2 sm:grid-cols-2">
                                <div>
                                  <span className="font-semibold text-slate-500">Event ID:</span>{' '}
                                  <span className="font-mono text-slate-950">{item.id}</span>
                                </div>
                                <div>
                                  <span className="font-semibold text-slate-500">
                                    Ingested (created_at UTC):
                                  </span>{' '}
                                  <span className="tabular-nums font-mono text-slate-950">
                                    {item.created_at}
                                  </span>
                                </div>
                              </div>
                              <div>
                                <p className="font-semibold text-slate-500">Metadata JSON</p>
                                <pre className="mt-1.5 overflow-x-auto rounded-lg border border-slate-900/[0.09] bg-[#FAFBFD] p-3 font-mono text-[11px] text-slate-800">
                                  {formatPrettyJson(item.metadata)}
                                </pre>
                              </div>
                              <p className="text-[10px] text-slate-500">
                                idempotency_key is omitted in v0.1.0 EventView responses.
                              </p>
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
