import { type KeyboardEvent, useMemo, useRef } from 'react';
import type {
  EnsembleStat,
  GliderPolar,
  PointAnalysisResponse,
  UnitSystem,
} from '../../contracts/forecast';
import type { InspectorViewProps, InspectorViewSpec } from '../../contracts/inspector';
import { computeAglM, encodeLayerValue, isBelowCutoff } from '../../domain/layers';
import {
  convertAltitude,
  formatAltitude,
  formatAltitudePair,
  formatLayerValue,
  formatPfd,
  formatWstar,
  formatXcSpeed,
  GLIDER_POLARS,
  OD4_FORMULA_TOOLTIP,
} from '../../domain/units';
import { lookupByteRgba } from '../../styles/palettes';
import './meteogram.css';

export interface MeteogramKpiSummary {
  readonly activeHour: number;
  readonly activeIndex: number;
  readonly polarLabel: string;
  readonly polarShortLabel: string;
  readonly pfdValue: number;
  readonly pfdFormatted: string;
  readonly pfdNote: string;
  readonly wstarValue: number;
  readonly wstarFormatted: string;
  readonly wstarNote: string;
  readonly hcritMslM: number;
  readonly hcritAglM: number;
  readonly hcritMslFormatted: string;
  readonly hcritAglFormatted: string;
  readonly hcritPairFormatted: string;
  readonly hcritSpreadFormatted: string | null;
  readonly xcValue: number;
  readonly xcFormatted: string;
  readonly xcNote: string;
  readonly convectiveWindow: string | null;
  readonly formulaTooltip: string;
}

const SVG_WIDTH = 360;
const SVG_HEIGHT = 204;
const PLOT_LEFT = 42;
const PLOT_RIGHT = 348;
const PLOT_TOP = 14;
const PLOT_BOTTOM = 172;
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT;
const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP;

