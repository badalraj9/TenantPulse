export interface ScrollCollapseState {
  collapsed: boolean;
  lastScrollY: number;
  scrollDownAccum: number;
  scrollUpAccum: number;
}

export interface ScrollCollapseConfig {
  collapseThresholdPx: number;
  downDeltaPx: number;
  upDeltaPx: number;
}

export const DEFAULT_SCROLL_COLLAPSE: ScrollCollapseConfig = {
  collapseThresholdPx: 32,
  downDeltaPx: 6,
  upDeltaPx: 6,
};

export function createScrollCollapseState(initialScrollY = 0): ScrollCollapseState {
  const clamped = Number.isFinite(initialScrollY) ? Math.max(0, initialScrollY) : 0;
  return {
    collapsed: false,
    lastScrollY: clamped,
    scrollDownAccum: 0,
    scrollUpAccum: 0,
  };
}

export function stepScrollCollapse(
  state: ScrollCollapseState,
  nextScrollY: number,
  config: Partial<ScrollCollapseConfig> = {},
): ScrollCollapseState {
  const cfg: ScrollCollapseConfig = {
    ...DEFAULT_SCROLL_COLLAPSE,
    ...config,
  };

  const y = Number.isFinite(nextScrollY) ? Math.max(0, nextScrollY) : state.lastScrollY;
  if (y <= cfg.collapseThresholdPx) {
    return {
      collapsed: false,
      lastScrollY: y,
      scrollDownAccum: 0,
      scrollUpAccum: 0,
    };
  }

  const delta = y - state.lastScrollY;
  if (delta > 0) {
    const scrollDownAccum = state.scrollDownAccum + delta;
    return {
      collapsed: state.collapsed || scrollDownAccum >= cfg.downDeltaPx,
      lastScrollY: y,
      scrollDownAccum,
      scrollUpAccum: 0,
    };
  }

  if (delta < 0) {
    const scrollUpAccum = state.scrollUpAccum + Math.abs(delta);
    return {
      collapsed: state.collapsed && scrollUpAccum < cfg.upDeltaPx,
      lastScrollY: y,
      scrollDownAccum: 0,
      scrollUpAccum,
    };
  }

  return state.lastScrollY === y ? state : { ...state, lastScrollY: y };
}

export function isNavExpanded(
  scrollCollapsed: boolean,
  hovered: boolean,
  focusWithin: boolean,
): boolean {
  return !scrollCollapsed || hovered || focusWithin;
}
