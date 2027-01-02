import type { InspectorDockMode } from '../../contracts/inspector';
import { MAP_MIN_HEIGHT_PX, RAIL_EXPAND_PILL_BOX } from '../../state/paneLayout';

const HUD_EDGE_PADDING_PX = 12;
const HUD_GAP_PX = 10;
const EXPAND_PILL_GAP_PX = 8;
const ZOOM_CONTROLS_WIDTH_PX = 36;
const ZOOM_CONTROLS_HEIGHT_PX = 132;
const LEGEND_WIDTH_DESKTOP_PX = 152;
const LEGEND_WIDTH_COMPACT_PX = 136;
const LEGEND_HEIGHT_FULL_PX = 276;
const LEGEND_HEIGHT_COMPACT_PX = 236;
const ATTRIBUTION_HEIGHT_PX = 30;
/** Matches .wf2-hover-card max-width (290px) and 4-row rendered height (~148px) in MapStage.css. */
const HOVER_CARD_WIDTH_PX = 290;
const HOVER_CARD_HEIGHT_PX = 152;
const BASE_SCRUBBER_CLEARANCE_PX = 84;
const MOBILE_SCRUBBER_CLEARANCE_PX = 72;
const BOTTOM_DOCK_LIFT_PX = 16;

export interface RailExpandPillBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const DEFAULT_RAIL_EXPAND_PILL_BOX: RailExpandPillBox = {
  left: RAIL_EXPAND_PILL_BOX.left,
  top: RAIL_EXPAND_PILL_BOX.top,
  width: RAIL_EXPAND_PILL_BOX.width,
  height: 34,
};

export type HudDockLayoutMode = 'side' | 'bottom' | 'closed';

export interface HudLayoutInput {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly inspectorOpen: boolean;
  readonly inspectorDock: InspectorDockMode;
  readonly railCollapsed?: boolean;
  readonly railExpandPillBox?: RailExpandPillBox;
}

export interface HudLayout {
  readonly mode: HudDockLayoutMode;
  readonly compactLegend: boolean;
  readonly compactHover: boolean;
  readonly legendTopPx: number;
  readonly legendRightPx: number;
  readonly legendWidthPx: number;
  readonly legendHeightPx: number;
  readonly zoomBottomPx: number;
  readonly zoomRightPx: number;
  readonly attributionBottomPx: number;
  readonly attributionLeftPx: number;
  readonly attributionMaxWidthPx: number;
  readonly hoverTopPx: number;
  readonly hoverLeftPx: number;
  readonly hoverWidthPx: number;
  readonly hoverHeightPx: number;
  readonly railCollapsed: boolean;
  readonly expandPill?: HudRect;
}

export interface HudRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface HudBoundingBoxes {
  readonly legend: HudRect;
  readonly zoomControls: HudRect;
  readonly attribution: HudRect;
  readonly hoverCard: HudRect;
  readonly expandPill?: HudRect;
}

export function rectsOverlap(a: HudRect, b: HudRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function validateExpandPillBox(box: RailExpandPillBox): HudRect {
  const { left, top, width, height } = box;
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    left < 0 ||
    top < 0 ||
    width <= 0 ||
    height <= 0
  ) {
    throw new RangeError(
      `Invalid railExpandPillBox: left=${String(left)}, top=${String(top)}, width=${String(width)}, height=${String(height)}`,
    );
  }
  const normLeft = Math.round(left);
  const normTop = Math.round(top);
  const normWidth = Math.round(width);
  const normHeight = Math.round(height);
  return {
    left: normLeft,
    top: normTop,
    right: normLeft + normWidth,
    bottom: normTop + normHeight,
  };
}

/**
 * Computes deterministic non-overlapping HUD offsets for Legend, Zoom Controls,
 * Attribution Footer, Hover Readout, and optional collapsed LayerRail expand pill
 * across Side, Bottom, and Closed Inspector modes — including tight map floors
 * down to 400x260 px.
 */
