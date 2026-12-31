import type { InspectorDockMode } from '../../contracts/inspector';

export const HUD_EDGE_PADDING_PX = 12;
export const HUD_GAP_PX = 10;
export const ZOOM_CONTROLS_WIDTH_PX = 36;
export const ZOOM_CONTROLS_HEIGHT_PX = 132;
export const LEGEND_WIDTH_DESKTOP_PX = 152;
export const LEGEND_WIDTH_COMPACT_PX = 136;
export const LEGEND_HEIGHT_FULL_PX = 276;
export const LEGEND_HEIGHT_COMPACT_PX = 236;
export const ATTRIBUTION_HEIGHT_PX = 30;
export const HOVER_CARD_WIDTH_PX = 236;
export const HOVER_CARD_HEIGHT_PX = 128;
export const BASE_SCRUBBER_CLEARANCE_PX = 84;
export const MOBILE_SCRUBBER_CLEARANCE_PX = 72;
export const BOTTOM_DOCK_LIFT_PX = 16;

export type HudDockLayoutMode = 'side' | 'bottom' | 'closed';

export interface HudLayoutInput {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly inspectorOpen: boolean;
  readonly inspectorDock: InspectorDockMode;
}

export interface HudLayout {
  readonly mode: HudDockLayoutMode;
  readonly compactLegend: boolean;
  readonly legendTopPx: number;
  readonly legendRightPx: number;
  readonly legendWidthPx: number;
  readonly zoomBottomPx: number;
  readonly zoomRightPx: number;
  readonly attributionBottomPx: number;
  readonly attributionLeftPx: number;
  readonly attributionMaxWidthPx: number;
  readonly hoverTopPx: number;
  readonly hoverLeftPx: number;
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
}

export function rectsOverlap(a: HudRect, b: HudRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * Computes deterministic non-overlapping HUD offsets for Legend, Zoom Controls,
 * Attribution Footer, and Hover Readout across Side, Bottom, and Closed Inspector modes.
 */
export function computeHudLayout(input: HudLayoutInput): HudLayout {
  const width = Math.max(320, Math.round(input.stageWidth));
  const height = Math.max(300, Math.round(input.stageHeight));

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

  // Determine whether top-right Legend and bottom-right Zoom Controls would collide vertically.
  const zoomTopPx = height - zoomBottomPx - ZOOM_CONTROLS_HEIGHT_PX;
  const legendBottomIfFull = HUD_EDGE_PADDING_PX + LEGEND_HEIGHT_FULL_PX;
  const wouldCollideVertically = legendBottomIfFull + HUD_GAP_PX > zoomTopPx;

  const shiftLegendLeft = isBottomDock || wouldCollideVertically;
  const legendRightPx = shiftLegendLeft
    ? zoomRightPx + ZOOM_CONTROLS_WIDTH_PX + HUD_GAP_PX
    : HUD_EDGE_PADDING_PX;

  const legendWidthPx = isCompactWidth || width <= 1024 ? LEGEND_WIDTH_COMPACT_PX : LEGEND_WIDTH_DESKTOP_PX;
  const compactLegend = isBottomDock || wouldCollideVertically;

  return {
    mode,
    compactLegend,
    legendTopPx: HUD_EDGE_PADDING_PX,
    legendRightPx,
    legendWidthPx,
    zoomBottomPx,
    zoomRightPx,
    attributionBottomPx,
    attributionLeftPx,
    attributionMaxWidthPx,
    hoverTopPx: HUD_EDGE_PADDING_PX,
    hoverLeftPx: HUD_EDGE_PADDING_PX,
  };
}

export function computeHudBoundingBoxes(
  stageWidth: number,
  stageHeight: number,
  layout: HudLayout,
): HudBoundingBoxes {
  const w = Math.max(320, Math.round(stageWidth));
  const h = Math.max(300, Math.round(stageHeight));
  const legendHeight = layout.compactLegend ? LEGEND_HEIGHT_COMPACT_PX : LEGEND_HEIGHT_FULL_PX;

  const legend: HudRect = {
    left: w - layout.legendRightPx - layout.legendWidthPx,
    top: layout.legendTopPx,
    right: w - layout.legendRightPx,
    bottom: layout.legendTopPx + legendHeight,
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
    right: Math.min(w - layout.zoomRightPx - ZOOM_CONTROLS_WIDTH_PX - HUD_GAP_PX, layout.attributionLeftPx + layout.attributionMaxWidthPx),
    bottom: h - layout.attributionBottomPx,
  };

  const hoverCard: HudRect = {
    left: layout.hoverLeftPx,
    top: layout.hoverTopPx,
    right: layout.hoverLeftPx + HOVER_CARD_WIDTH_PX,
    bottom: layout.hoverTopPx + HOVER_CARD_HEIGHT_PX,
  };

  return { legend, zoomControls, attribution, hoverCard };
}
