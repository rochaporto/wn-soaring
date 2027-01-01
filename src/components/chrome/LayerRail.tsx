import type { EnsembleStat, LocalPin, SoaringLayer } from '../../contracts/forecast';
import { CANONICAL_AIRFIELDS } from '../../domain/geo';
import {
  HIGH_SPREAD_HCRIT_M,
  HIGH_SPREAD_PFD_KM,
  LAYER_QUANTIZATION,
  SOARING_LAYERS,
} from '../../domain/layers';
import {
  formatAltitude,
  formatLayerValue,
  GLIDER_POLARS,
  OD4_FORMULA_TOOLTIP,
  V1_THERMAL_LAYERS_NOTE,
} from '../../domain/units';
import { selectIsHighSpread, useForecastStore } from '../../state';
import '../../styles/tokens.css';
import './chrome.css';

export interface LayerRailProps {
  readonly className?: string;
  readonly collapsed?: boolean;
  readonly onToggleCollapse?: () => void;
  readonly disableCollapseControls?: boolean;
}

export interface LayerRailExpandPillProps {
  readonly onExpand: () => void;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly className?: string;
}

export function LayerRailExpandPill({
  onExpand,
  disabled = false,
  ariaLabel = 'Expand layers panel',
  className,
}: LayerRailExpandPillProps) {
  return (
    <button
      type="button"
      className={`wf2-rail-expand-pill${className ? ` ${className}` : ''}`}
      data-testid="layer-rail-expand-btn"
      aria-label={ariaLabel}
      aria-expanded={false}
      disabled={disabled}
      tabIndex={disabled ? -1 : undefined}
      title={disabled ? undefined : ariaLabel}
      onClick={() => {
        if (!disabled) {
          onExpand();
        }
      }}
    >
      <span className="wf2-rail-expand-pill__icon" aria-hidden="true">
        ›
      </span>
      <span className="wf2-rail-expand-pill__label">Layers</span>
    </button>
  );
}

const ENSEMBLE_STATS: readonly {
  readonly id: EnsembleStat;
  readonly label: string;
  readonly title: string;
}[] = [
  { id: 'p10', label: 'p10', title: 'Conservative 10th percentile' },
  { id: 'p50', label: 'p50', title: 'Ensemble median (50th percentile)' },
  { id: 'p90', label: 'p90', title: 'Optimistic 90th percentile' },
  { id: 'spread', label: 'Spread', title: 'Ensemble spread (p90 - p10)' },
];

function isPolarDependentLayer(layer: SoaringLayer): boolean {
  return layer === 'pfd' || layer === 'xc';
}

function isPinSelected(
  pin: LocalPin,
  selectedPoint: ReturnType<typeof useForecastStore>['state']['selectedPoint'],
): boolean {
  if (!selectedPoint) return false;
  if (pin.airfieldId && selectedPoint.kind === 'airfield') {
    return selectedPoint.id === pin.airfieldId;
  }
  return Math.abs(selectedPoint.lat - pin.lat) < 0.005 && Math.abs(selectedPoint.lng - pin.lng) < 0.005;
}

