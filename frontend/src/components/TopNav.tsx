import {
  Activity,
  Clock,
  Gauge,
  Landmark,
  Layers,
  LogOut,
  SlidersHorizontal,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import type { JwtClaims, NavView } from '../api/types';
import {
  createDropletState,
  stepDropletPhysics,
  triggerDropletPress,
  type DropletPhysicsState,
  type DropletRect,
} from '../lib/dropletPhysics';

export interface TopNavProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  claims: JwtClaims;
  onLogout: () => void;
}

interface NavTabItem {
  id: NavView;
  label: string;
  Icon: LucideIcon;
}

const NAV_TABS: readonly NavTabItem[] = [
  { id: 'overview', label: 'Overview', Icon: Gauge },
  { id: 'usage', label: 'Usage', Icon: Activity },
  { id: 'billing', label: 'Billing', Icon: Landmark },
  { id: 'webhooks', label: 'Webhooks', Icon: Webhook },
  { id: 'settings', label: 'Settings', Icon: SlidersHorizontal },
];

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

function formatUtcClock(date: Date): string {
  return `${padTwo(date.getUTCHours())}:${padTwo(date.getUTCMinutes())}:${padTwo(date.getUTCSeconds())} UTC`;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function TopNav({
  activeView,
  onSelectView,
  claims,
  onLogout,
}: TopNavProps): ReactElement {
  const [utcClock, setUtcClock] = useState<string>(() => formatUtcClock(new Date()));
  const [hoveredView, setHoveredView] = useState<NavView | null>(null);
  const [scrolled, setScrolled] = useState(false);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Partial<Record<NavView, HTMLButtonElement | null>>>({});
  const dropletElRef = useRef<HTMLDivElement | null>(null);
  const specularElRef = useRef<HTMLDivElement | null>(null);
  const causticElRef = useRef<HTMLDivElement | null>(null);
  const ghostElRef = useRef<HTMLDivElement | null>(null);

  const physicsRef = useRef<DropletPhysicsState | null>(null);
  const targetRectRef = useRef<DropletRect | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number | null>(null);
  const activeViewRef = useRef<NavView>(activeView);
  activeViewRef.current = activeView;
  const [dropletReady, setDropletReady] = useState(false);

  const applyDropletDom = useCallback((state: DropletPhysicsState): void => {
    const el = dropletElRef.current;
    if (!el) {
      return;
    }
    el.style.width = `${state.width.toFixed(2)}px`;
    el.style.transformOrigin = state.transformOrigin;
    el.style.transform = `translate3d(${state.x.toFixed(2)}px, 0, 0) scaleX(${state.scaleX.toFixed(4)}) scaleY(${state.scaleY.toFixed(4)}) skewX(${state.skewX.toFixed(2)}deg)`;
    el.style.borderRadius = `${state.leftRadiusPx}px ${state.rightRadiusPx}px ${state.rightRadiusPx}px ${state.leftRadiusPx}px`;

    const specularEl = specularElRef.current;
    if (specularEl) {
      specularEl.style.opacity = (0.76 + state.glintIntensity * 0.24).toFixed(3);
    }

    const causticEl = causticElRef.current;
    if (causticEl) {
      causticEl.style.transform = `translate3d(${state.trailOffset.toFixed(2)}px, 0, 0)`;
    }
  }, []);

  const stopPhysicsLoop = useCallback((): void => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastTimeRef.current = null;
  }, []);

  const measureTab = useCallback((view: NavView): DropletRect | null => {
    const btn = buttonRefs.current[view];
    if (!btn) {
      return null;
    }
    const width = btn.offsetWidth;
    if (width <= 0) {
      return null;
    }
    return {
      left: btn.offsetLeft,
      width,
    };
  }, []);

  const ensurePhysicsLoop = useCallback((): void => {
    if (rafIdRef.current !== null) {
      return;
    }

    const tick = (now: number): void => {
      const currentTarget = targetRectRef.current;
      const currentState = physicsRef.current;
      if (!currentTarget || !currentState) {
        stopPhysicsLoop();
        return;
      }

      const prevTime = lastTimeRef.current ?? now - 16.67;
      const dtSeconds = Math.max(0.001, (now - prevTime) / 1000);
      lastTimeRef.current = now;

      const nextState = stepDropletPhysics(currentState, currentTarget, dtSeconds, {
        reducedMotion: prefersReducedMotion(),
      });
      physicsRef.current = nextState;
      applyDropletDom(nextState);

      if (nextState.settled) {
        stopPhysicsLoop();
      } else {
        rafIdRef.current = window.requestAnimationFrame(tick);
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [applyDropletDom, stopPhysicsLoop]);

  const startPhysicsTo = useCallback(
    (target: DropletRect, immediate = false): void => {
      targetRectRef.current = target;

      if (immediate || physicsRef.current === null || prefersReducedMotion()) {
        stopPhysicsLoop();
        const snapped = createDropletState(target);
        physicsRef.current = snapped;
        applyDropletDom(snapped);
        setDropletReady(true);
        return;
      }

      const frame0 = stepDropletPhysics(physicsRef.current, target, 1 / 60, {
        reducedMotion: false,
      });
      physicsRef.current = frame0;
      applyDropletDom(frame0);
      setDropletReady(true);
      lastTimeRef.current = performance.now();

      if (frame0.settled) {
        stopPhysicsLoop();
      } else {
        ensurePhysicsLoop();
      }
    },
    [applyDropletDom, ensurePhysicsLoop, stopPhysicsLoop],
  );

  const handleTabPointerDown = useCallback((): void => {
    if (prefersReducedMotion() || physicsRef.current === null) {
      return;
    }
    const pressed = triggerDropletPress(physicsRef.current);
    physicsRef.current = pressed;
    applyDropletDom(pressed);
    lastTimeRef.current = performance.now();
    ensurePhysicsLoop();
  }, [applyDropletDom, ensurePhysicsLoop]);

  useLayoutEffect(() => {
    const measured = measureTab(activeView);
    if (measured) {
      startPhysicsTo(measured, physicsRef.current === null);
    }
    const activeBtn = buttonRefs.current[activeView];
    const track = trackRef.current;
    if (
      activeBtn &&
      track &&
      track.scrollWidth > track.clientWidth &&
      typeof activeBtn.scrollIntoView === 'function'
    ) {
      activeBtn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, [activeView, measureTab, startPhysicsTo]);

  useEffect(() => {
    let cancelled = false;

    const syncActiveBounds = (): void => {
      if (cancelled) {
        return;
      }
      const measured = measureTab(activeViewRef.current);
      if (!measured) {
        return;
      }
      const shouldSnap =
        physicsRef.current === null || physicsRef.current.settled;
      if (
        !shouldSnap &&
        targetRectRef.current !== null &&
        targetRectRef.current.left === measured.left &&
        targetRectRef.current.width === measured.width
      ) {
        return;
      }
      startPhysicsTo(measured, shouldSnap);
    };

    const handleResize = (): void => {
      const measured = measureTab(activeViewRef.current);
      if (measured) {
        startPhysicsTo(measured, true);
      }
    };

    window.addEventListener('resize', handleResize);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && trackRef.current) {
      observer = new ResizeObserver(syncActiveBounds);
      observer.observe(trackRef.current);
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(syncActiveBounds);
    }

    return () => {
      cancelled = true;
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
      stopPhysicsLoop();
    };
  }, [measureTab, startPhysicsTo, stopPhysicsLoop]);

  useEffect(() => {
    const ghostEl = ghostElRef.current;
    if (!ghostEl) {
      return;
    }
    if (hoveredView === null || hoveredView === activeView) {
      ghostEl.style.opacity = '0';
      return;
    }
    const measured = measureTab(hoveredView);
    if (!measured) {
      ghostEl.style.opacity = '0';
      return;
    }
    ghostEl.style.width = `${measured.width.toFixed(2)}px`;
    ghostEl.style.transform = `translate3d(${measured.left.toFixed(2)}px, 0, 0)`;
    ghostEl.style.opacity = '1';
  }, [hoveredView, activeView, measureTab]);

  useEffect(() => {
    const onScroll = (): void => {
      const next = window.scrollY > 14;
      setScrolled((prev) => (prev === next ? prev : next));
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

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
    <header className="sticky top-2.5 z-40 mx-auto w-full max-w-7xl px-3 sm:top-3 sm:px-6">
      <nav
        aria-label="Primary navigation"
        data-scrolled={scrolled ? 'true' : 'false'}
        className={`tp-glass-nav flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3 py-2 sm:gap-3 sm:px-3.5 ${
          scrolled ? 'tp-glass-nav-scrolled' : ''
        }`}
      >
        <div className="order-1 flex shrink-0 items-center gap-2 pl-0.5 sm:gap-2.5 sm:pl-1">
          <span
            aria-hidden="true"
            className="inline-flex h-7 w-7 items-center justify-center rounded-xl border border-slate-900/20 bg-gradient-to-b from-slate-800 to-slate-950 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_4px_10px_-2px_rgba(15,23,42,0.42)]"
          >
            <Layers className="h-3.5 w-3.5" strokeWidth={2.1} />
          </span>
          <span className="whitespace-nowrap text-[14px] font-bold tracking-tight text-slate-950">
            tenantpulse
          </span>
        </div>

        <div
          ref={trackRef}
          role="group"
          aria-label="Console views"
          onMouseLeave={() => setHoveredView(null)}
          className="tp-droplet-track tp-no-scrollbar order-3 relative flex w-full items-center justify-between gap-0.5 overflow-x-auto rounded-full p-1 md:order-2 md:w-auto md:justify-start"
        >
          {/* Gossamer hover water-meniscus preview */}
          <div
            ref={ghostElRef}
            data-testid="droplet-hover-ghost"
            aria-hidden="true"
            style={{ opacity: 0 }}
            className="tp-droplet-ghost pointer-events-none absolute top-1 bottom-1 left-0 z-0 rounded-full"
          />

          {/* Liquid-glass water droplet sliding behind page text */}
          <div
            ref={dropletElRef}
            data-testid="liquid-droplet-slider"
            aria-hidden="true"
            className={`tp-droplet-lens pointer-events-none absolute top-1 bottom-1 left-0 z-0 overflow-hidden rounded-full transition-opacity duration-150 ${
              dropletReady ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <div
              ref={specularElRef}
              className="tp-droplet-specular pointer-events-none absolute inset-x-1.5 top-[1px] h-[54%] rounded-full"
            />
            <div
              ref={causticElRef}
              className="tp-droplet-caustic pointer-events-none absolute inset-0 rounded-full"
            />
          </div>

          {NAV_TABS.map((tab) => {
            const isActive = activeView === tab.id;
            const isHovered = hoveredView === tab.id && !isActive;
            const TabIcon = tab.Icon;

            return (
              <button
                key={tab.id}
                ref={(node) => {
                  buttonRefs.current[tab.id] = node;
                }}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onMouseEnter={() => setHoveredView(tab.id)}
                onPointerDown={handleTabPointerDown}
                onClick={() => onSelectView(tab.id)}
                className={`relative z-10 inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:gap-1.5 sm:px-3.5 sm:text-xs ${
                  isActive
                    ? 'font-semibold text-slate-950'
                    : isHovered
                      ? 'font-medium text-slate-900'
                      : 'font-medium text-slate-600 hover:text-slate-900'
                }`}
              >
                <TabIcon
                  aria-hidden="true"
                  className={`h-3 w-3 shrink-0 transition-colors duration-150 sm:h-3.5 sm:w-3.5 ${
                    isActive ? 'text-slate-950' : isHovered ? 'text-slate-700' : 'text-slate-500'
                  }`}
                  strokeWidth={isActive ? 2.15 : 1.8}
                />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="order-2 flex shrink-0 items-center gap-2 pr-0.5 sm:gap-2.5 md:order-3">
          <div className="hidden items-center gap-2.5 text-[11px] font-medium text-slate-600 md:flex">
            <span className="hidden items-center gap-1.5 xl:inline-flex">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.65)]"
              />
              <Clock aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" strokeWidth={1.9} />
              <time
                aria-label="UTC clock"
                dateTime={utcClock}
                className="tabular-nums whitespace-nowrap font-mono text-[11px] font-medium text-slate-700"
              >
                {utcClock}
              </time>
            </span>
            <span
              aria-hidden="true"
              className="hidden h-3.5 w-px bg-slate-900/12 xl:inline-block"
            />
            <span
              aria-label="Authenticated operator"
              className="max-w-[160px] truncate whitespace-nowrap text-[11px] font-medium text-slate-800 lg:max-w-[210px]"
            >
              {claims.sub} · {claims.role}
            </span>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="tp-nav-pill inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-900/12 bg-white/88 px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.98),0_1px_2px_rgba(15,23,42,0.08)] hover:border-slate-900/24 hover:bg-white hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:px-3"
          >
            <LogOut aria-hidden="true" className="h-3.5 w-3.5 text-slate-500" strokeWidth={2} />
            <span>Sign Out</span>
          </button>
        </div>
      </nav>
    </header>
  );
}