function formatHourClock(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function resolveHourIndex(hours: readonly number[], targetHour: number): number {
  if (hours.length === 0) return -1;
  const exact = hours.indexOf(targetHour);
  if (exact >= 0) return exact;
  let bestIdx = 0;
  let bestDiff = Math.abs(hours[0]! - targetHour);
  for (let i = 1; i < hours.length; i += 1) {
    const diff = Math.abs(hours[i]! - targetHour);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function computeConvectiveWindow(analysis: PointAnalysisResponse): string | null {
  let firstHour: number | null = null;
  let lastHour: number | null = null;
  for (let i = 0; i < analysis.hours.length; i += 1) {
    const wVal = analysis.wstar[i] ?? 0;
    const hcritMsl = analysis.hcrit_msl[i] ?? 0;
    const soarable =
      !isBelowCutoff('wstar', wVal, { stat: 'p50' }) &&
      !isBelowCutoff('hcrit', hcritMsl, { stat: 'p50', hsurfM: analysis.hsurf_m });
    if (soarable) {
      const hr = analysis.hours[i]!;
      if (firstHour === null) firstHour = hr;
      lastHour = hr;
    }
  }
  if (firstHour === null || lastHour === null) return null;
  return `${formatHourClock(firstHour)}–${formatHourClock(lastHour)}`;
}

/**
 * Pure KPI derivation strictly formatted through `src/domain/units.ts` so every
 * displayed metric matches map hover readouts (`formatLayerValue`) with zero
 * rounding drift.
 */
export function buildMeteogramKpis(
  analysis: PointAnalysisResponse,
  hour: number,
  polar: GliderPolar,
  stat: EnsembleStat,
  units: UnitSystem,
): MeteogramKpiSummary {
  const polarSpec = GLIDER_POLARS[polar];
  const idx = resolveHourIndex(analysis.hours, hour);
  const activeHour = idx >= 0 ? analysis.hours[idx]! : hour;

  const pfdQuantiles = analysis.pfd_by_polar[polar];
  const pfdValue =
    stat === 'spread'
      ? Math.max(0, pfdQuantiles.p90 - pfdQuantiles.p10)
      : pfdQuantiles[stat];
  const pfdFormatted = formatLayerValue('pfd', pfdValue, units, { stat });
  const pfdNonSoarable = pfdQuantiles.p50 <= 0 && pfdQuantiles.p90 <= 0;
  const pfdNote = pfdNonSoarable
    ? 'Non-soarable conditions'
    : stat === 'spread'
      ? `p50 ${formatPfd(pfdQuantiles.p50, units)} · p90 − p10`
      : `p10 ${formatPfd(pfdQuantiles.p10, units)} – p90 ${formatPfd(pfdQuantiles.p90, units)}`;

  const baseWstar = idx >= 0 ? (analysis.wstar[idx] ?? 0) : 0;
  const hasWstarSpread =
    idx >= 0 &&
    analysis.wstar_p10 !== undefined &&
    analysis.wstar_p90 !== undefined &&
    idx < analysis.wstar_p10.length &&
    idx < analysis.wstar_p90.length;
  const wstarValue =
    stat === 'spread' && hasWstarSpread
      ? Math.max(0, analysis.wstar_p90![idx]! - analysis.wstar_p10![idx]!)
      : baseWstar;
  const wstarFormatted = formatLayerValue('wstar', wstarValue, units, { stat });

  let peakWstar = 0;
  let peakWstarHour = activeHour;
  for (let i = 0; i < analysis.hours.length; i += 1) {
    const val = analysis.wstar[i] ?? 0;
    if (val > peakWstar) {
      peakWstar = val;
      peakWstarHour = analysis.hours[i]!;
    }
  }
  const wstarNote =
    stat === 'spread' && hasWstarSpread
      ? `p50 ${formatWstar(baseWstar, units)} · p90 − p10`
      : peakWstar > 0
        ? `Peak ${formatWstar(peakWstar, units)} at ${formatHourClock(peakWstarHour)}`
        : 'No thermal lift';

  const hcritMslM = idx >= 0 ? (analysis.hcrit_msl[idx] ?? analysis.hsurf_m) : analysis.hsurf_m;
  const hcritAglM =
    idx >= 0 && idx < analysis.hcrit_agl.length
      ? analysis.hcrit_agl[idx]!
      : computeAglM(hcritMslM, analysis.hsurf_m);
  const hcritMslFormatted = `${formatAltitude(hcritMslM, units)} MSL`;
  const hcritAglFormatted = `${formatAltitude(hcritAglM, units)} AGL`;
  const hcritPairFormatted = formatAltitudePair(hcritMslM, hcritAglM, units);

  const hasHcritSpread =
    idx >= 0 &&
    analysis.hcrit_p10_msl !== undefined &&
    analysis.hcrit_p90_msl !== undefined &&
    idx < analysis.hcrit_p10_msl.length &&
    idx < analysis.hcrit_p90_msl.length;
  const hcritSpreadFormatted =
    stat === 'spread' && hasHcritSpread
      ? formatLayerValue(
          'hcrit',
          Math.max(0, analysis.hcrit_p90_msl![idx]! - analysis.hcrit_p10_msl![idx]!),
          units,
          { stat: 'spread' },
        )
      : null;

  const xcSeries = analysis.xc_by_polar[polar];
  const xcValue = idx >= 0 ? (xcSeries[idx] ?? 0) : 0;
  const xcFormatted = formatLayerValue('xc', xcValue, units, { stat });
  const convectiveWindow = computeConvectiveWindow(analysis);
  let peakXc = 0;
  for (let i = 0; i < xcSeries.length; i += 1) {
    if (xcSeries[i]! > peakXc) peakXc = xcSeries[i]!;
  }
  const xcNote =
    convectiveWindow !== null
      ? `Window ${convectiveWindow} · peak ${formatXcSpeed(peakXc, units)}`
      : 'No convective window';

  return {
    activeHour,
    activeIndex: idx,
    polarLabel: polarSpec.label,
    polarShortLabel: polarSpec.shortLabel,
    pfdValue,
    pfdFormatted,
    pfdNote,
    wstarValue,
    wstarFormatted,
    wstarNote,
    hcritMslM,
    hcritAglM,
    hcritMslFormatted,
    hcritAglFormatted,
    hcritPairFormatted,
    hcritSpreadFormatted,
    xcValue,
    xcFormatted,
    xcNote,
    convectiveWindow,
    formulaTooltip: OD4_FORMULA_TOOLTIP,
  };
}

function wstarBarFill(wstarMs: number, theme: 'light' | 'dark'): string {
  const byte = encodeLayerValue('wstar', Math.max(0, wstarMs), 'p50');
  const rgba = lookupByteRgba('wstar', byte, { stat: 'p50' });
  if (rgba[3] === 0) {
    return theme === 'dark' ? '#334155' : '#cbd5e1';
  }
  return `rgb(${rgba[0]}, ${rgba[1]}, ${rgba[2]})`;
}

function formatAxisAltTick(altM: number, units: UnitSystem): string {
  if (units === 'aviation') {
    const ft = convertAltitude(altM, 'aviation');
    return `${(ft / 1000).toFixed(1)}k ft`;
  }
  return `${(altM / 1000).toFixed(1).replace(/\.0$/, '')} km`;
}

export function MeteogramSvg({
  analysis,
  loading,
  error,
  hour,
  polar,
  stat,
  units,
  theme,
  dockMode,
  onSelectHour,
  onRetry,
}: InspectorViewProps) {
  const hourRectRefs = useRef<Map<number, SVGRectElement | null>>(new Map());
  const kpis = useMemo(() => {
    if (!analysis || !analysis.inside_domain) return null;
    return buildMeteogramKpis(analysis, hour, polar, stat, units);
  }, [analysis, hour, polar, stat, units]);

  if (loading && !analysis) {
    return (
      <section
        className="meteogram-view"
        data-theme={theme}
        data-dock={dockMode}
        aria-label="TopTherm meteogram"
      >
        <div className="meteogram-state" role="status" aria-busy="true">
          <h3 className="meteogram-state__title">Loading point meteogram…</h3>
          <div className="meteogram-skeleton" />
          <div className="meteogram-skeleton" />
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section
        className="meteogram-view"
        data-theme={theme}
        data-dock={dockMode}
        aria-label="TopTherm meteogram"
      >
        <div className="meteogram-state meteogram-state--error" role="alert">
          <h3 className="meteogram-state__title">Point meteogram unavailable</h3>
          <div>{error}</div>
          {onRetry && (
            <button type="button" className="meteogram-retry-btn" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      </section>
    );
  }

  if (!analysis) {
    return (
      <section
        className="meteogram-view"
        data-theme={theme}
        data-dock={dockMode}
        aria-label="TopTherm meteogram"
      >
        <div className="meteogram-state" role="status">
          <h3 className="meteogram-state__title">Select a point on the map</h3>
          <div>Click any airfield or Alpine coordinate to inspect its TopTherm diurnal profile.</div>
        </div>
      </section>
    );
  }

  if (!analysis.inside_domain || !kpis) {
    return (
      <section
        className="meteogram-view"
        data-theme={theme}
        data-dock={dockMode}
        aria-label="TopTherm meteogram"
      >
        <div className="meteogram-state" role="status">
          <h3 className="meteogram-state__title">Outside ICON-CH forecast domain</h3>
          <div>
            Selected coordinate ({analysis.lat.toFixed(2)}°, {analysis.lng.toFixed(2)}°) lies
            outside the Alpine forecast grid. Choose a point inside the domain to view the
            meteogram.
          </div>
        </div>
      </section>
    );
  }

  const dark = theme === 'dark';
  const fgColor = dark ? '#f1f5f9' : '#0f172a';
  const mutedColor = dark ? '#94a3b8' : '#475569';
  const gridColor = dark ? '#293548' : '#e2e8f0';
  const accentColor = dark ? '#60a5fa' : '#1d4ed8';
  const accentSoft = dark ? 'rgba(96, 165, 250, 0.18)' : 'rgba(29, 78, 216, 0.12)';
  const terrainColor = dark ? '#334155' : '#cbd5e1';

  const maxObservedAlt = Math.max(
    analysis.hsurf_m + 500,
    ...analysis.hcrit_msl,
    ...(analysis.hcrit_p90_msl ?? []),
  );
  const maxAltM = Math.max(4200, Math.ceil((maxObservedAlt + 300) / 1000) * 1000);
  const altTicks = [1000, 2000, 3000, 4000];
  if (maxAltM >= 5000) altTicks.push(5000);

  const yForAlt = (altM: number): number =>
    PLOT_BOTTOM - Math.max(0, Math.min(1, altM / maxAltM)) * PLOT_HEIGHT;

  const yTerrain = yForAlt(analysis.hsurf_m);
  const hourCount = Math.max(1, analysis.hours.length);
  const colW = PLOT_WIDTH / hourCount;

  const hcritPoints = analysis.hours.map((_, i) => {
    const cx = PLOT_LEFT + (i + 0.5) * colW;
    const cy = yForAlt(analysis.hcrit_msl[i] ?? analysis.hsurf_m);
    return `${cx.toFixed(1)},${cy.toFixed(1)}`;
  });

  const maxWstarScale = Math.max(4.0, ...analysis.wstar);
  const maxBarHeight = Math.max(12, Math.min(PLOT_HEIGHT * 0.48, yTerrain - PLOT_TOP - 8));

  const handleColumnKeyDown = (event: KeyboardEvent<SVGRectElement>, idx: number) => {
    if (!onSelectHour || analysis.hours.length === 0) return;

    const selectAndFocusIndex = (targetIdx: number) => {
      const targetHour = analysis.hours[targetIdx]!;
      onSelectHour(targetHour);
      hourRectRefs.current.get(targetHour)?.focus();
    };

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectAndFocusIndex(idx);
      return;
    }

    const baseIdx = kpis.activeIndex >= 0 ? kpis.activeIndex : idx;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (baseIdx + 1 < analysis.hours.length) {
        selectAndFocusIndex(baseIdx + 1);
      }
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (baseIdx - 1 >= 0) {
        selectAndFocusIndex(baseIdx - 1);
      }
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectAndFocusIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectAndFocusIndex(analysis.hours.length - 1);
    }
  };

  return (
    <section
      className="meteogram-view"
      data-theme={theme}
      data-dock={dockMode}
      data-units={units}
      data-polar={polar}
      data-stat={stat}
      aria-label="TopTherm meteogram"
    >
      {/* 4 TopTherm KPI Tiles */}
      <div className="meteogram-kpis" role="region" aria-label="Point soaring KPIs">
        {/* KPI 1: PFD with active polar label + OD-4 BL-wind/LCL tooltip */}
        <article
          className="meteogram-kpi"
          data-kpi="pfd"
          title={kpis.formulaTooltip}
          data-tooltip={kpis.formulaTooltip}
        >
          <div className="meteogram-kpi__head">
            <span className="meteogram-kpi__label">
              PFD ({kpis.polarShortLabel} · {stat})
            </span>
            <span
              className="meteogram-kpi__info"
              role="img"
              aria-label={kpis.formulaTooltip}
              title={kpis.formulaTooltip}
              tabIndex={0}
            >
              ?
            </span>
          </div>
          <span className="meteogram-kpi__value" data-testid="kpi-pfd-value">
            {kpis.pfdFormatted}
          </span>
          <span className="meteogram-kpi__sub" data-testid="kpi-pfd-note">
            {kpis.pfdNote}
          </span>
        </article>

        {/* KPI 2: W* climb velocity at active hour */}
        <article className="meteogram-kpi" data-kpi="wstar">
          <div className="meteogram-kpi__head">
            <span className="meteogram-kpi__label">
              W* ({formatHourClock(kpis.activeHour)})
            </span>
          </div>
          <span className="meteogram-kpi__value" data-testid="kpi-wstar-value">
            {kpis.wstarFormatted}
          </span>
          <span className="meteogram-kpi__sub" data-testid="kpi-wstar-note">
            {kpis.wstarNote}
          </span>
        </article>

        {/* KPI 3: Hcrit with BOTH MSL and AGL always visible */}
        <article
          className="meteogram-kpi"
          data-kpi="hcrit"
          data-formatted-pair={kpis.hcritPairFormatted}
        >
          <div className="meteogram-kpi__head">
            <span className="meteogram-kpi__label">
              Hcrit ({formatHourClock(kpis.activeHour)})
            </span>
          </div>
          <span className="meteogram-kpi__value" data-testid="kpi-hcrit-msl">
            {kpis.hcritSpreadFormatted !== null
              ? `${kpis.hcritSpreadFormatted} spread`
              : kpis.hcritMslFormatted}
          </span>
          <span
            className="meteogram-kpi__sub meteogram-kpi__sub--agl"
            data-testid="kpi-hcrit-agl"
          >
            {kpis.hcritSpreadFormatted !== null
              ? kpis.hcritPairFormatted
              : kpis.hcritAglFormatted}
          </span>
        </article>

        {/* KPI 4: XC speed with active polar label + OD-4 BL-wind/LCL tooltip */}
        <article
          className="meteogram-kpi"
          data-kpi="xc"
          title={kpis.formulaTooltip}
          data-tooltip={kpis.formulaTooltip}
        >
          <div className="meteogram-kpi__head">
            <span className="meteogram-kpi__label">
              XC ({kpis.polarShortLabel} · {formatHourClock(kpis.activeHour)})
            </span>
            <span
              className="meteogram-kpi__info"
              role="img"
              aria-label={kpis.formulaTooltip}
              title={kpis.formulaTooltip}
              tabIndex={0}
            >
              ?
            </span>
          </div>
          <span className="meteogram-kpi__value" data-testid="kpi-xc-value">
            {kpis.xcFormatted}
          </span>
          <span className="meteogram-kpi__sub" data-testid="kpi-xc-note">
            {kpis.xcNote}
          </span>
        </article>
      </div>

      {/* TopTherm Diurnal SVG Chart (08:00–19:00) */}
      <div className="meteogram-chart-card">
        <div className="meteogram-chart-hdr">
          <span>TopTherm diurnal profile (08:00–19:00)</span>
          <span className="meteogram-chart-unit" data-testid="meteogram-unit-hint">
            {units === 'aviation' ? 'ft MSL & kt' : 'm MSL & m/s'}
          </span>
        </div>

        <svg
          className="meteogram-svg"
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          preserveAspectRatio="xMidYMid meet"
          role="group"
          aria-label={`TopTherm diurnal meteogram from 08:00 to 19:00, active hour ${formatHourClock(kpis.activeHour)}, thermal top ${kpis.hcritPairFormatted}, climb rate ${kpis.wstarFormatted}`}
          data-testid="meteogram-svg"
          data-active-hour={kpis.activeHour}
          data-theme={theme}
        >
          {/* Altitude horizontal gridlines & axis labels */}
          {altTicks.map((altM) => {
            const y = yForAlt(altM);
            return (
              <g key={altM}>
                <line
                  x1={PLOT_LEFT}
                  y1={y}
                  x2={PLOT_RIGHT}
                  y2={y}
                  stroke={gridColor}
                  strokeDasharray="3,3"
                />
                <text x={2} y={y + 3} fill={mutedColor} fontSize={9.5}>
                  {formatAxisAltTick(altM, units)}
                </text>
              </g>
            );
          })}

          {/* Terrain elevation band (HSURF) */}
          <rect
            x={PLOT_LEFT}
            y={yTerrain}
            width={PLOT_WIDTH}
            height={Math.max(0, PLOT_BOTTOM - yTerrain)}
            fill={terrainColor}
            opacity={0.65}
            data-testid="meteogram-hsurf-band"
          />
          <text x={PLOT_LEFT + 4} y={PLOT_BOTTOM - 4} fill={fgColor} fontSize={9}>
            HSURF {formatAltitude(analysis.hsurf_m, units)}
          </text>

          {/* Active hour highlight column */}
          {kpis.activeIndex >= 0 && (
            <rect
              x={PLOT_LEFT + kpis.activeIndex * colW}
              y={PLOT_TOP}
              width={colW}
              height={PLOT_HEIGHT}
              fill={accentSoft}
              data-testid="meteogram-active-hour-col"
            />
          )}

          {/* Hourly W* bars, p10-p90 Hcrit uncertainty whiskers, and X-axis ticks */}
          {analysis.hours.map((hr, idx) => {
            const cx = PLOT_LEFT + (idx + 0.5) * colW;
            const wVal = analysis.wstar[idx] ?? 0;
            const barH = Math.max(0, Math.min(maxBarHeight, (wVal / maxWstarScale) * maxBarHeight));
            const barColor = wstarBarFill(wVal, theme);
            const p10Alt = analysis.hcrit_p10_msl?.[idx];
            const p90Alt = analysis.hcrit_p90_msl?.[idx];
            const isActive = idx === kpis.activeIndex;

            return (
              <g key={hr} data-hour-group={hr}>
                {p10Alt !== undefined && p90Alt !== undefined && p90Alt > p10Alt && (
                  <line
                    x1={cx}
                    y1={yForAlt(p90Alt)}
                    x2={cx}
                    y2={yForAlt(Math.max(analysis.hsurf_m, p10Alt))}
                    stroke={mutedColor}
                    strokeWidth={stat === 'spread' ? 2 : 1.1}
                    opacity={stat === 'spread' ? 0.9 : 0.45}
                    data-testid={`meteogram-whisker-${hr}`}
                  />
                )}
                <rect
                  x={cx - colW * 0.3}
                  y={yTerrain - barH}
                  width={colW * 0.6}
                  height={barH}
                  rx={2}
                  fill={barColor}
                  opacity={isActive ? 1 : 0.85}
                  data-testid={`meteogram-wstar-bar-${hr}`}
                />
                {(idx % 2 === 0 || isActive) && (
                  <text
                    x={cx}
                    y={190}
                    textAnchor="middle"
                    fill={isActive ? accentColor : mutedColor}
                    fontWeight={isActive ? 700 : 400}
                    fontSize={9.5}
                  >
                    {String(hr).padStart(2, '0')}h
                  </text>
                )}
              </g>
            );
          })}

          {/* Hcrit MSL thermal top polyline */}
          {hcritPoints.length > 0 && (
            <polyline
              fill="none"
              stroke={accentColor}
              strokeWidth={2.2}
              points={hcritPoints.join(' ')}
              data-testid="meteogram-hcrit-line"
            />
          )}

          {/* Active hour Hcrit dot */}
          {kpis.activeIndex >= 0 && (
            <circle
              cx={PLOT_LEFT + (kpis.activeIndex + 0.5) * colW}
              cy={yForAlt(kpis.hcritMslM)}
              r={4}
              fill={accentColor}
              stroke={dark ? '#111827' : '#ffffff'}
              strokeWidth={1.5}
              data-testid="meteogram-active-dot"
            />
          )}

          {/* Interactive hour hit targets (08:00–19:00) */}
          {analysis.hours.map((hr, idx) => {
            const isActive = idx === kpis.activeIndex;
            const isTabStop = isActive || (kpis.activeIndex < 0 && idx === 0);
            const wLabel = formatWstar(analysis.wstar[idx] ?? 0, units);
            const hLabel = formatAltitudePair(
              analysis.hcrit_msl[idx] ?? analysis.hsurf_m,
              analysis.hcrit_agl[idx] ?? 0,
              units,
            );
            return (
              <rect
                key={`hit-${hr}`}
                ref={(el) => {
                  if (el) {
                    hourRectRefs.current.set(hr, el);
                  } else {
                    hourRectRefs.current.delete(hr);
                  }
                }}
                className="meteogram-hour-hit"
                x={PLOT_LEFT + idx * colW}
                y={PLOT_TOP}
                width={colW}
                height={PLOT_HEIGHT}
                role="button"
                tabIndex={isTabStop ? 0 : -1}
                aria-pressed={isActive}
                aria-label={`Select ${formatHourClock(hr)}: climb ${wLabel}, thermal top ${hLabel}`}
                data-hour={hr}
                data-testid={`meteogram-hour-col-${hr}`}
                onClick={() => onSelectHour?.(hr)}
                onKeyDown={(e) => handleColumnKeyDown(e, idx)}
              />
            );
          })}
        </svg>

        <div className="meteogram-legend">
          <span className="meteogram-legend__item">
            <i className="meteogram-legend__swatch" style={{ background: accentColor }} />
            Thermal top (Hcrit MSL)
          </span>
          <span className="meteogram-legend__item">
            <i className="meteogram-legend__swatch" style={{ background: '#5ce09e' }} />
            Climb rate (W* bars)
          </span>
          <span className="meteogram-legend__item">
            <i className="meteogram-legend__swatch" style={{ background: terrainColor }} />
            Terrain (HSURF)
          </span>
        </div>

        <div className="meteogram-formula-note" data-testid="od4-formula-note">
          {kpis.formulaTooltip}
        </div>
      </div>
    </section>
  );
}

export const meteogramViewSpec: InspectorViewSpec = {
  id: 'meteogram',
  label: 'Meteogram',
  description: 'TopTherm diurnal thermal height, climb rate, and XC profile (08:00–19:00)',
  supportsHourScrub: true,
  render: (props: InspectorViewProps) => <MeteogramSvg {...props} />,
};
