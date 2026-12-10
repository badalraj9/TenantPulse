import { describe, expect, it } from 'vitest';
import {
  createDropletState,
  getViewDirection,
  stepDropletPhysics,
} from '../lib/dropletPhysics';

describe('Liquid-glass droplet physics & page shift direction', () => {
  it('returns directional sign across ordered views', () => {
    expect(getViewDirection('overview', 'billing')).toBe(1);
    expect(getViewDirection('webhooks', 'usage')).toBe(-1);
    expect(getViewDirection('settings', 'settings')).toBe(0);
    expect(getViewDirection('overview', 'settings')).toBe(1);
    expect(getViewDirection('settings', 'overview')).toBe(-1);
  });

  it('stretches horizontally and compresses vertically during rapid transit, then settles cleanly', () => {
    let state = createDropletState({ left: 0, width: 96 });
    const target = { left: 280, width: 112 };

    let sawStretch = false;
    let sawSquashY = false;
    let sawGlint = false;
    let sawTrailingTaper = false;

    for (let frame = 0; frame < 180; frame += 1) {
      state = stepDropletPhysics(state, target, 1 / 60);
      if (state.scaleX > 1.04) {
        sawStretch = true;
      }
      if (state.scaleY < 0.98) {
        sawSquashY = true;
      }
      if (state.glintIntensity > 0.35) {
        sawGlint = true;
      }
      if (state.leftRadiusPx < 500) {
        sawTrailingTaper = true;
      }
      if (state.settled) {
        break;
      }
    }

    expect(sawStretch).toBe(true);
    expect(sawSquashY).toBe(true);
    expect(sawGlint).toBe(true);
    expect(sawTrailingTaper).toBe(true);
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
  });

  it('snaps immediately without deformation when reducedMotion is enabled', () => {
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
    expect(next.settled).toBe(true);
  });
});