export function LayerRail({
  className,
  collapsed = false,
  onToggleCollapse,
  disableCollapseControls = false,
}: LayerRailProps) {
  const { state, actions } = useForecastStore();

  const isHighSpread = selectIsHighSpread(state);
  const activePolarSpec = GLIDER_POLARS[state.polar];
  const airfields = state.manifest?.airfields ?? CANONICAL_AIRFIELDS;

  const handleHighSpreadClick = () => {
    const nextStat: EnsembleStat = state.stat === 'p10' ? 'p90' : 'p10';
    actions.setStat(nextStat);
  };

  const handleJumpAirfield = (airfieldId: string) => {
    actions.selectAirfield(airfieldId);
    actions.setInspectorOpen(true);
  };

  const handleJumpPin = (pin: LocalPin) => {
    if (pin.airfieldId) {
      actions.selectAirfield(pin.airfieldId);
    } else {
      actions.selectCoords(pin.lat, pin.lng);
    }
    actions.setInspectorOpen(true);
  };

  const highSpreadDetail =
    state.domainPeaks && state.domainPeaks.pfdSpreadMaxKm > HIGH_SPREAD_PFD_KM
      ? `> ${HIGH_SPREAD_PFD_KM} km PFD`
      : state.domainPeaks && state.domainPeaks.hcritSpreadMaxM > HIGH_SPREAD_HCRIT_M
        ? `> ${HIGH_SPREAD_HCRIT_M} m Hcrit`
        : 'p90 − p10 elevated';

  const highSpreadActionLabel =
    state.stat === 'p10'
      ? `High spread (${highSpreadDetail}) — viewing p10, tap for p90`
      : state.stat === 'p90'
        ? `High spread (${highSpreadDetail}) — viewing p90, tap for p10`
        : `High spread (${highSpreadDetail}) — tap to inspect p10/p90`;

  return (
    <aside
      className={`wn-layer-rail${className ? ` ${className}` : ''}`}
      aria-label="Soaring layers and uncertainty"
      data-collapsed={collapsed ? 'true' : undefined}
    >
      <div className="wn-rail-body">
        <div className="wn-rail-hdr">
          <h2 className="wn-rail-section-title">Soaring layers (v1)</h2>
          {onToggleCollapse && (
            <button
              type="button"
              className="wn-rail-collapse-btn"
              data-testid="layer-rail-collapse-btn"
              aria-label="Collapse layers panel"
              aria-expanded={!collapsed}
              disabled={disableCollapseControls}
              tabIndex={disableCollapseControls ? -1 : undefined}
              title={disableCollapseControls ? undefined : 'Collapse layers panel'}
              onClick={() => {
                if (!disableCollapseControls) {
                  onToggleCollapse();
                }
              }}
            >
              <span aria-hidden="true">‹</span>
            </button>
          )}
        </div>
        <div className="wn-layer-stack" role="group" aria-label="Primary soaring layers">
          {SOARING_LAYERS.map((layerId) => {
            const spec = LAYER_QUANTIZATION[layerId];
            const polarDependent = isPolarDependentLayer(layerId);
            const rawPeak = state.domainPeaks?.peaks[layerId];
            const peakLabel =
              rawPeak !== undefined
                ? formatLayerValue(layerId, rawPeak, state.units, { stat: state.stat })
                : '—';

            return (
              <button
                key={layerId}
                type="button"
                className="wn-layer-btn"
                data-testid={`layer-btn-${layerId}`}
                data-layer={layerId}
                aria-pressed={state.layer === layerId}
                aria-describedby={polarDependent ? 'wn-od4-formula-note' : undefined}
                title={polarDependent ? OD4_FORMULA_TOOLTIP : `${spec.label} (${spec.cadence})`}
                onClick={() => actions.setLayer(layerId)}
              >
                <span className="wn-layer-meta">
                  <span className="wn-layer-name">{spec.label}</span>
                  {polarDependent && (
                    <span className="wn-layer-sub">
                      <span className="wn-polar-pill">{activePolarSpec.shortLabel}</span>
                      <span className="wn-od4-tag">OD-4 · BL wind &amp; LCL</span>
                    </span>
                  )}
                </span>
                <span className="wn-layer-peak">{peakLabel}</span>
              </button>
            );
          })}
        </div>

        <p id="wn-od4-formula-note" className="wn-od4-note" title={OD4_FORMULA_TOOLTIP}>
          <strong>OD-4:</strong> PFD &amp; XC ({activePolarSpec.shortLabel}) model BL wind &amp; LCL
          per ensemble member.
        </p>

        <div className="wn-rail-divider" />

        <h2 className="wn-rail-section-title">Ensemble uncertainty</h2>
        <div className="wn-seg-group is-full" role="group" aria-label="Ensemble percentile">
          {ENSEMBLE_STATS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="wn-seg-btn"
              data-stat={item.id}
              aria-pressed={state.stat === item.id}
              title={item.title}
              onClick={() => actions.setStat(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {isHighSpread && (
          <button
            type="button"
            className="wn-spread-pill"
            data-testid="high-spread-pill"
            onClick={handleHighSpreadClick}
          >
            {highSpreadActionLabel}
          </button>
        )}

        <div className="wn-rail-divider" />

        <h2 className="wn-rail-section-title">Alpine &amp; flatland airfields</h2>
        <div className="wn-pins-list" role="group" aria-label="Canonical airfields">
          {airfields.map((af) => {
            const selected =
              state.selectedPoint?.kind === 'airfield' && state.selectedPoint.id === af.id;
            return (
              <button
                key={af.id}
                type="button"
                className="wn-pin-chip"
                data-airfield={af.id}
                aria-pressed={selected}
                title={`${af.name} · ${af.region} (${formatAltitude(af.elev_m, state.units)})`}
                onClick={() => handleJumpAirfield(af.id)}
              >
                <span className="wn-pin-label">{af.name}</span>
                <span className="wn-pin-elev">{formatAltitude(af.elev_m, state.units)}</span>
              </button>
            );
          })}
        </div>

        <div className="wn-rail-divider" />

        <h2 className="wn-rail-section-title">Local pins</h2>
        {state.localPins.length === 0 ? (
          <p className="wn-pins-empty">No saved pins yet.</p>
        ) : (
          <div className="wn-pins-list" role="group" aria-label="Saved local pins">
            {state.localPins.map((pin) => {
              const selected = isPinSelected(pin, state.selectedPoint);
              return (
                <div key={pin.id} className="wn-user-pin-row">
                  <button
                    type="button"
                    className="wn-pin-chip"
                    aria-pressed={selected}
                    title={`${pin.label} (${pin.lat.toFixed(2)}°N, ${pin.lng.toFixed(2)}°E)`}
                    onClick={() => handleJumpPin(pin)}
                  >
                    <span className="wn-pin-label">★ {pin.label}</span>
                    <span className="wn-pin-elev">
                      {pin.lat.toFixed(2)}°, {pin.lng.toFixed(2)}°
                    </span>
                  </button>
                  <button
                    type="button"
                    className="wn-pin-remove"
                    aria-label={`Remove pin ${pin.label}`}
                    title={`Remove ${pin.label}`}
                    onClick={() => {
                      actions.removeLocalPin(pin.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="wn-rail-footer">
        <div className="wn-roadmap-badge">
          <span className="wn-roadmap-tag">Iter 2</span>
          <span>Plug-in WeatherNext WF-1 switcher</span>
        </div>
        <div className="wn-roadmap-badge" title={V1_THERMAL_LAYERS_NOTE}>
          <span className="wn-roadmap-tag">Iter 3</span>
          <span>Cloudbase, cloud cover, rain &amp; multi-level winds</span>
        </div>
      </div>
    </aside>
  );
}
