import type {
  Airfield,
  EnsembleStat,
  GliderPolar,
  LocalPin,
  ModelId,
  PointAnalysisResponse,
  SoaringLayer,
  UnitSystem,
} from '../../contracts/forecast';
import { CANONICAL_AIRFIELDS } from '../../domain/geo';
import { computeAglM } from '../../domain/layers';
import {
  formatAltitude,
  formatAltitudePair,
  formatLayerValue,
  formatPfd,
  formatWstar,
  formatXcSpeed,
  GLIDER_POLARS,
} from '../../domain/units';
import type { HoveredPointState } from '../../state';
import type { HudLayout } from './hudLayout';

export interface MapHoverReadoutProps {
  readonly hoveredPoint: HoveredPointState | null;
  readonly selectedAnalysis: PointAnalysisResponse | null;
  readonly outsideDomain: boolean;
  readonly layer: SoaringLayer;
  readonly stat: EnsembleStat;
  readonly polar: GliderPolar;
  readonly units: UnitSystem;
  readonly hour: number;
  readonly activeModel: ModelId;
  readonly airfields?: readonly Airfield[];
  readonly localPins: readonly LocalPin[];
  readonly layout: HudLayout;
}

function formatCoords(lat: number, lng: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lng).toFixed(2)}°${ew}`;
}

function formatModelLabel(model: ModelId): string {
  return model === 'icon-ch1' ? 'ICON-CH1' : 'ICON-CH2';
}

function findMatchingPin(lat: number, lng: number, localPins: readonly LocalPin[]): LocalPin | undefined {
  return localPins.find(
    (pin) => Math.abs(pin.lat - lat) <= 0.08 && Math.abs(pin.lng - lng) <= 0.08,
  );
}

function activeLayerLabel(layer: SoaringLayer, polar: GliderPolar, stat: EnsembleStat): string {
  const polarLabel = GLIDER_POLARS[polar].label;
  const suffix = stat === 'spread' ? ' spread' : stat !== 'p50' ? ` (${stat})` : '';
  if (layer === 'pfd') return `PFD (${polarLabel})${suffix}`;
  if (layer === 'xc') return `XC speed (${polarLabel})${suffix}`;
  if (layer === 'hcrit') return `Thermal top${suffix}`;
  return `Thermals (W*)${suffix}`;
}

export function MapHoverReadout({
  hoveredPoint,
  selectedAnalysis,
  outsideDomain,
  layer,
  stat,
  polar,
  units,
  hour,
  activeModel,
  airfields = CANONICAL_AIRFIELDS,
  localPins,
  layout,
}: MapHoverReadoutProps) {
  const cardClassName = `wf2-hover-card${layout.compactHover ? ' wf2-hover-card--compact' : ''}`;
  const style = {
    top: `${layout.hoverTopPx}px`,
    left: `${layout.hoverLeftPx}px`,
    ...(layout.compactHover
      ? {
          maxWidth: `${layout.hoverWidthPx}px`,
          maxHeight: `${layout.hoverHeightPx}px`,
        }
      : {}),
  };

  if (hoveredPoint !== null) {
    if (!hoveredPoint.insideDomain) {
      return (
        <div className={cardClassName} style={style} data-testid="map-hover-readout" aria-live="polite">
          <div className="wf2-hover-title">
            <span>Outside ICON-CH domain</span>
          </div>
          <div className="wf2-hover-coords">
            {formatCoords(hoveredPoint.lat, hoveredPoint.lng)} · {formatModelLabel(activeModel)}
          </div>
          <div className="wf2-hover-note">
            Forecast values unavailable outside the ICON-CH Alpine domain.
          </div>
        </div>
      );
    }

    const matchedAirfield = hoveredPoint.airfieldId
      ? airfields.find((af) => af.id === hoveredPoint.airfieldId)
      : undefined;
    const matchedPin = matchedAirfield
      ? undefined
      : findMatchingPin(hoveredPoint.lat, hoveredPoint.lng, localPins);
    const title = matchedAirfield?.name ?? matchedPin?.label ?? 'Cursor readout';

    const valueLabel =
      hoveredPoint.value === null
        ? '—'
        : layer === 'hcrit' && stat !== 'spread' && hoveredPoint.hsurfM !== null
          ? formatAltitudePair(
              hoveredPoint.value,
              hoveredPoint.aglM ?? computeAglM(hoveredPoint.value, hoveredPoint.hsurfM),
              units,
            )
          : formatLayerValue(layer, hoveredPoint.value, units, {
              stat,
              hsurfM: hoveredPoint.hsurfM ?? undefined,
            });

    return (
      <div className={cardClassName} style={style} data-testid="map-hover-readout" aria-live="polite">
        <div className="wf2-hover-title">
          <span>{title}</span>
          <span className="wf2-hover-elev">
            {hoveredPoint.hsurfM !== null ? formatAltitude(hoveredPoint.hsurfM, units) : '—'}
          </span>
        </div>
        <div className="wf2-hover-coords">
          {formatCoords(hoveredPoint.lat, hoveredPoint.lng)} · {formatModelLabel(activeModel)}
        </div>
        <div className="wf2-hover-grid">
          <span className="wf2-hover-key">{activeLayerLabel(layer, polar, stat)}</span>
          <span className="wf2-hover-val" data-testid="hover-active-value">
            {valueLabel}
          </span>
        </div>
        {hoveredPoint.belowCutoff && (
          <div className="wf2-hover-note" data-testid="hover-cutoff-note">
            {layer === 'hcrit' && stat !== 'spread'
              ? 'Below 300 m AGL cutoff (transparent cutout)'
              : 'Below layer cutoff (transparent cutout)'}
          </div>
        )}
      </div>
    );
  }

  if (outsideDomain || (selectedAnalysis !== null && !selectedAnalysis.inside_domain)) {
    return (
      <div className={cardClassName} style={style} data-testid="map-hover-readout" aria-live="polite">
        <div className="wf2-hover-title">
          <span>Outside ICON-CH domain</span>
        </div>
        {selectedAnalysis && (
          <div className="wf2-hover-coords">
            {formatCoords(selectedAnalysis.lat, selectedAnalysis.lng)} · {formatModelLabel(selectedAnalysis.model)}
          </div>
        )}
        <div className="wf2-hover-note">
          Select an airfield or point inside the Alpine domain to inspect thermals.
        </div>
      </div>
    );
  }

  if (selectedAnalysis === null) {
    return null;
  }

  const polarSpec = GLIDER_POLARS[polar];
  const hourIdx = Math.max(0, selectedAnalysis.hours.indexOf(hour));
  const pfdQuantiles = selectedAnalysis.pfd_by_polar[polar];
  const pfdVal =
    stat === 'p10'
      ? pfdQuantiles.p10
      : stat === 'p90'
        ? pfdQuantiles.p90
        : stat === 'spread'
          ? Math.max(0, pfdQuantiles.p90 - pfdQuantiles.p10)
          : pfdQuantiles.p50;

  const wstarVal = selectedAnalysis.wstar[hourIdx] ?? 0;
  const hcritMsl = selectedAnalysis.hcrit_msl[hourIdx] ?? selectedAnalysis.hsurf_m;
  const hcritAgl = selectedAnalysis.hcrit_agl[hourIdx] ?? computeAglM(hcritMsl, selectedAnalysis.hsurf_m);
  const xcSeries = selectedAnalysis.xc_by_polar[polar];
  const xcVal = xcSeries[hourIdx] ?? 0;

  const matchedPin = selectedAnalysis.airfield
    ? undefined
    : findMatchingPin(selectedAnalysis.lat, selectedAnalysis.lng, localPins);
  const placeTitle = selectedAnalysis.airfield?.name ?? matchedPin?.label ?? 'Selected point';

  return (
    <div className="wf2-hover-card" style={style} data-testid="map-hover-readout" aria-live="polite">
      <div className="wf2-hover-title">
        <span>{placeTitle}</span>
        <span className="wf2-hover-elev">{formatAltitude(selectedAnalysis.hsurf_m, units)}</span>
      </div>
      <div className="wf2-hover-coords">
        {formatCoords(selectedAnalysis.lat, selectedAnalysis.lng)} · {formatModelLabel(selectedAnalysis.model)}
      </div>
      <div className="wf2-hover-grid">
        <span className="wf2-hover-key">
          PFD ({polarSpec.label}){stat === 'spread' ? ' spread' : ''}
        </span>
        <span className="wf2-hover-val">{formatPfd(pfdVal, units)}</span>

        <span className="wf2-hover-key">Thermals (W*)</span>
        <span className="wf2-hover-val">{formatWstar(wstarVal, units)}</span>

        <span className="wf2-hover-key">Thermal top</span>
        <span className="wf2-hover-val">{formatAltitudePair(hcritMsl, hcritAgl, units)}</span>

        <span className="wf2-hover-key">XC speed ({polarSpec.label})</span>
        <span className="wf2-hover-val">{formatXcSpeed(xcVal, units)}</span>
      </div>
    </div>
  );
}
