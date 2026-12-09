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
  stiffness: 340,
  damping: 21,
  widthStiffness: 300,
  widthDamping: 22,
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
      settled: true,
    };
  }

  // Water droplet hydrodynamic elongation along velocity vector with volume preservation.
  const normalizedSpeed = clamp(speedX / 920, 0, 1);
  // Smooth ease-out curve for stretch so rapid dashes elongate vividly while slow settle stays gentle.
  const stretch = Math.pow(normalizedSpeed, 0.85) * cfg.maxStretch;

  // Subtle compression when decelerating into the target pocket (capillary settle).
  const movingTowardTarget = (targetLeft - x) * vx >= 0;
  const settleSquash =
    !movingTowardTarget && distanceX < 14 ? -clamp(speedX / 1600, 0, 0.045) : 0;

  const scaleX = clamp(1 + stretch + settleSquash, 0.94, 1 + cfg.maxStretch);
  const scaleY = clamp(1 / Math.pow(scaleX, 0.62), 0.86, 1.05);
  const skewX = clamp(-vx / 260, -5.5, 5.5);
  const trailOffset = clamp(-vx * 0.016, -14, 14);

  return {
    x,
    width,
    vx,
    vw,
    scaleX,
    scaleY,
    skewX,
    trailOffset,
    settled: false,
  };
}