export function computeHudLayout(input: HudLayoutInput): HudLayout {
  const width = Math.max(320, Math.round(input.stageWidth));
  const height = Math.max(MAP_MIN_HEIGHT_PX, Math.round(input.stageHeight));

  const mode: HudDockLayoutMode = !input.inspectorOpen
    ? 'closed'
    : input.inspectorDock === 'bottom'
      ? 'bottom'
      : 'side';

  const isCompactWidth = width <= 720;
  const baseClearance = isCompactWidth ? MOBILE_SCRUBBER_CLEARANCE_PX : BASE_SCRUBBER_CLEARANCE_PX;
  const isBottomDock = mode === 'bottom';

  // Shift zoom controls & attribution cleanly above the Bottom Inspector dock / scrubber zone.
  const zoomBottomPx = isBottomDock ? baseClearance + BOTTOM_DOCK_LIFT_PX : baseClearance;
  const zoomRightPx = HUD_EDGE_PADDING_PX;

  const attributionBottomPx = zoomBottomPx;
  const attributionLeftPx = HUD_EDGE_PADDING_PX;
  const attributionMaxWidthPx = Math.max(
    180,
    width - attributionLeftPx - zoomRightPx - ZOOM_CONTROLS_WIDTH_PX - HUD_GAP_PX,
  );
  const attributionTopPx = height - attributionBottomPx - ATTRIBUTION_HEIGHT_PX;

  // Determine whether top-right Legend and bottom-right Zoom Controls would collide vertically.
  const zoomTopPx = height - zoomBottomPx - ZOOM_CONTROLS_HEIGHT_PX;
  const legendTopPx = HUD_EDGE_PADDING_PX;
  const legendBottomIfFull = legendTopPx + LEGEND_HEIGHT_FULL_PX;
  const wouldCollideVertically = legendBottomIfFull + HUD_GAP_PX > zoomTopPx;

  const shiftLegendLeft = isBottomDock || wouldCollideVertically;
  const legendRightPx = shiftLegendLeft
    ? zoomRightPx + ZOOM_CONTROLS_WIDTH_PX + HUD_GAP_PX
    : HUD_EDGE_PADDING_PX;

  const legendWidthPx =
    isCompactWidth || width <= 1024 ? LEGEND_WIDTH_COMPACT_PX : LEGEND_WIDTH_DESKTOP_PX;
  const baseLegendHeightPx =
    isBottomDock || wouldCollideVertically ? LEGEND_HEIGHT_COMPACT_PX : LEGEND_HEIGHT_FULL_PX;
  const maxLegendHeightPx = Math.max(1, attributionTopPx - HUD_GAP_PX - legendTopPx);
  const legendHeightPx = Math.min(baseLegendHeightPx, maxLegendHeightPx);
  const compactLegend =
    isBottomDock || wouldCollideVertically || legendHeightPx < LEGEND_HEIGHT_FULL_PX;

  const railCollapsed = input.railCollapsed === true;
  const expandPill = railCollapsed
    ? validateExpandPillBox(input.railExpandPillBox ?? DEFAULT_RAIL_EXPAND_PILL_BOX)
    : undefined;

  const hoverLeftPx = HUD_EDGE_PADDING_PX;
  const hoverTopPx = expandPill ? expandPill.bottom + EXPAND_PILL_GAP_PX : HUD_EDGE_PADDING_PX;

  // Constrain hover card inside the horizontal space left of Legend and vertical space above Attribution.
  const legendLeftPx = width - legendRightPx - legendWidthPx;
  const maxHoverWidthPx = Math.max(1, legendLeftPx - HUD_GAP_PX - hoverLeftPx);
  const hoverWidthPx = Math.min(HOVER_CARD_WIDTH_PX, maxHoverWidthPx);

  const maxHoverHeightPx = Math.max(1, attributionTopPx - HUD_GAP_PX - hoverTopPx);
  const hoverHeightPx = Math.min(HOVER_CARD_HEIGHT_PX, maxHoverHeightPx);
  const compactHover =
    hoverWidthPx < HOVER_CARD_WIDTH_PX || hoverHeightPx < HOVER_CARD_HEIGHT_PX;

  return {
    mode,
    compactLegend,
    compactHover,
    legendTopPx,
    legendRightPx,
    legendWidthPx,
    legendHeightPx,
    zoomBottomPx,
    zoomRightPx,
    attributionBottomPx,
    attributionLeftPx,
    attributionMaxWidthPx,
    hoverTopPx,
    hoverLeftPx,
    hoverWidthPx,
    hoverHeightPx,
    railCollapsed,
    ...(expandPill ? { expandPill } : {}),
  };
}

export function computeHudBoundingBoxes(
  stageWidth: number,
  stageHeight: number,
  layout: HudLayout,
): HudBoundingBoxes {
  const w = Math.max(320, Math.round(stageWidth));
  const h = Math.max(MAP_MIN_HEIGHT_PX, Math.round(stageHeight));

  const legend: HudRect = {
    left: w - layout.legendRightPx - layout.legendWidthPx,
    top: layout.legendTopPx,
    right: w - layout.legendRightPx,
    bottom: layout.legendTopPx + layout.legendHeightPx,
  };

  const zoomControls: HudRect = {
    left: w - layout.zoomRightPx - ZOOM_CONTROLS_WIDTH_PX,
    top: h - layout.zoomBottomPx - ZOOM_CONTROLS_HEIGHT_PX,
    right: w - layout.zoomRightPx,
    bottom: h - layout.zoomBottomPx,
  };

  const attribution: HudRect = {
    left: layout.attributionLeftPx,
    top: h - layout.attributionBottomPx - ATTRIBUTION_HEIGHT_PX,
    right: Math.min(
      w - layout.zoomRightPx - ZOOM_CONTROLS_WIDTH_PX - HUD_GAP_PX,
      layout.attributionLeftPx + layout.attributionMaxWidthPx,
    ),
    bottom: h - layout.attributionBottomPx,
  };

  const hoverCard: HudRect = {
    left: layout.hoverLeftPx,
    top: layout.hoverTopPx,
    right: layout.hoverLeftPx + layout.hoverWidthPx,
    bottom: layout.hoverTopPx + layout.hoverHeightPx,
  };

  return {
    legend,
    zoomControls,
    attribution,
    hoverCard,
    ...(layout.expandPill ? { expandPill: layout.expandPill } : {}),
  };
}
