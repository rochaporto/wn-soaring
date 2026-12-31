import type { InspectorDockMode } from '../contracts/inspector';

export const MOBILE_BREAKPOINT_PX = 720;
export const RAIL_MIN_PX = 180;
export const RAIL_MAX_PX = 340;
export const MAP_MIN_WIDTH_PX = 400;
export const MAP_MIN_HEIGHT_PX = 260;
export const SIDE_DOCK_MIN_PX = 320;
export const SIDE_DOCK_MAX_RATIO = 0.65;
export const BOTTOM_DOCK_MIN_PX = 220;
export const BOTTOM_DOCK_MAX_RATIO = 0.60;
export const NARROW_DESKTOP_AUTO_COLLAPSE_THRESHOLD_PX = 900;

/** Sanity persistence ceilings (never viewport-clamped during load/save). */
export const SIDE_DOCK_PERSIST_MAX_PX = 4096;
export const BOTTOM_DOCK_PERSIST_MAX_PX = 2400;

/** Matches --map-mobile-height in src/styles/tokens.css. */
export const MOBILE_MAP_HEIGHT_PX = 430;

/** Desktop breakpoint thresholds matching live src/styles/tokens.css. */
const WIDE_DESKTOP_MIN_WIDTH_PX = 1600;
const NARROW_DESKTOP_MAX_WIDTH_PX = 1024;
const COMPACT_DESKTOP_MAX_HEIGHT_PX = 820;

export type PaneId = 'rail' | 'sideDock' | 'bottomDock';

export interface RailExpandPillBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly gapBelowPx: number;
}

export const RAIL_EXPAND_PILL_BOX: RailExpandPillBox = {
  left: 12,
  top: 12,
  width: 108,
  height: 32,
  gapBelowPx: 10,
};

export interface PaneBounds {
  readonly min: number;
  readonly max: number;
}

export interface PaneLayoutInput {
  readonly viewportWidth: number;
  readonly viewportHeight?: number;
  readonly workspaceWidth: number;
  readonly workspaceHeight: number;
  readonly inspectorOpen: boolean;
  readonly inspectorDock: InspectorDockMode;
  readonly railWidthPx?: number;
  readonly sideDockWidthPx?: number;
  readonly bottomDockHeightPx?: number;
  readonly railCollapsed?: boolean;
}

export interface EffectivePaneLayout {
  readonly isMobile: boolean;
  readonly effectiveRailCollapsed: boolean;
  readonly railAutoCollapsed: boolean;
  readonly railWidthPx: number;
  readonly sideDockWidthPx: number;
  readonly bottomDockHeightPx: number;
  readonly mapWidthPx: number;
  readonly mapHeightPx: number;
  readonly railBounds: PaneBounds;
  readonly sideDockBounds: PaneBounds;
  readonly bottomDockBounds: PaneBounds;
  readonly isClamped: boolean;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function toFiniteNonNegativeInt(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

function toFiniteOptionalInt(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.round(value);
}

/**
 * Breakpoint default width for LayerRail matching live src/styles/tokens.css:
 * - >= 1600px: 264px
 * - <= 1024px: 206px
 * - 1025..1599px (baseline): 244px
 */
export function getDefaultRailWidth(viewportWidth: number): number {
  if (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth)) {
    return 244;
  }
  if (viewportWidth >= WIDE_DESKTOP_MIN_WIDTH_PX) return 264;
  if (viewportWidth <= NARROW_DESKTOP_MAX_WIDTH_PX) return 206;
  return 244;
}

/**
 * Breakpoint default width for Side InspectorDock matching live src/styles/tokens.css:
 * - >= 1600px: 440px
 * - <= 1024px: 340px
 * - 1025..1599px (baseline): 392px
 */
export function getDefaultSideDockWidth(viewportWidth: number): number {
  if (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth)) {
    return 392;
  }
  if (viewportWidth >= WIDE_DESKTOP_MIN_WIDTH_PX) return 440;
  if (viewportWidth <= NARROW_DESKTOP_MAX_WIDTH_PX) return 340;
  return 392;
}

/**
 * Breakpoint default height for Bottom InspectorDock matching live src/styles/tokens.css:
 * - >= 1600px: 360px (overrides compact-height rule per CSS cascade)
 * - <= 1024px: 280px
 * - 1025..1599px & viewportHeight <= 820px: 300px
 * - 1025..1599px (baseline): 320px
 */
