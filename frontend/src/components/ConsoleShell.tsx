import { useEffect, useState, type ReactElement } from 'react';
import type { JwtClaims, NavView } from '../api/types';
import { RbacGate, isViewer } from '../auth/rbac';
import { GlassOrb, type GlassOrbTone } from './GlassOrb';
import { TopNav } from './TopNav';

export interface ConsoleShellProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  claims: JwtClaims;
  onLogout: () => void;
}

type SettingsSubTab = 'secrets' | 'limits' | 'team';

interface ViewDescriptor {
  title: string;
  subtitle: string;
  phaseLabel: string;
  orbTone: GlassOrbTone;
  slots: readonly { label: string; endpoint: string }[];
  scopeSummary: string;
  endpoints: readonly string[];
}

const VIEW_DESCRIPTORS: Record<Exclude<NavView, 'settings'>, ViewDescriptor> = {
  overview: {
    title: 'Overview & Telemetry',
    subtitle: 'Live control-plane telemetry, rate-limit latency, and Redis mode status.',
    phaseLabel: 'Scheduled F1-T2',
    orbTone: 'emerald',
    slots: [
      { label: 'Request Throughput', endpoint: 'GET /admin/telemetry/overview' },
      { label: 'Rate-Limit Latency (p50 / p95)', endpoint: 'GET /admin/telemetry/overview' },
      { label: 'Quota Burn & 429 Hit Rate', endpoint: 'GET /admin/telemetry/overview' },
      { label: 'Redis Health & Mode', endpoint: 'GET /healthz' },
    ],
    scopeSummary:
      'Streams tenant-scoped throughput, percentile rate-limit latency, monthly quota utilization, HTTP 429 rejection rates, and Redis circuit-breaker health without fabricated defaults.',
    endpoints: ['GET /admin/telemetry/overview', 'GET /healthz'],
  },
  usage: {
    title: 'Usage & Events',
    subtitle: 'Idempotent usage event stream, deduplication telemetry, and UTC rollups.',
    phaseLabel: 'Scheduled F1-T2',
    orbTone: 'slate',
    slots: [
      { label: 'Filterable Event Feed', endpoint: 'GET /admin/usage/events' },
      { label: 'Deduplication Ratio', endpoint: 'GET /admin/usage/events' },
      { label: 'Hourly & Daily Rollups', endpoint: 'GET /admin/usage/rollups' },
    ],
    scopeSummary:
      'Displays filterable usage events keyed by idempotency guarantees alongside immutable hourly and daily BIGINT rollup tables.',
    endpoints: ['GET /admin/usage/events', 'GET /admin/usage/rollups'],
  },
  billing: {
    title: 'Billing & Ledger',
    subtitle: 'Double-entry journal entries, active plan pricing, and deterministic invoices.',
    phaseLabel: 'Scheduled F1-T3',
    orbTone: 'amber',
    slots: [
      { label: 'Active Pricing Plan', endpoint: 'GET /admin/billing/invoices' },
      { label: 'Double-Entry Journal', endpoint: 'GET /admin/billing/ledger' },
      { label: 'Invoices & Statements', endpoint: 'POST /admin/billing/invoices/generate' },
    ],
    scopeSummary:
      'Presents fixed-point minor-unit ledger postings (debits equal credits), period invoices, OWNER/ADMIN manual invoice triggers, and JSON/PDF statement exports.',
    endpoints: [
      'GET /admin/billing/ledger',
      'GET /admin/billing/invoices',
      'POST /admin/billing/invoices/generate',
      'GET /admin/billing/invoices/{id}/pdf',
    ],
  },
  webhooks: {
    title: 'Webhooks & DLQ',
    subtitle: 'Signed webhook endpoints, delivery state, and dead-letter replay controls.',
    phaseLabel: 'Scheduled F1-T3',
    orbTone: 'rose',
    slots: [
      { label: 'Registered Endpoints', endpoint: 'GET /admin/webhooks/endpoints' },
      { label: 'Delivery Attempts', endpoint: 'GET /admin/webhooks/dlq' },
      { label: 'DLQ Payload Inspector & Replay', endpoint: 'POST /admin/webhooks/dlq/{id}/replay' },
    ],
    scopeSummary:
      'Provides endpoint registration, delivery inspection, inline dead-letter payload editing, and one-click replay gated to OWNER and ADMIN operators.',
    endpoints: [
      'GET /admin/webhooks/endpoints',
      'POST /admin/webhooks/endpoints',
      'DELETE /admin/webhooks/endpoints',
      'GET /admin/webhooks/dlq',
      'PUT /admin/webhooks/dlq/{id}',
      'POST /admin/webhooks/dlq/{id}/replay',
    ],
  },
};

interface ScopeDrawerProps {
  viewKey: string;
  summary: string;
  endpoints: readonly string[];
}

