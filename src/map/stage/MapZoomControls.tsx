import { MAX_MAP_ZOOM, MIN_MAP_ZOOM } from '../renderer/viewportMath';
import type { HudLayout } from './hudLayout';

export interface MapZoomControlsProps {
  readonly zoom: number;
  readonly minZoom?: number;
  readonly layout: HudLayout;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onResetView: () => void;
}

export function MapZoomControls({
  zoom,
  minZoom = MIN_MAP_ZOOM,
  layout,
  onZoomIn,
  onZoomOut,
  onResetView,
}: MapZoomControlsProps) {
  const atMax = zoom >= MAX_MAP_ZOOM - 0.001;
  const atMin = zoom <= minZoom + 0.001;

  return (
    <div
      className="wf2-map-zoom-controls"
      style={{
        bottom: `${layout.zoomBottomPx}px`,
        right: `${layout.zoomRightPx}px`,
      }}
      role="group"
      aria-label="Map zoom controls"
      data-testid="map-zoom-controls"
      data-dock-layout={layout.mode}
    >
      <button
        type="button"
        className="wf2-zoom-btn"
        aria-label="Zoom in"
        title="Zoom in (+)"
        disabled={atMax}
        onClick={onZoomIn}
      >
        +
      </button>
      <div className="wf2-zoom-level-pill" data-testid="zoom-level-pill" aria-live="polite">
        z{zoom.toFixed(1)}
      </div>
      <button
        type="button"
        className="wf2-zoom-btn"
        aria-label="Zoom out"
        title="Zoom out (-)"
        disabled={atMin}
        onClick={onZoomOut}
      >
        &minus;
      </button>
      <button
        type="button"
        className="wf2-zoom-btn"
        aria-label="Reset map view"
        title="Reset map view (0)"
        onClick={onResetView}
      >
        &#8982;
      </button>
    </div>
  );
}
