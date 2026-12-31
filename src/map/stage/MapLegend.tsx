import type {
  EnsembleStat,
  GliderPolar,
  SoaringLayer,
  UnitSystem,
} from '../../contracts/forecast';
import { LAYER_QUANTIZATION } from '../../domain/layers';
import { GLIDER_POLARS, unitLabelForLayer } from '../../domain/units';
import { OVERLAY_OPACITY_MAX, OVERLAY_OPACITY_MIN } from '../../state/storage';
import { getLegendStops } from '../../styles/palettes';
import type { HudLayout } from './hudLayout';

export interface MapLegendProps {
  readonly layer: SoaringLayer;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly units: UnitSystem;
  readonly overlayOpacity: number;
  readonly cvdSafe: boolean;
  readonly layout: HudLayout;
  readonly onChangeOpacity: (opacityPercent: number) => void;
  readonly onToggleCvd: (cvdSafe: boolean) => void;
}

export function MapLegend({
  layer,
  stat,
  polar,
  units,
  overlayOpacity,
  cvdSafe,
  layout,
  onChangeOpacity,
  onToggleCvd,
}: MapLegendProps) {
  const stops = getLegendStops(layer, {
    stat,
    cvd: cvdSafe,
    order: 'desc',
  });
  const spec = LAYER_QUANTIZATION[layer];
  const unitLabel = unitLabelForLayer(layer, units);
  const subtitle =
    layer === 'pfd' || layer === 'xc'
      ? GLIDER_POLARS[polar].shortLabel
      : stat;

  return (
    <aside
      className={`wf2-legend-card${layout.compactLegend ? ' wf2-legend-card--compact' : ''}`}
      style={{
        top: `${layout.legendTopPx}px`,
        right: `${layout.legendRightPx}px`,
        width: `${layout.legendWidthPx}px`,
      }}
      aria-label="Color scale legend"
      data-testid="map-legend"
      data-dock-layout={layout.mode}
    >
      <div className="wf2-legend-hdr">
        <span>
          {spec.shortLabel} ({unitLabel})
        </span>
        <span className="wf2-legend-sub" data-testid="legend-context-label">
          {subtitle}
        </span>
      </div>

      {stat === 'spread' && (
        <div className="wf2-legend-spread-badge" data-testid="legend-spread-badge">
          Spread (p90 − p10)
        </div>
      )}

      <div className="wf2-legend-swatches">
        {stops.map((stop) => (
          <div className="wf2-swatch-row" key={`${layer}-${stat}-${stop.index}`}>
            <span
              className={`wf2-swatch-box${stop.isCutoff ? ' wf2-swatch-box--cutoff' : ''}`}
              style={stop.isCutoff ? undefined : { backgroundColor: stop.hex }}
              aria-hidden="true"
            />
            <span>{units === 'aviation' ? stop.aviationLabel : stop.label}</span>
          </div>
        ))}
      </div>

      <div className="wf2-legend-actions">
        <label className="wf2-opacity-control">
          <span className="wf2-opacity-row">
            <span>Overlay opacity</span>
            <span data-testid="opacity-value">{overlayOpacity}%</span>
          </span>
          <input
            type="range"
            className="wf2-opacity-slider"
            aria-label="Overlay opacity"
            min={OVERLAY_OPACITY_MIN}
            max={OVERLAY_OPACITY_MAX}
            step={1}
            value={overlayOpacity}
            onChange={(e) => onChangeOpacity(Number(e.target.value))}
          />
        </label>

        <label className="wf2-mini-toggle">
          <input
            type="checkbox"
            checked={cvdSafe}
            onChange={(e) => onToggleCvd(e.target.checked)}
          />
          <span>Colorblind-safe ramp</span>
        </label>
      </div>
    </aside>
  );
}