function ScopeDrawer({ viewKey, summary, endpoints }: ScopeDrawerProps): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const panelId = `tp-scope-drawer-${viewKey}`;

  return (
    <div className="mt-4">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((prev) => !prev)}
        className="tp-nav-pill inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-900/10 bg-white/80 px-3 py-1.5 text-[11px] font-semibold text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] hover:border-slate-900/20 hover:text-slate-950"
      >
        <GlassOrb tone={expanded ? 'emerald' : 'slate'} active={expanded} size="sm" />
        <span>{expanded ? 'Hide Data Scope' : 'Inspect Data Scope'}</span>
      </button>

      {expanded && (
        <div
          id={panelId}
          className="tp-drawer tp-recessed mt-3 rounded-xl p-4 text-xs text-slate-700"
        >
          <p className="leading-relaxed text-slate-700">{summary}</p>
          <hr className="tp-hairline my-3" />
          <div className="space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Authoritative Control-Plane Endpoints
            </p>
            <ul className="flex flex-wrap gap-1.5">
              {endpoints.map((endpoint) => (
                <li
                  key={endpoint}
                  className="rounded-md border border-slate-900/[0.08] bg-[#FAFBFD] px-2 py-0.5 font-mono text-[11px] text-slate-800"
                >
                  {endpoint}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

export function ConsoleShell({
  activeView,
  onSelectView,
  claims,
  onLogout,
}: ConsoleShellProps): ReactElement {
  const viewerOnly = isViewer(claims.role);
  const [settingsTab, setSettingsTab] = useState<SettingsSubTab>(() =>
    viewerOnly ? 'team' : 'secrets',
  );

  useEffect(() => {
    if (viewerOnly && settingsTab !== 'team') {
      setSettingsTab('team');
    }
  }, [viewerOnly, settingsTab]);

  const activeSettingsTab: SettingsSubTab = viewerOnly ? 'team' : settingsTab;
  const tenantPrefix = claims.tenant_id.slice(0, 8);

  return (
    <div className="tp-canvas min-h-screen pb-12">
      <TopNav
        activeView={activeView}
        onSelectView={onSelectView}
        claims={claims}
        onLogout={onLogout}
      />

      <main className="mx-auto mt-6 w-full max-w-7xl space-y-5 px-4 sm:px-6">
        <section
          aria-label="Workspace identity summary"
          className="tp-island rounded-2xl px-5 py-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <GlassOrb tone="emerald" active size="md" />
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Tenant Workspace
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-800">
                  <span className="font-mono font-semibold text-slate-950">
                    {tenantPrefix}
                  </span>
                  <span aria-hidden="true" className="text-slate-300">
                    /
                  </span>
                  <span className="font-medium text-slate-700">{claims.sub}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="rounded-lg border border-slate-900/[0.08] bg-slate-100/80 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-slate-700">
                Role: {claims.role}
              </span>
            </div>
          </div>
        </section>

        {activeView !== 'settings' ? (
          <ViewPlaceholder view={activeView} />
        ) : (
          <SettingsShell
            claims={claims}
            tenantPrefix={tenantPrefix}
            activeTab={activeSettingsTab}
            onSelectTab={setSettingsTab}
          />
        )}
      </main>
    </div>
  );
}

interface ViewPlaceholderProps {
  view: Exclude<NavView, 'settings'>;
}

function ViewPlaceholder({ view }: ViewPlaceholderProps): ReactElement {
  const descriptor = VIEW_DESCRIPTORS[view];

  return (
    <section aria-label={descriptor.title} className="tp-island rounded-2xl p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <GlassOrb tone={descriptor.orbTone} active size="md" className="mt-1" />
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-900">
              {descriptor.title}
            </h1>
            <p className="mt-0.5 text-xs text-slate-600">{descriptor.subtitle}</p>
          </div>
        </div>
        <span className="rounded-lg border border-slate-900/[0.08] bg-slate-100/80 px-2.5 py-1 text-[11px] font-medium text-slate-600">
          {descriptor.phaseLabel}
        </span>
      </div>

      <hr className="tp-hairline my-5" />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {descriptor.slots.map((slot) => (
          <div
            key={slot.label}
            className="tp-recessed flex flex-col justify-between rounded-xl p-4"
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {slot.label}
            </p>
            <p className="mt-3 font-mono text-sm font-semibold text-slate-400">--</p>
            <p className="mt-2 font-mono text-[10px] text-slate-500">{slot.endpoint}</p>
          </div>
        ))}
      </div>

      <ScopeDrawer
        key={view}
        viewKey={view}
        summary={descriptor.scopeSummary}
        endpoints={descriptor.endpoints}
      />
    </section>
  );
}

interface SettingsShellProps {
  claims: JwtClaims;
  tenantPrefix: string;
  activeTab: SettingsSubTab;
  onSelectTab: (tab: SettingsSubTab) => void;
}

function SettingsShell({
  claims,
  tenantPrefix,
  activeTab,
  onSelectTab,
}: SettingsShellProps): ReactElement {
  return (
    <section aria-label="Settings and Secrets" className="tp-island rounded-2xl p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <GlassOrb tone="slate" active size="md" className="mt-1" />
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-900">
              Settings &amp; Secrets
            </h1>
            <p className="mt-0.5 text-xs text-slate-600">
              RBAC-governed workspace configuration, credential lifecycle, and quota bounds.
            </p>
          </div>
        </div>
        <span className="rounded-lg border border-slate-900/[0.08] bg-slate-100/80 px-2.5 py-1 text-[11px] font-medium text-slate-600">
          Scheduled F1-T4
        </span>
      </div>

      <hr className="tp-hairline my-5" />

      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex flex-wrap items-center gap-1.5 rounded-xl bg-slate-900/[0.045] p-1"
      >
        <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'secrets'}
            onClick={() => onSelectTab('secrets')}
            className={
              activeTab === 'secrets'
                ? 'tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-xs font-semibold text-slate-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.08)]'
                : 'tp-nav-pill cursor-pointer rounded-lg border border-transparent px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-white/60 hover:text-slate-900'
            }
          >
            Secrets &amp; API Keys
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'limits'}
            onClick={() => onSelectTab('limits')}
            className={
              activeTab === 'limits'
                ? 'tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-xs font-semibold text-slate-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.08)]'
                : 'tp-nav-pill cursor-pointer rounded-lg border border-transparent px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-white/60 hover:text-slate-900'
            }
          >
            Rate Limits &amp; Quotas
          </button>
        </RbacGate>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'team'}
          onClick={() => onSelectTab('team')}
          className={
            activeTab === 'team'
              ? 'tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-xs font-semibold text-slate-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.08)]'
              : 'tp-nav-pill cursor-pointer rounded-lg border border-transparent px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-white/60 hover:text-slate-900'
          }
        >
          Workspace &amp; Team
        </button>
      </div>

      <div className="mt-4">
        <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
          {activeTab === 'secrets' && (
            <div role="tabpanel" aria-label="Secrets and API Keys" className="space-y-4">
              <div className="tp-recessed rounded-xl p-4">
                <div className="flex items-center gap-2">
                  <GlassOrb tone="amber" active size="sm" />
                  <h2 className="text-xs font-semibold text-slate-900">
                    API Key Lifecycle (OWNER / ADMIN)
                  </h2>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  Key prefix listing, new key issuance with a one-time secret copy modal, and
                  revocation controls will wire here in F1-T4. Plaintext credentials are never
                  persisted or re-displayed.
                </p>
              </div>
              <ScopeDrawer
                viewKey="settings-secrets"
                summary="Manages data-plane credentials via prefix-indexed lookups and salted SHA-256 verification on the backend."
                endpoints={[
                  'GET /admin/settings/api-keys',
                  'POST /admin/settings/api-keys',
                  'DELETE /admin/settings/api-keys',
                ]}
              />
            </div>
          )}

          {activeTab === 'limits' && (
            <div role="tabpanel" aria-label="Rate Limits and Quotas" className="space-y-4">
              <div className="tp-recessed rounded-xl p-4">
                <div className="flex items-center gap-2">
                  <GlassOrb tone="emerald" active size="sm" />
                  <h2 className="text-xs font-semibold text-slate-900">
                    Burst &amp; Monthly Quota Ceilings (OWNER / ADMIN)
                  </h2>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  Integer token-bucket burst capacity, refill velocity, and monthly quota ceiling
                  controls will wire here in F1-T4.
                </p>
              </div>
              <ScopeDrawer
                viewKey="settings-limits"
                summary="Configures atomic Redis Lua rate-limit thresholds and monthly quota ceilings for the authenticated tenant."
                endpoints={['GET /admin/settings/limits', 'PUT /admin/settings/limits']}
              />
            </div>
          )}
        </RbacGate>

        {activeTab === 'team' && (
          <div role="tabpanel" aria-label="Workspace and Team" className="space-y-4">
            <div className="tp-recessed rounded-xl p-4">
              <div className="flex items-center gap-2">
                <GlassOrb tone="slate" active size="sm" />
                <h2 className="text-xs font-semibold text-slate-900">
                  Workspace &amp; Team Context
                </h2>
              </div>
              <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
                <div className="rounded-lg border border-slate-900/[0.08] bg-[#FAFBFD] p-3">
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Tenant Prefix
                  </dt>
                  <dd className="mt-1 font-mono font-semibold text-slate-900">{tenantPrefix}</dd>
                </div>
                <div className="rounded-lg border border-slate-900/[0.08] bg-[#FAFBFD] p-3">
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Signed-In Principal
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">{claims.sub}</dd>
                </div>
                <div className="rounded-lg border border-slate-900/[0.08] bg-[#FAFBFD] p-3">
                  <dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Effective Role
                  </dt>
                  <dd className="mt-1 font-semibold text-slate-900">{claims.role}</dd>
                </div>
              </dl>
              {isViewer(claims.role) && (
                <p className="mt-3 text-[11px] text-slate-600">
                  Read-only VIEWER session: Secrets, API keys, and rate-limit configuration are
                  restricted to OWNER and ADMIN roles.
                </p>
              )}
            </div>
            <ScopeDrawer
              viewKey="settings-team"
              summary="Workspace currency display, member roster, and OWNER-gated role updates arrive in F1-T4 once backend membership contracts are verified."
              endpoints={['JWT Session Claims (sub, tenant_id, role)']}
            />
          </div>
        )}
      </div>
    </section>
  );
}
