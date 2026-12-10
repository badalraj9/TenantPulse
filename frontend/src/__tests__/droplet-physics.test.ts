import { describe, expect, it } from 'vitest';
import {
  createDropletState,
  getViewDirection,
  stepDropletPhysics,
  triggerDropletPress,
} from '../lib/dropletPhysics';
import {
  DEFAULT_SCROLL_COLLAPSE,
  createScrollCollapseState,
  isNavExpanded,
  stepScrollCollapse,
} from '../lib/navCollapse';

describe('Liquid-glass droplet physics & page shift direction', () => {
  it('returns directional sign across ordered views', () => {
    expect(getViewDirection('overview', 'billing')).toBe(1);
    expect(getViewDirection('webhooks', 'usage')).toBe(-1);
    expect(getViewDirection('settings', 'settings')).toBe(0);
    expect(getViewDirection('overview', 'settings')).toBe(1);
    expect(getViewDirection('settings', 'overview')).toBe(-1);
  });

  it('visibly slides across tabs in 100-300ms, impacts wall with multi-cycle wobble, and settles cleanly', () => {
    let state = createDropletState({ left: 0, width: 96 });
    const target = { left: 280, width: 112 };

    let sawStretch = false;
    let sawSkew = false;
    let sawCausticLag = false;
    let sawGlint = false;
    let arrivalFrame = -1;
    let postArrivalSquash = false;
    let postArrivalBulgeY = false;
    let postArrivalRebound = false;
    let postArrivalOriginRight = false;

    for (let frame = 0; frame < 180; frame += 1) {
      state = stepDropletPhysics(state, target, 1 / 60);
      if (state.scaleX > 1.04) {
        sawStretch = true;
      }
      if (Math.abs(state.skewX) > 1.5) {
        sawSkew = true;
      }
      if (Math.abs(state.trailOffset) > 4) {
        sawCausticLag = true;
      }
      if (state.glintIntensity > 0.35) {
        sawGlint = true;
      }
      if (arrivalFrame === -1 && Math.abs(target.left - state.x) < 3) {
        arrivalFrame = frame;
      }
      if (arrivalFrame !== -1 && !state.settled) {
        if (state.transformOrigin === 'right center') {
          postArrivalOriginRight = true;
        }
        if (state.scaleX < 0.98) {
          postArrivalSquash = true;
        }
        if (state.scaleY > 1.01) {
          postArrivalBulgeY = true;
        }
        if (postArrivalSquash && state.scaleX > 1.01) {
          postArrivalRebound = true;
        }
      }
      if (state.settled) {
        break;
      }
    }

    expect(arrivalFrame).toBeGreaterThanOrEqual(0);
    const arrivalMs = (arrivalFrame + 1) * (1000 / 60);
    expect(arrivalMs).toBeGreaterThanOrEqual(100);
    expect(arrivalMs).toBeLessThanOrEqual(300);
    expect(sawStretch).toBe(true);
    expect(sawSkew).toBe(true);
    expect(sawCausticLag).toBe(true);
    expect(sawGlint).toBe(true);
    expect(postArrivalOriginRight).toBe(true);
    expect(postArrivalSquash).toBe(true);
    expect(postArrivalBulgeY).toBe(true);
    expect(postArrivalRebound).toBe(true);

    expect(state.settled).toBe(true);
    expect(state.x).toBe(target.left);
    expect(state.width).toBe(target.width);
    expect(state.scaleX).toBe(1);
    expect(state.scaleY).toBe(1);
    expect(state.skewX).toBe(0);
    expect(state.trailOffset).toBe(0);
    expect(state.glintIntensity).toBe(0);
    expect(state.leftRadiusPx).toBe(999);
    expect(state.rightRadiusPx).toBe(999);
    expect(state.transformOrigin).toBe('center center');
  });

  it('maintains directional mirror symmetry between left-to-right and right-to-left transitions', () => {
    let lrState = createDropletState({ left: 0, width: 96 });
    const lrTarget = { left: 260, width: 108 };
    let lrTravelTaper = false;
    let lrImpactOrigin = false;

    for (let frame = 0; frame < 120; frame += 1) {
      lrState = stepDropletPhysics(lrState, lrTarget, 1 / 60);
      if (!lrState.hasImpacted && lrState.vx > 18) {
        if (lrState.leftRadiusPx < lrState.rightRadiusPx && lrState.rightRadiusPx === 20) {
          lrTravelTaper = true;
        }
      }
      if (lrState.hasImpacted && !lrState.settled && lrState.transformOrigin === 'right center') {
        lrImpactOrigin = true;
      }
      if (lrState.settled) {
        break;
      }
    }

    let rlState = createDropletState({ left: 260, width: 108 });
    const rlTarget = { left: 0, width: 96 };
    let rlTravelTaper = false;
    let rlImpactOrigin = false;

    for (let frame = 0; frame < 120; frame += 1) {
      rlState = stepDropletPhysics(rlState, rlTarget, 1 / 60);
      if (!rlState.hasImpacted && rlState.vx < -18) {
        if (rlState.rightRadiusPx < rlState.leftRadiusPx && rlState.leftRadiusPx === 20) {
          rlTravelTaper = true;
        }
      }
      if (rlState.hasImpacted && !rlState.settled && rlState.transformOrigin === 'left center') {
        rlImpactOrigin = true;
      }
      if (rlState.settled) {
        break;
      }
    }

    expect(lrTravelTaper).toBe(true);
    expect(lrImpactOrigin).toBe(true);
    expect(rlTravelTaper).toBe(true);
    expect(rlImpactOrigin).toBe(true);
    expect(lrState.settled).toBe(true);
    expect(rlState.settled).toBe(true);
  });

  it('applies tactile press compression via triggerDropletPress and recovers cleanly', () => {
    const rest = createDropletState({ left: 120, width: 100 });
    const pressed = triggerDropletPress(rest);

    expect(pressed.wobble).toBe(-0.055);
    expect(pressed.wobbleVel).toBe(-0.6);
    expect(pressed.scaleX).toBeLessThan(1);
    expect(pressed.scaleY).toBeGreaterThan(1);
    expect(pressed.settled).toBe(false);

    let state = pressed;
    let sawRebound = false;
    for (let frame = 0; frame < 120; frame += 1) {
      state = stepDropletPhysics(state, { left: 120, width: 100 }, 1 / 60);
      if (state.scaleX > 1.005) {
        sawRebound = true;
      }
      if (state.settled) {
        break;
      }
    }

    expect(sawRebound).toBe(true);
    expect(state.settled).toBe(true);
    expect(state.scaleX).toBe(1);
    expect(state.scaleY).toBe(1);
    expect(state.glintIntensity).toBe(0);
    expect(state.transformOrigin).toBe('center center');
  });

  it('snaps immediately without wobble or deformation when reducedMotion is enabled', () => {
    const initial = createDropletState({ left: 10, width: 90 });
    const next = stepDropletPhysics(
      initial,
      { left: 320, width: 120 },
      1 / 60,
      { reducedMotion: true },
    );

    expect(next.x).toBe(320);
    expect(next.width).toBe(120);
    expect(next.scaleX).toBe(1);
    expect(next.scaleY).toBe(1);
    expect(next.skewX).toBe(0);
    expect(next.wobble).toBe(0);
    expect(next.tilt).toBe(0);
    expect(next.transformOrigin).toBe('center center');
    expect(next.leftRadiusPx).toBe(999);
    expect(next.rightRadiusPx).toBe(999);
    expect(next.settled).toBe(true);
  });
});