export function getDefaultBottomDockHeight(viewportWidth: number, viewportHeight?: number): number {
  if (typeof viewportWidth !== 'number' || !Number.isFinite(viewportWidth)) {
    return 320;
  }
  if (viewportWidth >= WIDE_DESKTOP_MIN_WIDTH_PX) return 360;
  if (viewportWidth <= NARROW_DESKTOP_MAX_WIDTH_PX) return 280;
  if (
    typeof viewportHeight === 'number' &&
    Number.isFinite(viewportHeight) &&
    viewportHeight <= COMPACT_DESKTOP_MAX_HEIGHT_PX
  ) {
    return 300;
  }
  return 320;
}

/**
 * Pure non-destructive pane clamping and live drag-bounds solver (OD-1, OD-2, OD-5).
 *
 * Never mutates persisted preferences; computes effective dimensions for the current
 * viewport and workspace box while strictly protecting the desktop MapPane floor
 * (>= 400px wide in Side dock, >= 260px tall in Bottom dock).
 */
export function computeEffectivePaneLayout(input: PaneLayoutInput): EffectivePaneLayout {
  const vw = toFiniteNonNegativeInt(input.viewportWidth);
  const wsW = toFiniteNonNegativeInt(input.workspaceWidth);
  const wsH = toFiniteNonNegativeInt(input.workspaceHeight);

  const defaultRail = getDefaultRailWidth(vw);
  const defaultSideDock = getDefaultSideDockWidth(vw);
  const defaultBottomDock = getDefaultBottomDockHeight(vw, input.viewportHeight);

  if (vw <= MOBILE_BREAKPOINT_PX) {
    const mobileMaxSide = Math.max(SIDE_DOCK_MIN_PX, Math.floor(wsW * SIDE_DOCK_MAX_RATIO));
    const mobileMaxBottom = Math.max(BOTTOM_DOCK_MIN_PX, Math.floor(wsH * BOTTOM_DOCK_MAX_RATIO));
    return {
      isMobile: true,
      effectiveRailCollapsed: false,
      railAutoCollapsed: false,
      railWidthPx: wsW,
      sideDockWidthPx: wsW,
      bottomDockHeightPx: defaultBottomDock,
      mapWidthPx: wsW,
      mapHeightPx: MOBILE_MAP_HEIGHT_PX,
      railBounds: { min: RAIL_MIN_PX, max: RAIL_MAX_PX },
      sideDockBounds: { min: SIDE_DOCK_MIN_PX, max: mobileMaxSide },
      bottomDockBounds: { min: BOTTOM_DOCK_MIN_PX, max: mobileMaxBottom },
      isClamped: false,
    };
  }

  const prefRail = toFiniteOptionalInt(input.railWidthPx);
  const prefSideDock = toFiniteOptionalInt(input.sideDockWidthPx);
  const prefBottomDock = toFiniteOptionalInt(input.bottomDockHeightPx);
  const userRailCollapsed = input.railCollapsed === true;

  const requestedRail = prefRail ?? defaultRail;
  const requestedSideDock = prefSideDock ?? defaultSideDock;
  const requestedBottomDock = prefBottomDock ?? defaultBottomDock;

  const targetRail = clamp(requestedRail, RAIL_MIN_PX, RAIL_MAX_PX);
  const targetSideDock = Math.max(SIDE_DOCK_MIN_PX, requestedSideDock);
  const targetBottomDock = Math.max(BOTTOM_DOCK_MIN_PX, requestedBottomDock);

  const isSideDockActive = input.inspectorOpen && input.inspectorDock === 'side';
  const isBottomDockActive = input.inspectorOpen && input.inspectorDock === 'bottom';

  const ratioMaxSide = Math.floor(wsW * SIDE_DOCK_MAX_RATIO);

  // Bottom dock vertical axis: clamp to [220, min(floor(wsH * 0.60), wsH - 260)].
  // When workspaceHeight < 480, prioritize MAP_MIN_HEIGHT_PX = 260 gracefully.
  const ratioMaxBottom = Math.floor(wsH * BOTTOM_DOCK_MAX_RATIO);
  const mapFloorMaxBottom = Math.max(0, wsH - MAP_MIN_HEIGHT_PX);
  const maxBottom = Math.min(ratioMaxBottom, mapFloorMaxBottom);
  const minBottom = Math.min(BOTTOM_DOCK_MIN_PX, maxBottom);
  const bottomDockBounds: PaneBounds = { min: minBottom, max: maxBottom };
  const bottomDockHeightPx = clamp(targetBottomDock, minBottom, maxBottom);

  let effectiveRailCollapsed = userRailCollapsed;
  let railAutoCollapsed = false;
  let railWidthPx = 0;
  let sideDockWidthPx = 0;
  let railBounds: PaneBounds;
  let sideDockBounds: PaneBounds;

  if (isSideDockActive) {
    const autoCollapseRequired = wsW < NARROW_DESKTOP_AUTO_COLLAPSE_THRESHOLD_PX;
    railAutoCollapsed = !userRailCollapsed && autoCollapseRequired;
    effectiveRailCollapsed = userRailCollapsed || autoCollapseRequired;

    if (effectiveRailCollapsed) {
      railWidthPx = 0;
      const availForDock = Math.max(0, wsW - MAP_MIN_WIDTH_PX);
      const maxSide = Math.min(ratioMaxSide, availForDock);
      const minSide = Math.min(SIDE_DOCK_MIN_PX, maxSide);
      sideDockBounds = { min: minSide, max: maxSide };
      sideDockWidthPx = clamp(targetSideDock, minSide, maxSide);

      const maxRail = Math.min(RAIL_MAX_PX, Math.max(0, wsW - MAP_MIN_WIDTH_PX - sideDockWidthPx));
      const minRail = Math.min(RAIL_MIN_PX, maxRail);
      railBounds = { min: minRail, max: maxRail };
    } else {
      // wsW >= 900 => budget = wsW - 400 >= 500 >= RAIL_MIN_PX (180) + SIDE_DOCK_MIN_PX (320).
      const budget = wsW - MAP_MIN_WIDTH_PX;
      const desiredDock = clamp(targetSideDock, SIDE_DOCK_MIN_PX, Math.max(SIDE_DOCK_MIN_PX, ratioMaxSide));
      const desiredRail = targetRail;

      if (desiredRail + desiredDock <= budget) {
        railWidthPx = desiredRail;
        sideDockWidthPx = desiredDock;
      } else {
        // Deterministic shrink priority: shrink InspectorDock first down to 320px,
        // then shrink LayerRail down to 180px, preserving MapPane >= 400px at all times.
        const overflow = desiredRail + desiredDock - budget;
        const dockShrink = Math.min(overflow, desiredDock - SIDE_DOCK_MIN_PX);
        sideDockWidthPx = desiredDock - dockShrink;
        const remainingOverflow = overflow - dockShrink;
        const railShrink = Math.min(remainingOverflow, desiredRail - RAIL_MIN_PX);
        railWidthPx = desiredRail - railShrink;
      }

      // Live drag bounds relative to the active opposite pane.
      const maxRail = Math.min(RAIL_MAX_PX, Math.max(RAIL_MIN_PX, wsW - MAP_MIN_WIDTH_PX - sideDockWidthPx));
      railBounds = { min: RAIL_MIN_PX, max: maxRail };

      const maxSide = Math.min(
        Math.max(SIDE_DOCK_MIN_PX, ratioMaxSide),
        Math.max(SIDE_DOCK_MIN_PX, wsW - MAP_MIN_WIDTH_PX - railWidthPx),
      );
      sideDockBounds = { min: SIDE_DOCK_MIN_PX, max: maxSide };
    }
  } else {
    // Bottom dock or closed inspector: no auto-collapse of LayerRail (180 + 400 = 580 <= 721).
    const maxRail = Math.min(RAIL_MAX_PX, Math.max(0, wsW - MAP_MIN_WIDTH_PX));
    const minRail = Math.min(RAIL_MIN_PX, maxRail);
    railBounds = { min: minRail, max: maxRail };
    railWidthPx = effectiveRailCollapsed ? 0 : clamp(targetRail, minRail, maxRail);

    const maxSide = Math.min(ratioMaxSide, Math.max(0, wsW - MAP_MIN_WIDTH_PX - railWidthPx));
    const minSide = Math.min(SIDE_DOCK_MIN_PX, maxSide);
    sideDockBounds = { min: minSide, max: maxSide };
    sideDockWidthPx = clamp(targetSideDock, minSide, maxSide);
  }

  const mapWidthPx = Math.max(0, wsW - railWidthPx - (isSideDockActive ? sideDockWidthPx : 0));
  const mapHeightPx = Math.max(0, wsH - (isBottomDockActive ? bottomDockHeightPx : 0));

  const railClamped = railAutoCollapsed || (!effectiveRailCollapsed && railWidthPx !== requestedRail);
  const sideDockClamped = isSideDockActive && sideDockWidthPx !== requestedSideDock;
  const bottomDockClamped = isBottomDockActive && bottomDockHeightPx !== requestedBottomDock;
  const isClamped = railClamped || sideDockClamped || bottomDockClamped;

  return {
    isMobile: false,
    effectiveRailCollapsed,
    railAutoCollapsed,
    railWidthPx,
    sideDockWidthPx,
    bottomDockHeightPx,
    mapWidthPx,
    mapHeightPx,
    railBounds,
    sideDockBounds,
    bottomDockBounds,
    isClamped,
  };
}
