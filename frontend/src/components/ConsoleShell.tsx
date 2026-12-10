import {
  ChevronDown,
  Gauge,
  KeyRound,
  Lock,
  Shield,
  Terminal,
  Users,
} from 'lucide-react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import type { JwtClaims, NavView } from '../api/types';
import { RbacGate, isViewer } from '../auth/rbac';
import { getViewDirection } from '../lib/dropletPhysics';
import { AmbientCanvas } from './AmbientCanvas';
import { BillingView } from './BillingView';
import { GlassOrb } from './GlassOrb';
import { OverviewView } from './OverviewView';
import { TopNav } from './TopNav';
import { UsageView } from './UsageView';
import { WebhooksView } from './WebhooksView';

export interface ConsoleShellProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  claims: JwtClaims;
  onLogout: () => void;
}

type SettingsSubTab = 'secrets' | 'limits' | 'team';

interface PageTransitionStageProps {
  direction: -1 | 0 | 1;
  viewKey: NavView;
  children: ReactNode;
}

const PAGE_ENTER_EASE = [0.22, 1, 0.36, 1] as const;
const PAGE_EXIT_EASE = [0.4, 0, 1, 1] as const;

function PageTransitionStage({
  direction,
  viewKey,
  children,
}: PageTransitionStageProps): ReactElement {
  const isPresent = useIsPresent();
  const shift = direction === 0 ? 28 : direction * 52;

  return (
    <motion.div
      data-testid={`page-stage-${viewKey}`}
      data-direction={String(direction)}
      aria-hidden={!isPresent}
      initial={{
        opacity: 0,
        x: shift,
        scale: 0.99,
      }}
      animate={{
        opacity: 1,
        x: 0,
        scale: 1,
        transition: {
          duration: 0.3,
          delay: 0.05,
          ease: PAGE_ENTER_EASE,
        },
      }}
      exit={{
        opacity: 0,
        x: -shift * 1.15,
        scale: 0.985,
        transition: {
          duration: 0.14,
          ease: PAGE_EXIT_EASE,
        },
      }}
      className={
        isPresent
          ? 'tp-stage-flow w-full will-change-transform'
          : 'pointer-events-none absolute inset-x-0 top-0 w-full will-change-transform'
      }
    >
      {children}
    </motion.div>
  );
}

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
        className="tp-nav-pill inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-900/12 bg-white/90 px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.06)] hover:border-slate-900/22 hover:text-slate-950"
      >
        <Terminal aria-hidden="true" className="h-3.5 w-3.5 text-slate-500" strokeWidth={2} />
        <span>{expanded ? 'Hide Data Scope' : 'Inspect Data Scope'}</span>
        <ChevronDown
          aria-hidden="true"
          className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-200 ${
            expanded ? 'rotate-180' : ''
          }`}
          strokeWidth={2}
        />
      </button>

      {expanded && (
        <div
          id={panelId}
          className="tp-drawer tp-recessed mt-3 rounded-xl p-4 text-xs text-slate-700"
        >
          <p className="leading-relaxed text-slate-700">{summary}</p>
          <hr className="tp-hairline my-3" />
          <div className="space-y-2">
            <p className="text-[11px] font-semibold tracking-tight text-slate-600">
              Authoritative Control-Plane Endpoints
            </p>
            <ul className="flex flex-wrap gap-2">
              {endpoints.map((endpoint) => (
                <li
                  key={endpoint}
                  className="rounded-lg border border-slate-900/[0.09] bg-[#FAFBFD] px-2.5 py-1 font-mono text-[11px] text-slate-800 shadow-[0_1px_0_rgba(255,255,255,0.9)]"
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

function getOperatorGreetingName(sub: string): string {
  const local = sub.split('@')[0]?.trim() ?? sub;
  if (!local) {
    return 'Operator';
  }
  return local.charAt(0).toUpperCase() + local.slice(1);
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

  const prevViewRef = useRef<NavView>(activeView);
  const directionRef = useRef<-1 | 0 | 1>(0);

  if (prevViewRef.current !== activeView) {
    directionRef.current = getViewDirection(prevViewRef.current, activeView);
    prevViewRef.current = activeView;
  }

  useEffect(() => {
    if (viewerOnly && settingsTab !== 'team') {
      setSettingsTab('team');
    }
  }, [viewerOnly, settingsTab]);

  const activeSettingsTab: SettingsSubTab = viewerOnly ? 'team' : settingsTab;
  const tenantPrefix = claims.tenant_id.slice(0, 8);
  const operatorName = getOperatorGreetingName(claims.sub);
  const direction = directionRef.current;

  return (
    <div className="tp-canvas min-h-screen overflow-x-clip pb-16">
      <AmbientCanvas />

      {/* Stationary frosted liquid-glass navbar with water-droplet slider */}
      <TopNav
        activeView={activeView}
        onSelectView={onSelectView}
        claims={claims}
        onLogout={onLogout}
      />

      {/* Full dynamic page viewport below navbar */}
      <main className="relative z-10 mx-auto mt-7 w-full max-w-7xl px-4 sm:px-6">
        <div className="relative min-h-[60vh]">
          <AnimatePresence initial={false} custom={direction}>
            <PageTransitionStage
              key={activeView}
              viewKey={activeView}
              direction={direction}
            >
              {activeView === 'overview' && (
                <div className="space-y-6">
                  {/* Open-canvas welcome & operator workspace context */}
                  <header
                    aria-label="Workspace identity summary"
                    className="px-1 pt-1 pb-1"
                  >
                    <div className="flex flex-wrap items-end justify-between gap-4">
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
                          <GlassOrb tone="emerald" active size="sm" />
                          <span>Tenant Workspace</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span className="font-mono font-semibold text-slate-900">
                            {tenantPrefix}
                          </span>
                          <span aria-hidden="true" className="text-slate-400">
                            /
                          </span>
                          <span className="text-slate-700">{claims.sub}</span>
                        </div>

                        <h2 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
                          Welcome back, {operatorName}
                        </h2>
                        <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
                          Monitor real-time gateway velocity, Redis token-bucket latency,
                          double-entry ledger balance, and webhook queue health across your
                          isolated tenant boundary.
                        </p>
                      </div>

                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                        <Shield
                          aria-hidden="true"
                          className="h-4 w-4 text-slate-500"
                          strokeWidth={2}
                        />
                        <span>Role: {claims.role}</span>
                      </div>
                    </div>
                  </header>

                  <OverviewView claims={claims} />
                </div>
              )}

              {activeView === 'usage' && (
                <div className="space-y-6">
                  <header aria-label="Usage canvas overview" className="px-1 pt-1 pb-1">
                    <div className="flex flex-wrap items-end justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
                          <span>Metering &amp; Ingestion</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span className="font-mono text-slate-800">{tenantPrefix}</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span className="font-mono text-slate-600">GET /admin/usage</span>
                        </div>
                        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
                          Usage &amp; Events
                        </h1>
                        <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
                          Inspect raw idempotent usage events alongside immutable UTC hourly and
                          daily BIGINT rollup buckets.
                        </p>
                      </div>
                    </div>
                  </header>

                  <UsageView />
                </div>
              )}

              {activeView === 'billing' && (
                <div className="space-y-6">
                  <header aria-label="Billing canvas overview" className="px-1 pt-1 pb-1">
                    <div className="flex flex-wrap items-end justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
                          <span>Double-Entry Financial Engine</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span className="font-mono text-slate-800">{tenantPrefix}</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span>Role: {claims.role}</span>
                        </div>
                        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
                          Billing &amp; Ledger
                        </h1>
                        <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
                          Deterministic integer-cent invoicing, custom chart-of-accounts control,
                          and balanced debit/credit journal verification.
                        </p>
                      </div>
                    </div>
                  </header>

                  <BillingView claims={claims} />
                </div>
              )}

              {activeView === 'webhooks' && (
                <div className="space-y-6">
                  <header aria-label="Webhooks canvas overview" className="px-1 pt-1 pb-1">
                    <div className="flex flex-wrap items-end justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
                          <span>Transactional Outbox &amp; Recovery</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span className="font-mono text-slate-800">{tenantPrefix}</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span>HMAC-SHA256 Signed</span>
                        </div>
                        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
                          Webhooks &amp; DLQ
                        </h1>
                        <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
                          Manage signed downstream webhook endpoints, inspect exhausted dead-letter
                          deliveries, mutate JSON payloads, and replay into the outbox.
                        </p>
                      </div>
                    </div>
                  </header>

                  <WebhooksView claims={claims} />
                </div>
              )}

              {activeView === 'settings' && (
                <div className="space-y-6">
                  <header aria-label="Settings canvas overview" className="px-1 pt-1 pb-1">
                    <div className="flex flex-wrap items-end justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
                          <span>RBAC-Governed Configuration</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span className="font-mono text-slate-800">{tenantPrefix}</span>
                          <span aria-hidden="true" className="text-slate-400">
                            ·
                          </span>
                          <span>Role: {claims.role}</span>
                        </div>
                        <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
                          Settings &amp; Secrets
                        </h1>
                        <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
                          Workspace identity, credential lifecycle policies, and token-bucket rate
                          limit ceilings scoped to your tenant role.
                        </p>
                      </div>
                    </div>
                  </header>

                  <SettingsShell
                    claims={claims}
                    tenantPrefix={tenantPrefix}
                    activeTab={activeSettingsTab}
                    onSelectTab={setSettingsTab}
                  />
                </div>
              )}
            </PageTransitionStage>
          </AnimatePresence>
        </div>
      </main>
    </div>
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
    <section aria-label="Settings and Secrets" className="tp-island rounded-2xl p-6 sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Settings sections"
          className="tp-droplet-track inline-flex flex-wrap items-center gap-1 rounded-xl p-1"
        >
          <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'secrets'}
              onClick={() => onSelectTab('secrets')}
              className={
                activeTab === 'secrets'
                  ? 'tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-900/12 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_6px_-2px_rgba(15,23,42,0.16)]'
                  : 'tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-white/55 hover:text-slate-900'
              }
            >
              <KeyRound aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
              <span>Secrets &amp; API Keys</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'limits'}
              onClick={() => onSelectTab('limits')}
              className={
                activeTab === 'limits'
                  ? 'tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-900/12 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_6px_-2px_rgba(15,23,42,0.16)]'
                  : 'tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-white/55 hover:text-slate-900'
              }
            >
              <Gauge aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
              <span>Rate Limits &amp; Quotas</span>
            </button>
          </RbacGate>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'team'}
            onClick={() => onSelectTab('team')}
            className={
              activeTab === 'team'
                ? 'tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-900/12 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_2px_6px_-2px_rgba(15,23,42,0.16)]'
                : 'tp-nav-pill inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-white/55 hover:text-slate-900'
            }
          >
            <Users aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
            <span>Workspace &amp; Team</span>
          </button>
        </div>

        <span className="font-mono text-[11px] font-medium text-slate-500">
          Scheduled F1-T4
        </span>
      </div>

      <hr className="tp-hairline my-5" />

      <div>
        <RbacGate role={claims.role} allow={['OWNER', 'ADMIN']}>
          {activeTab === 'secrets' && (
            <div role="tabpanel" aria-label="Secrets and API Keys" className="space-y-4">
              <div className="tp-recessed rounded-xl p-5">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-amber-900/15 bg-amber-50 text-amber-800">
                    <KeyRound aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
                  </span>
                  <h2 className="text-sm font-semibold text-slate-950">
                    API Key Lifecycle (OWNER / ADMIN)
                  </h2>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-slate-600">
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
              <div className="tp-recessed rounded-xl p-5">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-900/15 bg-emerald-50 text-emerald-800">
                    <Gauge aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
                  </span>
                  <h2 className="text-sm font-semibold text-slate-950">
                    Burst &amp; Monthly Quota Ceilings (OWNER / ADMIN)
                  </h2>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-slate-600">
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
            <div className="tp-recessed rounded-xl p-5">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-900/10 bg-white text-slate-700">
                  <Users aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
                </span>
                <h2 className="text-sm font-semibold text-slate-950">
                  Workspace &amp; Team Context
                </h2>
              </div>
              <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-3">
                <div className="rounded-xl border border-slate-900/[0.09] bg-[#FAFBFD] p-3.5 shadow-[0_1px_0_rgba(255,255,255,0.95)]">
                  <dt className="text-[11px] font-medium text-slate-500">Tenant Prefix</dt>
                  <dd className="mt-1 font-mono text-sm font-semibold text-slate-950">
                    {tenantPrefix}
                  </dd>
                </div>
                <div className="rounded-xl border border-slate-900/[0.09] bg-[#FAFBFD] p-3.5 shadow-[0_1px_0_rgba(255,255,255,0.95)]">
                  <dt className="text-[11px] font-medium text-slate-500">Signed-In Principal</dt>
                  <dd className="mt-1 text-sm font-semibold text-slate-950">{claims.sub}</dd>
                </div>
                <div className="rounded-xl border border-slate-900/[0.09] bg-[#FAFBFD] p-3.5 shadow-[0_1px_0_rgba(255,255,255,0.95)]">
                  <dt className="text-[11px] font-medium text-slate-500">Effective Role</dt>
                  <dd className="mt-1 text-sm font-semibold text-slate-950">{claims.role}</dd>
                </div>
              </dl>
              {isViewer(claims.role) && (
                <div className="mt-4 flex items-center gap-2 text-xs text-slate-600">
                  <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                  <p>
                    Read-only VIEWER session: Secrets, API keys, and rate-limit configuration are
                    restricted to OWNER and ADMIN roles.
                  </p>
                </div>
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