describe('Navbar scroll-collapse and hover/focus expansion helper', () => {
  it('stays expanded at y <= 32 and clamps negative initial scroll', () => {
    let state = createScrollCollapseState(-25);
    expect(state).toEqual({
      collapsed: false,
      lastScrollY: 0,
      scrollDownAccum: 0,
      scrollUpAccum: 0,
    });

    state = stepScrollCollapse(state, 20);
    expect(state.collapsed).toBe(false);
    expect(state.lastScrollY).toBe(20);

    state = stepScrollCollapse(state, DEFAULT_SCROLL_COLLAPSE.collapseThresholdPx);
    expect(state.collapsed).toBe(false);
    expect(state.scrollDownAccum).toBe(0);
    expect(state.scrollUpAccum).toBe(0);
  });

  it('collapses only after scrolling past threshold + downDeltaPx and ignores tiny jitter', () => {
    let state = createScrollCollapseState(30);

    // Move past 32px by +4px (below downDeltaPx = 6) -> remains expanded
    state = stepScrollCollapse(state, 34);
    expect(state.collapsed).toBe(false);
    expect(state.scrollDownAccum).toBe(4);

    // Same y (delta === 0) keeps state unchanged
    state = stepScrollCollapse(state, 34);
    expect(state.collapsed).toBe(false);
    expect(state.scrollDownAccum).toBe(4);

    // Additional +2px down hits downDeltaPx = 6 -> collapses
    state = stepScrollCollapse(state, 36);
    expect(state.collapsed).toBe(true);
    expect(state.scrollDownAccum).toBe(6);
  });

  it('re-expands after upward scroll delta >= upDeltaPx or returning near top (<= 32)', () => {
    let state = createScrollCollapseState(0);
    state = stepScrollCollapse(state, 200);
    expect(state.collapsed).toBe(true);

    // Tiny upward jitter (4px < 6px) keeps navbar collapsed
    state = stepScrollCollapse(state, 196);
    expect(state.collapsed).toBe(true);
    expect(state.scrollUpAccum).toBe(4);

    // Cumulative upward scroll >= 6px restores expanded state
    state = stepScrollCollapse(state, 194);
    expect(state.collapsed).toBe(false);
    expect(state.scrollUpAccum).toBe(6);

    // Collapse again, then return near top <= 32
    state = stepScrollCollapse(state, 240);
    expect(state.collapsed).toBe(true);
    state = stepScrollCollapse(state, 32);
    expect(state.collapsed).toBe(false);
    expect(state.scrollDownAccum).toBe(0);
    expect(state.scrollUpAccum).toBe(0);
  });

  it('overrides collapse via isNavExpanded when hovered or focusWithin is true', () => {
    expect(isNavExpanded(false, false, false)).toBe(true);
    expect(isNavExpanded(true, false, false)).toBe(false);
    expect(isNavExpanded(true, true, false)).toBe(true);
    expect(isNavExpanded(true, false, true)).toBe(true);
    expect(isNavExpanded(true, true, true)).toBe(true);
  });
});
