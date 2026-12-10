import { Shield } from 'lucide-react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useRef, type ReactElement, type ReactNode } from 'react';
import type { JwtClaims, NavView } from '../api/types';
import { getViewDirection } from '../lib/dropletPhysics';
import { AmbientCanvas } from './AmbientCanvas';
import { BillingView } from './BillingView';
import { GlassOrb } from './GlassOrb';
import { OverviewView } from './OverviewView';
import { SettingsView } from './SettingsView';
import { TopNav } from './TopNav';
import { UsageView } from './UsageView';
import { WebhooksView } from './WebhooksView';

export interface ConsoleShellProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  claims: JwtClaims;
  onLogout: () => void;
}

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
  const prevViewRef = useRef<NavView>(activeView);
  const directionRef = useRef<-1 | 0 | 1>(0);

  if (prevViewRef.current !== activeView) {
    directionRef.current = getViewDirection(prevViewRef.current, activeView);
    prevViewRef.current = activeView;
  }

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

                  <SettingsView claims={claims} />
                </div>
              )}
            </PageTransitionStage>
          </AnimatePresence>
        </div>
      </main>
    </div>
  );
}
