import type { NavView } from '../api/types';

export const NAV_VIEW_ORDER: readonly NavView[] = [
  'overview',
  'usage',
  'billing',
  'webhooks',
  'settings',
];

export interface DropletRect {
  left: number;
  width: number;
}

export interface DropletPhysicsState {
  x: number;
  width: number;
  vx: number;
  vw: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
  trailOffset: number;
  glintIntensity: number;
  leftRadiusPx: number;
  rightRadiusPx: number;
  settled: boolean;
}

export interface DropletSpringConfig {
  stiffness: number;
  damping: number;
  widthStiffness: number;
  widthDamping: number;
  maxStretch: number;
  reducedMotion?: boolean;
}

export const DEFAULT_DROPLET_SPRING: DropletSpringConfig = {
  stiffness: 330,
  damping: 20.5,
  widthStiffness: 295,
  widthDamping: 21.5,
  maxStretch: 0.24,
  reducedMotion: false,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function getViewIndex(view: NavView): number {
  const index = NAV_VIEW_ORDER.indexOf(view);
  return index === -1 ? 0 : index;
}

export function getViewDirection(from: NavView, to: NavView): -1 | 0 | 1 {
  const delta = getViewIndex(to) - getViewIndex(from);
  if (delta > 0) {
    return 1;
  }
  if (delta < 0) {
    return -1;
  }
  return 0;
}

export function createDropletState(initial: DropletRect): DropletPhysicsState {
  return {
    x: initial.left,
    width: Math.max(0, initial.width),
    vx: 0,
    vw: 0,
    scaleX: 1,
    scaleY: 1,
    skewX: 0,
    trailOffset: 0,
    glintIntensity: 0,
    leftRadiusPx: 999,
    rightRadiusPx: 999,
    settled: true,
  };
}

export function stepDropletPhysics(
  state: DropletPhysicsState,
  target: DropletRect,
  dtSeconds: number,
  config: Partial<DropletSpringConfig> = {},
): DropletPhysicsState {
  const cfg: DropletSpringConfig = {
    ...DEFAULT_DROPLET_SPRING,
    ...config,
  };

  const targetLeft = target.left;
  const targetWidth = Math.max(0, target.width);

  if (cfg.reducedMotion) {
    return {
      x: targetLeft,
      width: targetWidth,
      vx: 0,
      vw: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      trailOffset: 0,
      glintIntensity: 0,
      leftRadiusPx: 999,
      rightRadiusPx: 999,
      settled: true,
    };
  }

  const clampedDt = clamp(dtSeconds, 0.001, 0.05);
  const subSteps = 2;
  const stepDt = clampedDt / subSteps;

  let x = state.x;
  let width = state.width;
  let vx = state.vx;
  let vw = state.vw;

  for (let i = 0; i < subSteps; i += 1) {
    const ax = (targetLeft - x) * cfg.stiffness - vx * cfg.damping;
    vx += ax * stepDt;
    x += vx * stepDt;

    const aw = (targetWidth - width) * cfg.widthStiffness - vw * cfg.widthDamping;
    vw += aw * stepDt;
    width = Math.max(12, width + vw * stepDt);
  }

  const distanceX = Math.abs(targetLeft - x);
  const distanceW = Math.abs(targetWidth - width);
  const speedX = Math.abs(vx);
  const speedW = Math.abs(vw);

  if (distanceX < 0.12 && distanceW < 0.12 && speedX < 1.2 && speedW < 1.2) {
    return {
      x: targetLeft,
      width: targetWidth,
      vx: 0,
      vw: 0,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      trailOffset: 0,
      glintIntensity: 0,
      leftRadiusPx: 999,
      rightRadiusPx: 999,
      settled: true,
    };
  }

  // Water droplet hydrodynamic elongation along velocity vector with volume preservation.
  const normalizedSpeed = clamp(speedX / 900, 0, 1);
  const stretch = Math.pow(normalizedSpeed, 0.84) * cfg.maxStretch;

  // Subtle compression when decelerating into the target pocket (capillary settle).
  const movingTowardTarget = (targetLeft - x) * vx >= 0;
  const settleSquash =
    !movingTowardTarget && distanceX < 16 ? -clamp(speedX / 1500, 0, 0.048) : 0;

  const scaleX = clamp(1 + stretch + settleSquash, 0.94, 1 + cfg.maxStretch);
  const scaleY = clamp(1 / Math.pow(scaleX, 0.64), 0.85, 1.05);
  const skewX = clamp(-vx / 260, -5.5, 5.5);
  const trailOffset = clamp(-vx * 0.018, -16, 16);
  const glintIntensity = clamp(normalizedSpeed * 1.15, 0, 1);

  // Organic surface-tension taper: trailing edge subtly tightens while leading edge stays bulbous.
  const taperPx = Math.round(999 - normalizedSpeed * 983); // drops toward ~16px at peak speed
  const leftRadiusPx = vx > 18 ? Math.max(14, taperPx) : 999;
  const rightRadiusPx = vx < -18 ? Math.max(14, taperPx) : 999;

  return {
    x,
    width,
    vx,
    vw,
    scaleX,
    scaleY,
    skewX,
    trailOffset,
    glintIntensity,
    leftRadiusPx,
    rightRadiusPx,
    settled: false,
  };
}
