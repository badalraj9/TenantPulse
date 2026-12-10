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
  transformOrigin: 'left center' | 'center center' | 'right center';
  wobble: number;
  wobbleVel: number;
  tilt: number;
  tiltVel: number;
  impactDir: -1 | 0 | 1;
  hasImpacted: boolean;
  lastTargetX: number;
  settled: boolean;
}

export interface DropletSpringConfig {
  stiffness: number;
  damping: number;
  widthStiffness: number;
  widthDamping: number;
  wobbleStiffness: number;
  wobbleDamping: number;
  tiltStiffness: number;
  tiltDamping: number;
  maxStretch: number;
  reducedMotion?: boolean;
}

export const DEFAULT_DROPLET_SPRING: DropletSpringConfig = {
  stiffness: 460,
  damping: 30,
  widthStiffness: 420,
  widthDamping: 28,
  wobbleStiffness: 360,
  wobbleDamping: 9.5,
  tiltStiffness: 340,
  tiltDamping: 10.5,
  maxStretch: 0.24,
  reducedMotion: false,
};

const SPEED_NORM_PX_PER_SEC = 720;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function computeScaleX(wobble: number): number {
  return clamp(1 + wobble, 0.88, 1.24);
}

function computeScaleY(scaleX: number): number {
  return clamp(1 / Math.pow(scaleX, 0.72), 0.84, 1.12);
}

function computeGlint(vx: number, wobble: number): number {
  return clamp(Math.abs(vx) / SPEED_NORM_PX_PER_SEC + Math.abs(wobble) * 4.5, 0, 1);
}

function createSettledState(left: number, width: number): DropletPhysicsState {
  return {
    x: left,
    width: Math.max(0, width),
    vx: 0,
    vw: 0,
    scaleX: 1,
    scaleY: 1,
    skewX: 0,
    trailOffset: 0,
    glintIntensity: 0,
    leftRadiusPx: 999,
    rightRadiusPx: 999,
    transformOrigin: 'center center',
    wobble: 0,
    wobbleVel: 0,
    tilt: 0,
    tiltVel: 0,
    impactDir: 0,
    hasImpacted: false,
    lastTargetX: left,
    settled: true,
  };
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
  return createSettledState(initial.left, initial.width);
}

export function triggerDropletPress(state: DropletPhysicsState): DropletPhysicsState {
  const wobble = -0.055;
  const scaleX = computeScaleX(wobble);
  const scaleY = computeScaleY(scaleX);

  return {
    ...state,
    wobble,
    wobbleVel: -0.6,
    scaleX,
    scaleY,
    glintIntensity: computeGlint(state.vx, wobble),
    settled: false,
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
    return createSettledState(targetLeft, targetWidth);
  }

  const clampedDt = clamp(dtSeconds, 0.001, 0.05);
  const subSteps = 4;
  const stepDt = clampedDt / subSteps;

  let x = state.x;
  let width = state.width;
  let vx = state.vx;
  let vw = state.vw;
  let wobble = state.wobble;
  let wobbleVel = state.wobbleVel;
  let tilt = state.tilt;
  let tiltVel = state.tiltVel;
  let hasImpacted = state.hasImpacted;
  let impactDir = state.impactDir;
  let transformOrigin = state.transformOrigin;
  let lastTargetX = state.lastTargetX;

  if (targetLeft !== lastTargetX) {
    hasImpacted = false;
    impactDir = Math.sign(targetLeft - x) as -1 | 0 | 1;
    lastTargetX = targetLeft;
    transformOrigin = 'center center';
  }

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

  if (distanceX < 3 && !hasImpacted && impactDir !== 0) {
    hasImpacted = true;
    wobble -= 0.06;
    wobbleVel -= 2.2;
    tiltVel += impactDir * 140;
    transformOrigin = impactDir > 0 ? 'right center' : 'left center';
  }

  const travelSpeedRatio = clamp(Math.abs(vx) / SPEED_NORM_PX_PER_SEC, 0, 1);
  const targetWobble = hasImpacted
    ? 0
    : Math.pow(travelSpeedRatio, 0.84) * cfg.maxStretch;
  const targetTilt = hasImpacted ? 0 : clamp(-vx / 260, -5.5, 5.5);

  for (let i = 0; i < subSteps; i += 1) {
    const aWobble = (targetWobble - wobble) * cfg.wobbleStiffness - wobbleVel * cfg.wobbleDamping;
    wobbleVel += aWobble * stepDt;
    wobble += wobbleVel * stepDt;

    const aTilt = (targetTilt - tilt) * cfg.tiltStiffness - tiltVel * cfg.tiltDamping;
    tiltVel += aTilt * stepDt;
    tilt += tiltVel * stepDt;
  }

  const speedX = Math.abs(vx);
  const speedW = Math.abs(vw);

  const posSettled = distanceX < 0.12 && distanceW < 0.12 && speedX < 1.2 && speedW < 1.2;
  const oscSettled =
    Math.abs(wobble) < 0.002 &&
    Math.abs(wobbleVel) < 0.03 &&
    Math.abs(tilt) < 0.08 &&
    Math.abs(tiltVel) < 0.8;

  if (posSettled && oscSettled) {
    return createSettledState(targetLeft, targetWidth);
  }

  const scaleX = computeScaleX(wobble);
  const scaleY = computeScaleY(scaleX);
  const skewX = clamp(tilt, -8, 8);
  const trailOffset = clamp(-vx * 0.015, -16, 16);
  const glintIntensity = computeGlint(vx, wobble);

  // Taper only the trailing edge from 20px down toward 7-10px while leading edge stays 20px.
  const normalizedSpeed = clamp(speedX / SPEED_NORM_PX_PER_SEC, 0, 1);
  const trailingTaperPx = clamp(Math.round(20 - normalizedSpeed * 12.5), 7, 20);
  const leftRadiusPx = vx > 18 ? trailingTaperPx : vx < -18 ? 20 : 999;
  const rightRadiusPx = vx < -18 ? trailingTaperPx : vx > 18 ? 20 : 999;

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
    transformOrigin,
    wobble,
    wobbleVel,
    tilt,
    tiltVel,
    impactDir,
    hasImpacted,
    lastTargetX,
    settled: false,
  };
}
