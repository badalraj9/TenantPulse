import { useEffect, useState, type ReactElement } from 'react';
import type { JwtClaims, NavView } from '../api/types';
import { GlassOrb } from './GlassOrb';

export interface TopNavProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  claims: JwtClaims;
  onLogout: () => void;
}

interface NavTabItem {
  id: NavView;
  label: string;
}

const NAV_TABS: readonly NavTabItem[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'usage', label: 'Usage' },
  { id: 'billing', label: 'Billing' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'settings', label: 'Settings' },
];

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function formatUtcClock(date: Date): string {
  return `${padTwo(date.getUTCHours())}:${padTwo(date.getUTCMinutes())}:${padTwo(date.getUTCSeconds())} UTC`;
}

export function TopNav({
  activeView,
  onSelectView,
  claims,
  onLogout,
}: TopNavProps): ReactElement {
  const [utcClock, setUtcClock] = useState<string>(() => formatUtcClock(new Date()));

  useEffect(() => {
    setUtcClock(formatUtcClock(new Date()));
    const intervalId = window.setInterval(() => {
      setUtcClock(formatUtcClock(new Date()));
    }, 1000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, []);

  return (
    <header className="sticky top-3 z-30 mx-auto w-full max-w-7xl px-4 sm:px-6">
      <nav
        aria-label="Primary navigation"
        className="tp-glass-nav flex flex-wrap items-center justify-between gap-3 rounded-2xl px-3.5 py-2"
      >
        <div className="flex items-center gap-2.5 pl-1">
          <GlassOrb tone="emerald" active size="md" />
          <span className="text-[13px] font-semibold tracking-tight text-slate-900">
            tenantpulse
          </span>
        </div>

        <div
          role="group"
          aria-label="Console views"
          className="flex flex-wrap items-center gap-1 rounded-full bg-slate-900/[0.045] p-1"
        >
          {NAV_TABS.map((tab) => {
            const isActive = activeView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onSelectView(tab.id)}
                className={
                  isActive
                    ? 'tp-nav-pill inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-900/10 bg-[#FAFBFD] px-3 py-1.5 text-xs font-semibold text-slate-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.08)]'
                    : 'tp-nav-pill inline-flex cursor-pointer items-center gap-2 rounded-full border border-transparent px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-white/60 hover:text-slate-900'
                }
              >
                <GlassOrb
                  tone={isActive ? 'emerald' : 'slate'}
                  active={isActive}
                  size="sm"
                />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pr-0.5">
          <time
            aria-label="UTC clock"
            dateTime={utcClock}
            className="tabular-nums rounded-lg border border-slate-900/[0.08] bg-white/70 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-700"
          >
            {utcClock}
          </time>

          <span
            aria-label="Authenticated operator"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-900/[0.08] bg-white/70 px-2.5 py-1 text-[11px] font-medium text-slate-800"
          >
            <span>
              {claims.sub} · {claims.role}
            </span>
          </span>

          <button
            type="button"
            onClick={onLogout}
            className="tp-nav-pill cursor-pointer rounded-lg border border-slate-900/10 bg-[#FAFBFD] px-2.5 py-1 text-[11px] font-semibold text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.05)] hover:border-slate-900/20 hover:text-slate-950"
          >
            Sign Out
          </button>
        </div>
      </nav>
    </header>
  );
}
