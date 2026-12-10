import type { CSSProperties, ReactElement } from 'react';

export type GlassOrbTone = 'emerald' | 'slate' | 'amber' | 'rose';
export type GlassOrbSize = 'sm' | 'md';

export interface GlassOrbProps {
  tone: GlassOrbTone;
  active?: boolean;
  size?: GlassOrbSize;
  className?: string;
}

interface OrbPalette {
  activeBg: string;
  inactiveBg: string;
  activeShadow: string;
  inactiveShadow: string;
  border: string;
}

const ORB_PALETTES: Record<GlassOrbTone, OrbPalette> = {
  emerald: {
    activeBg:
      'radial-gradient(circle at 32% 28%, #a7f3d0 0%, #34d399 28%, #059669 68%, #064e3b 100%)',
    inactiveBg:
      'radial-gradient(circle at 34% 30%, #d1fae5 0%, #6ee7b7 38%, #10b981 78%, #065f46 100%)',
    activeShadow:
      'inset 0 1px 1px rgba(255, 255, 255, 0.78), inset 0 -1px 2px rgba(6, 78, 59, 0.55), 0 0 0 2px rgba(16, 185, 129, 0.16), 0 2px 6px rgba(5, 150, 105, 0.38)',
    inactiveShadow:
      'inset 0 1px 1px rgba(255, 255, 255, 0.7), inset 0 -1px 1px rgba(6, 95, 70, 0.35), 0 1px 2px rgba(15, 23, 42, 0.14)',
    border: 'rgba(6, 95, 70, 0.42)',
  },
  slate: {
    activeBg:
      'radial-gradient(circle at 32% 28%, #e2e8f0 0%, #94a3b8 34%, #475569 74%, #1e293b 100%)',
    inactiveBg:
      'radial-gradient(circle at 34% 30%, #f1f5f9 0%, #cbd5e1 44%, #94a3b8 84%, #64748b 100%)',
    activeShadow:
      'inset 0 1px 1px rgba(255, 255, 255, 0.8), inset 0 -1px 2px rgba(15, 23, 42, 0.45), 0 0 0 2px rgba(100, 116, 139, 0.15), 0 1px 4px rgba(15, 23, 42, 0.25)',
    inactiveShadow:
      'inset 0 1px 1px rgba(255, 255, 255, 0.78), inset 0 -1px 1px rgba(51, 65, 85, 0.22), 0 1px 2px rgba(15, 23, 42, 0.1)',
    border: 'rgba(71, 85, 105, 0.35)',
  },
  amber: {
    activeBg:
      'radial-gradient(circle at 32% 28%, #fef3c7 0%, #fbbf24 30%, #d97706 70%, #78350f 100%)',
    inactiveBg:
      'radial-gradient(circle at 34% 30%, #fef3c7 0%, #fcd34d 40%, #f59e0b 80%, #92400e 100%)',
    activeShadow:
      'inset 0 1px 1px rgba(255, 255, 255, 0.82), inset 0 -1px 2px rgba(120, 53, 15, 0.5), 0 0 0 2px rgba(245, 158, 11, 0.18), 0 2px 6px rgba(217, 119, 6, 0.35)',
    inactiveShadow:
      'inset 0 1px 1px rgba(255, 255, 255, 0.72), inset 0 -1px 1px rgba(146, 64, 14, 0.32), 0 1px 2px rgba(15, 23, 42, 0.14)',
    border: 'rgba(146, 64, 14, 0.4)',
  },
  rose: {
    activeBg:
      'radial-gradient(circle at 32% 28%, #ffe4e6 0%, #fb7185 30%, #e11d48 70%, #881337 100%)',
    inactiveBg:
      'radial-gradient(circle at 34% 30%, #ffe4e6 0%, #fda4af 40%, #f43f5e 80%, #9f1239 100%)',
    activeShadow:
      'inset 0 1px 1px rgba(255, 255, 255, 0.82), inset 0 -1px 2px rgba(136, 19, 55, 0.52), 0 0 0 2px rgba(244, 63, 94, 0.18), 0 2px 6px rgba(225, 29, 72, 0.36)',
    inactiveShadow:
      'inset 0 1px 1px rgba(255, 255, 255, 0.72), inset 0 -1px 1px rgba(159, 18, 57, 0.32), 0 1px 2px rgba(15, 23, 42, 0.14)',
    border: 'rgba(159, 18, 57, 0.42)',
  },
};

const SIZE_CLASSES: Record<GlassOrbSize, string> = {
  sm: 'h-2.5 w-2.5',
  md: 'h-3.5 w-3.5',
};

const HALO_COLORS: Record<GlassOrbTone, string> = {
  emerald: 'rgba(16, 185, 129, 0.42)',
  slate: 'rgba(100, 116, 139, 0.25)',
  amber: 'rgba(245, 158, 11, 0.42)',
  rose: 'rgba(244, 63, 94, 0.44)',
};

export function GlassOrb({
  tone,
  active = false,
  size = 'sm',
  className = '',
}: GlassOrbProps): ReactElement {
  const palette = ORB_PALETTES[tone];
  const orbStyle: CSSProperties = {
    background: active ? palette.activeBg : palette.inactiveBg,
    boxShadow: active ? palette.activeShadow : palette.inactiveShadow,
    borderColor: palette.border,
  };

  const specularStyle: CSSProperties = {
    background:
      'radial-gradient(ellipse at 50% 45%, rgba(255, 255, 255, 0.92) 0%, rgba(255, 255, 255, 0.28) 58%, transparent 100%)',
    transform: 'rotate(-24deg)',
  };

  const causticStyle: CSSProperties = {
    background:
      'radial-gradient(circle at 70% 75%, rgba(255, 255, 255, 0.35) 0%, transparent 65%)',
  };

  const showHalo = active && tone !== 'slate';

  return (
    <span
      aria-hidden="true"
      data-tone={tone}
      data-active={active ? 'true' : 'false'}
      style={orbStyle}
      className={`tp-orb relative inline-flex shrink-0 items-center justify-center rounded-full border ${SIZE_CLASSES[size]} ${className}`.trim()}
    >
      {showHalo && (
        <span
          style={{ backgroundColor: HALO_COLORS[tone] }}
          className="tp-orb-halo pointer-events-none absolute -inset-[1px] -z-10 rounded-full"
        />
      )}
      <span
        style={specularStyle}
        className="pointer-events-none absolute top-[14%] left-[18%] h-[34%] w-[46%] rounded-full"
      />
      <span
        style={causticStyle}
        className="pointer-events-none absolute inset-0 rounded-full"
      />
    </span>
  );
}
