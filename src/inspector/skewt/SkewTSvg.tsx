import { useId, type CSSProperties, type ReactElement } from 'react';
import type { SkewTProfile, ThemeMode, UnitSystem } from '../../contracts/forecast';
import type { InspectorViewProps, InspectorViewSpec } from '../../contracts/inspector';
import {
  convertAltitude,
  convertWindSpeed,
  formatAltitude,
  formatAltitudePair,
  formatTemperature,
  formatWindSpeed,
  MS_TO_KT,
} from '../../domain/units';
import {
  buildEnvironmentalCurves,
  buildWindBarbGeometry,
  computeDryAdiabatPoints,
  computeParcelAscentPoints,
  DEFAULT_SKEWT_GEOMETRY,
  formatCompassDirection,
  formatSvgPoints,
  interpolatePressureAtAltitude,
  pressureHpaToAltitudeM,
  pressureToY,
  projectSkewT,
  selectWindBarbLevels,
  SKEWT_BOTTOM_AXIS_TEMPS_C,
  SKEWT_DRY_ADIABAT_THETAS_C,
  SKEWT_ISOBARS_HPA,
  SKEWT_ISOTHERM_TEMPS_C,
} from './skewtMath';

interface SkewTThemePalette {
  readonly plotBg: string;
  readonly cardBg: string;
  readonly subtleBg: string;
  readonly border: string;
  readonly fg: string;
  readonly muted: string;
  readonly grid: string;
  readonly isotherm: string;
  readonly adiabat: string;
  readonly zero: string;
  readonly temp: string;
  readonly td: string;
  readonly parcel: string;
  readonly hsurfFill: string;
  readonly hsurfStroke: string;
  readonly pillBg: string;
}

const SKEWT_THEMES: Readonly<Record<ThemeMode, SkewTThemePalette>> = {
  light: {
    plotBg: '#f8fafc',
    cardBg: 'var(--surface-card, #ffffff)',
    subtleBg: 'var(--surface-subtle, #eaeef4)',
    border: 'var(--border-default, #cbd5e1)',
    fg: '#0f172a',
    muted: '#475569',
    grid: '#cbd5e1',
    isotherm: '#e2e8f0',
    adiabat: 'rgba(180, 83, 9, 0.22)',
    zero: '#0e7490',
    temp: '#dc2626',
    td: '#2563eb',
    parcel: '#b45309',
    hsurfFill: '#cbd5e1',
    hsurfStroke: '#64748b',
    pillBg: 'rgba(255, 255, 255, 0.92)',
  },
  dark: {
    plotBg: '#0f172a',
    cardBg: 'var(--surface-card, #111827)',
    subtleBg: 'var(--surface-subtle, #162033)',
    border: 'var(--border-default, #293548)',
    fg: '#f1f5f9',
    muted: '#94a3b8',
    grid: '#293548',
    isotherm: '#1e293b',
    adiabat: 'rgba(251, 191, 36, 0.22)',
    zero: '#38bdf8',
    temp: '#f87171',
    td: '#60a5fa',
    parcel: '#fbbf24',
    hsurfFill: '#334155',
    hsurfStroke: '#64748b',
    pillBg: 'rgba(15, 23, 42, 0.90)',
  },
};

const DRY_ADIABAT_POLYLINES: readonly { readonly thetaC: number; readonly points: string }[] =
  SKEWT_DRY_ADIABAT_THETAS_C.map((thetaC) => ({
    thetaC,
    points: formatSvgPoints(computeDryAdiabatPoints(thetaC, DEFAULT_SKEWT_GEOMETRY)),
  }));

function formatHour(hour: number): string {
  const clamped = Number.isFinite(hour) ? Math.max(0, Math.min(23, Math.round(hour))) : 12;
  return `${String(clamped).padStart(2, '0')}:00`;
}

function formatAxisAltitude(altM: number, units: UnitSystem): string {
  if (units === 'aviation') {
    const kft = Math.round(convertAltitude(altM, 'aviation') / 1000);
    return `${kft}k`;
  }
  return `${(altM / 1000).toFixed(1)}km`;
}

function pillWidthForText(text: string, maxWidth: number): number {
  return Math.min(maxWidth, Math.max(56, Math.round(text.length * 4.7 + 10)));
}

function clampCoord(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function renderStatusBox(
  state: 'loading' | 'error' | 'empty' | 'out-of-domain',
  theme: ThemeMode,
  message: string,
  options?: { readonly role?: 'status' | 'alert'; readonly onRetry?: () => void },
): ReactElement {
  const palette = SKEWT_THEMES[theme];
  const boxStyle: CSSProperties = {
    background: palette.cardBg,
    border: `1px solid ${palette.border}`,
    borderRadius: 'var(--radius-md, 8px)',
    padding: '16px 14px',
    color: palette.fg,
    fontSize: 'var(--text-sm, 12px)',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    alignItems: 'flex-start',
  };

  return (
    <section
      data-skewt-view="true"
      data-skewt-state={state}
      data-theme={theme}
      role={options?.role}
      aria-label="Skew-T Log-P Sounding"
      style={boxStyle}
    >
      <p style={{ margin: 0, color: state === 'error' ? palette.temp : palette.muted }}>
        {message}
      </p>
      {state === 'error' && options?.onRetry ? (
        <button
          type="button"
          onClick={options.onRetry}
          style={{
            padding: '4px 10px',
            borderRadius: 'var(--radius-sm, 6px)',
            border: `1px solid ${palette.border}`,
            background: palette.subtleBg,
            color: palette.fg,
            cursor: 'pointer',
            fontWeight: 600,
          }}
        >
          Retry
        </button>
      ) : null}
    </section>
  );
}

function resolveProfile(
  skewtByHour: Readonly<Record<number, SkewTProfile>>,
  hour: number,
): SkewTProfile | undefined {
  return skewtByHour[hour];
}

export function SkewTSvg(props: InspectorViewProps): ReactElement {
  const { analysis, loading, error, hour, units, theme, dockMode, onRetry } = props;
  const rawId = useId();
  const clipId = `skewt-clip-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  if (loading && !analysis) {
    return renderStatusBox('loading', theme, 'Loading 1000–300 hPa atmospheric sounding…', {
      role: 'status',
    });
  }

  if (error && !analysis) {
    return renderStatusBox('error', theme, error, {
      role: 'alert',
      onRetry,
    });
  }

  if (!analysis) {
    return renderStatusBox(
      'empty',
      theme,
      'Select a point on the map to inspect the Skew-T Log-P sounding.',
    );
  }

  if (!analysis.inside_domain) {
    return renderStatusBox(
      'out-of-domain',
      theme,
      'Selected point is outside the Alpine forecast domain.',
    );
  }

  const profile = resolveProfile(analysis.skewt_by_hour, hour);
  if (!profile || profile.p_hpa.length === 0) {
    return renderStatusBox(
      'empty',
      theme,
      `No sounding profile available for ${formatHour(hour)}.`,
    );
  }

  const geom = DEFAULT_SKEWT_GEOMETRY;
  const plotW = geom.right - geom.left;
  const plotH = geom.bottom - geom.top;
  const palette = SKEWT_THEMES[theme];

  const hsurfM = Number.isFinite(analysis.hsurf_m) ? analysis.hsurf_m : 0;
  const hcritMslM = Number.isFinite(profile.hcrit_msl_m)
    ? Math.max(hsurfM, profile.hcrit_msl_m)
    : hsurfM;
  const hcritAglM = Math.max(0, hcritMslM - hsurfM);
  const lclM = Number.isFinite(profile.lcl_m) ? Math.max(hsurfM, profile.lcl_m) : hsurfM;
  const lclAglM = Math.max(0, lclM - hsurfM);
  const zeroLvlM = Number.isFinite(profile.zero_lvl_m) ? Math.max(0, profile.zero_lvl_m) : 0;

  const envCurves = buildEnvironmentalCurves(profile, hsurfM, geom);
  const parcelPoints = computeParcelAscentPoints(profile, hsurfM, geom);
  const windLevels = selectWindBarbLevels(profile, hsurfM, geom);

  const ySurf = clampCoord(pressureToY(envCurves.pSurfHpa, geom), geom.top, geom.bottom);
  const pHcrit = clampCoord(
    interpolatePressureAtAltitude(hcritMslM, profile),
    geom.pTopHpa,
    geom.pBottomHpa,
  );
  const yHcrit = clampCoord(pressureToY(pHcrit, geom), geom.top, geom.bottom);

  const pLclRaw = interpolatePressureAtAltitude(lclM, profile);
  const showLclMarker = pLclRaw >= geom.pTopHpa && pLclRaw <= envCurves.pSurfHpa;
  const yLcl = clampCoord(
    pressureToY(clampCoord(pLclRaw, geom.pTopHpa, geom.pBottomHpa), geom),
    geom.top,
    geom.bottom,
  );

  const pZeroRaw = interpolatePressureAtAltitude(zeroLvlM, profile);
  const showZeroMarker =
    zeroLvlM >= hsurfM && pZeroRaw >= geom.pTopHpa && pZeroRaw <= envCurves.pSurfHpa;
  const yZero = clampCoord(
    pressureToY(clampCoord(pZeroRaw, geom.pTopHpa, geom.pBottomHpa), geom),
    geom.top,
    geom.bottom,
  );

  const spreadC = Math.max(0, envCurves.tSurfC - envCurves.tdSurfC);
  const isBlue = lclM > hcritMslM + 120;
  const isWeak = hcritAglM < 300;
  const locationLabel = analysis.airfield
    ? analysis.airfield.name
    : `${analysis.lat.toFixed(2)}°N, ${analysis.lng.toFixed(2)}°E`;
  const hourLabel = formatHour(hour);
  const unitHint = units === 'aviation' ? 'hPa · °C · kt' : 'hPa · °C · km/h';

  const hcritLabel = `Hcrit ${formatAltitudePair(hcritMslM, hcritAglM, units)}`;
  const lclLabel = `LCL ${formatAltitude(lclM, units)}`;
  const zeroLabel = `0°C ${formatAltitude(zeroLvlM, units)}`;
  const hsurfLabel = `HSURF ${formatAltitude(hsurfM, units)}`;

  const blWindMs = Number.isFinite(profile.bl_wind_kt)
    ? Math.max(0, profile.bl_wind_kt) / MS_TO_KT
    : 0;
  const blWindDir = Number.isFinite(profile.bl_wind_dir_deg)
    ? formatCompassDirection(profile.bl_wind_dir_deg)
    : 'N';

  const svgAriaLabel = `Skew-T Log-P atmospheric sounding for ${locationLabel} at ${hourLabel} (${unitHint}): temperature, dewpoint, thermal parcel path, freezing level, terrain HSURF, Hcrit, LCL, and wind barbs`;
  const svgTitle = `${locationLabel} Skew-T Log-P · ${hourLabel} · T ${formatTemperature(envCurves.tSurfC)} / Td ${formatTemperature(envCurves.tdSurfC)} · ${hcritLabel} · ${lclLabel} · ${zeroLabel}`;

  // Avoid vertical pill collisions between Hcrit, LCL, and 0°C level labels
  const hcritPillY = clampCoord(yHcrit - 13, geom.top + 2, geom.bottom - 14);
  const lclBelowLine = Math.abs(yLcl - yHcrit) < 16 && yLcl + 14 < geom.bottom;
  const lclPillY = lclBelowLine
    ? clampCoord(yLcl + 2, geom.top + 2, geom.bottom - 14)
    : clampCoord(yLcl - 13, geom.top + 2, geom.bottom - 14);
  const zeroBelowLine =
    (Math.abs(yZero - yHcrit) < 16 || (showLclMarker && Math.abs(yZero - yLcl) < 16)) &&
    yZero + 14 < geom.bottom;
  const zeroPillY = zeroBelowLine
    ? clampCoord(yZero + 2, geom.top + 2, geom.bottom - 14)
    : clampCoord(yZero - 13, geom.top + 2, geom.bottom - 14);

  const kpiGridStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: dockMode === 'bottom' ? 'repeat(4, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))',
    gap: '7px',
  };

  const kpiBoxStyle: CSSProperties = {
    background: palette.subtleBg,
    border: `1px solid ${palette.border}`,
    borderRadius: 'var(--radius-md, 8px)',
    padding: '7px 9px',
    minWidth: 0,
  };

  const kpiLabelStyle: CSSProperties = {
    display: 'block',
    fontSize: '10.5px',
    color: palette.muted,
  };

  const kpiValStyle: CSSProperties = {
    display: 'block',
    fontSize: '14px',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    marginTop: '2px',
    color: palette.fg,
  };

  const kpiNoteStyle: CSSProperties = {
    display: 'block',
    fontSize: '10px',
    color: palette.muted,
    marginTop: '1px',
  };

  const hcritPillW = pillWidthForText(hcritLabel, plotW - 8);
  const lclPillW = pillWidthForText(lclLabel, 110);
  const zeroPillW = pillWidthForText(zeroLabel, 100);

  return (
    <section
      data-skewt-view="true"
      data-skewt-state="populated"
      data-theme={theme}
      data-units={units}
      data-dock={dockMode}
      aria-label="Skew-T Log-P Sounding"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        minWidth: 0,
        color: palette.fg,
      }}
    >
      <div style={kpiGridStyle}>
        <div style={kpiBoxStyle}>
          <span style={kpiLabelStyle}>Surface T / Td</span>
          <span style={kpiValStyle}>
            {formatTemperature(envCurves.tSurfC)} / {formatTemperature(envCurves.tdSurfC)}
          </span>
          <span style={kpiNoteStyle}>
            Spread {spreadC.toFixed(1)}°C · {isWeak ? 'stable BL' : isBlue ? 'dry BL' : 'Cu potential'}
          </span>
        </div>

        <div style={kpiBoxStyle}>
          <span style={kpiLabelStyle}>Cu Cloudbase (LCL)</span>
          <span style={kpiValStyle}>{formatAltitude(lclM, units)}</span>
          <span style={kpiNoteStyle}>
            {formatAltitude(lclAglM, units)} AGL · {isBlue ? 'Blue thermals below LCL' : 'Fair-weather Cu base'}
          </span>
        </div>

        <div style={kpiBoxStyle}>
          <span style={kpiLabelStyle}>Thermal top (Hcrit)</span>
          <span style={kpiValStyle}>{formatAltitude(hcritMslM, units)} MSL</span>
          <span style={kpiNoteStyle}>
            {formatAltitude(hcritAglM, units)} AGL · {hour < 10 ? 'Morning inversion' : 'Capping inversion'}
          </span>
        </div>

        <div style={kpiBoxStyle}>
          <span style={kpiLabelStyle}>0°C Freezing level</span>
          <span style={kpiValStyle}>{formatAltitude(zeroLvlM, units)}</span>
          <span style={kpiNoteStyle}>
            BL wind {formatWindSpeed(blWindMs, units)} {blWindDir}
          </span>
        </div>
      </div>

      <div
        style={{
          border: `1px solid ${palette.border}`,
          borderRadius: 'var(--radius-md, 8px)',
          padding: '10px',
          background: palette.cardBg,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            fontSize: '11.5px',
            fontWeight: 600,
            marginBottom: '6px',
          }}
        >
          <span>Skew-T Log-P sounding · {hourLabel} CEST</span>
          <span style={{ color: palette.muted, fontWeight: 500 }}>{unitHint}</span>
        </div>

        <svg
          data-skewt-svg="true"
          data-theme={theme}
          data-units={units}
          viewBox={`0 0 ${geom.viewWidth} ${geom.viewHeight}`}
          width="100%"
          role="img"
          aria-label={svgAriaLabel}
          style={{ display: 'block', height: 'auto', maxHeight: dockMode === 'bottom' ? '260px' : '320px' }}
        >
          <title>{svgTitle}</title>
          <defs>
            <clipPath id={clipId}>
              <rect x={geom.left} y={geom.top} width={plotW} height={plotH} />
            </clipPath>
          </defs>

          {/* Plot frame */}
          <rect
            x={geom.left}
            y={geom.top}
            width={plotW}
            height={plotH}
            fill={palette.plotBg}
            stroke={palette.grid}
            strokeWidth={1}
          />

          {/* Axis headers */}
          <text x={geom.left - 4} y={geom.top - 5} textAnchor="end" fill={palette.muted} fontSize={8}>
            hPa
          </text>
          <text x={geom.right + 4} y={geom.top - 5} textAnchor="start" fill={palette.muted} fontSize={8}>
            {units === 'aviation' ? 'ft' : 'km'}
          </text>

          {/* Horizontal isobars (1000..300 hPa) + pressure & ISA altitude labels */}
          <g data-skewt-element="isobars">
            {SKEWT_ISOBARS_HPA.map((pHpa) => {
              const y = pressureToY(pHpa, geom);
              const altM = pressureHpaToAltitudeM(pHpa);
              return (
                <g key={pHpa}>
                  <line
                    x1={geom.left}
                    y1={y}
                    x2={geom.right}
                    y2={y}
                    stroke={palette.grid}
                    strokeWidth={0.9}
                  />
                  <text
                    x={geom.left - 4}
                    y={y + 3}
                    textAnchor="end"
                    fill={palette.muted}
                    fontSize={8.5}
                  >
                    {pHpa}
                  </text>
                  <text
                    x={geom.right + 4}
                    y={y + 3}
                    textAnchor="start"
                    fill={palette.muted}
                    fontSize={8}
                  >
                    {formatAxisAltitude(altM, units)}
                  </text>
                </g>
              );
            })}
          </g>

          {/* Clipped thermodynamic plot area */}
          <g clipPath={`url(#${clipId})`}>
            {/* 45-degree skewed isotherms (-90..+40 C) */}
            <g data-skewt-element="isotherms">
              {SKEWT_ISOTHERM_TEMPS_C.map((tempC) => {
                const bot = projectSkewT(tempC, geom.pBottomHpa, geom);
                const top = projectSkewT(tempC, geom.pTopHpa, geom);
                const isZero = tempC === 0;
                return (
                  <line
                    key={tempC}
                    data-skewt-element={isZero ? 'zero-isotherm' : 'isotherm'}
                    data-temp-c={tempC}
                    x1={bot.x}
                    y1={bot.y}
                    x2={top.x}
                    y2={top.y}
                    stroke={isZero ? palette.zero : palette.isotherm}
                    strokeWidth={isZero ? 1.6 : 0.9}
                    strokeDasharray={isZero ? '4,2' : undefined}
                  />
                );
              })}
            </g>

            {/* Dry adiabats */}
            <g data-skewt-element="dry-adiabats">
              {DRY_ADIABAT_POLYLINES.map((ad) => (
                <polyline
                  key={ad.thetaC}
                  data-skewt-element="dry-adiabat"
                  data-theta-c={ad.thetaC}
                  fill="none"
                  stroke={palette.adiabat}
                  strokeWidth={1}
                  points={ad.points}
                />
              ))}
            </g>

            {/* HSURF terrain floor mask */}
            <g data-skewt-element="hsurf-mask">
              <rect
                x={geom.left}
                y={ySurf}
                width={plotW}
                height={Math.max(2, geom.bottom - ySurf)}
                fill={palette.hsurfFill}
                opacity={0.7}
              />
              <line
                x1={geom.left}
                y1={ySurf}
                x2={geom.right}
                y2={ySurf}
                stroke={palette.hsurfStroke}
                strokeWidth={1.1}
              />
              <text
                x={geom.left + 5}
                y={Math.min(geom.bottom - 4, ySurf + 11)}
                fill={palette.fg}
                fontSize={8.5}
                fontWeight={600}
              >
                {hsurfLabel}
              </text>
            </g>

            {/* 0 C freezing level altitude marker */}
            {showZeroMarker ? (
              <g data-skewt-element="zero-level">
                <line
                  x1={geom.left}
                  y1={yZero}
                  x2={geom.right}
                  y2={yZero}
                  stroke={palette.zero}
                  strokeWidth={1}
                  strokeDasharray="2,3"
                  opacity={0.85}
                />
                <rect
                  x={geom.right - zeroPillW - 4}
                  y={zeroPillY}
                  width={zeroPillW}
                  height={11}
                  rx={2}
                  fill={palette.pillBg}
                />
                <text
                  x={geom.right - 7}
                  y={zeroPillY + 8.5}
                  textAnchor="end"
                  fill={palette.zero}
                  fontSize={8}
                  fontWeight={700}
                >
                  {zeroLabel}
                </text>
              </g>
            ) : null}

            {/* LCL cloudbase marker */}
            {showLclMarker ? (
              <g data-skewt-element="lcl-marker">
                <line
                  x1={geom.left}
                  y1={yLcl}
                  x2={geom.right}
                  y2={yLcl}
                  stroke={palette.td}
                  strokeWidth={1.1}
                  strokeDasharray="2,2"
                  opacity={0.85}
                />
                <rect
                  x={geom.right - lclPillW - 4}
                  y={lclPillY}
                  width={lclPillW}
                  height={11}
                  rx={2}
                  fill={palette.pillBg}
                />
                <text
                  x={geom.right - 7}
                  y={lclPillY + 8.5}
                  textAnchor="end"
                  fill={palette.td}
                  fontSize={8}
                  fontWeight={700}
                >
                  {lclLabel}
                </text>
              </g>
            ) : null}

            {/* Hcrit thermal top marker (MSL & AGL) */}
            <g data-skewt-element="hcrit-marker">
              <line
                x1={geom.left}
                y1={yHcrit}
                x2={geom.right}
                y2={yHcrit}
                stroke={palette.parcel}
                strokeWidth={1.2}
                strokeDasharray="3,2"
              />
              <rect
                x={geom.left + 4}
                y={hcritPillY}
                width={hcritPillW}
                height={11.5}
                rx={2}
                fill={palette.pillBg}
              />
              <text
                x={geom.left + 7}
                y={hcritPillY + 8.8}
                fill={palette.parcel}
                fontSize={8}
                fontWeight={700}
              >
                {hcritLabel}
              </text>
            </g>

            {/* Surface-based parcel ascent curve */}
            {parcelPoints.length >= 2 ? (
              <polyline
                data-skewt-element="parcel-curve"
                fill="none"
                stroke={palette.parcel}
                strokeWidth={1.8}
                strokeDasharray="4,3"
                strokeLinejoin="round"
                points={formatSvgPoints(parcelPoints)}
              />
            ) : null}

            {/* Environmental Dewpoint (Td) curve */}
            {envCurves.tdPoints.length >= 2 ? (
              <polyline
                data-skewt-element="td-curve"
                fill="none"
                stroke={palette.td}
                strokeWidth={2.1}
                strokeLinejoin="round"
                points={formatSvgPoints(envCurves.tdPoints)}
              />
            ) : null}

            {/* Environmental Temperature (T) curve */}
            {envCurves.tPoints.length >= 2 ? (
              <polyline
                data-skewt-element="t-curve"
                fill="none"
                stroke={palette.temp}
                strokeWidth={2.3}
                strokeLinejoin="round"
                points={formatSvgPoints(envCurves.tPoints)}
              />
            ) : null}
          </g>

          {/* Bottom temperature axis labels */}
          <g data-skewt-element="temp-axis">
            {SKEWT_BOTTOM_AXIS_TEMPS_C.map((tempC) => {
              const pt = projectSkewT(tempC, geom.pBottomHpa, geom);
              if (pt.x < geom.left - 2 || pt.x > geom.right + 2) return null;
              const isZero = tempC === 0;
              return (
                <text
                  key={tempC}
                  x={pt.x}
                  y={geom.bottom + 14}
                  textAnchor="middle"
                  fill={isZero ? palette.zero : palette.muted}
                  fontSize={8.5}
                  fontWeight={isZero ? 700 : 500}
                >
                  {tempC}°
                </text>
              );
            })}
            <text
              x={(geom.left + geom.right) / 2}
              y={geom.bottom + 28}
              textAnchor="middle"
              fill={palette.muted}
              fontSize={8}
            >
              Temperature (°C, 45° skewed)
            </text>
          </g>

          {/* Right-rail meteorological wind barbs */}
          <g data-skewt-element="wind-rail">
            <line
              x1={geom.windX}
              y1={geom.top}
              x2={geom.windX}
              y2={geom.bottom}
              stroke={palette.grid}
              strokeWidth={1}
            />
            <text
              x={geom.windX}
              y={geom.top - 5}
              textAnchor="middle"
              fill={palette.muted}
              fontSize={8}
            >
              Wind
            </text>
            <text
              x={geom.windX}
              y={geom.bottom + 14}
              textAnchor="middle"
              fill={palette.muted}
              fontSize={8}
            >
              {units === 'aviation' ? 'kt' : 'km/h'}
            </text>

            {windLevels.map((lvl) => {
              const barb = buildWindBarbGeometry(geom.windX, lvl.y, lvl.uMs, lvl.vMs);
              const speedDisplay = convertWindSpeed(barb.speedMs, units);
              const barbTitle = `${lvl.pHpa} hPa (${formatAltitude(lvl.altM, units)}): ${
                barb.calm
                  ? 'Calm'
                  : `${formatCompassDirection(barb.dirDeg)} ${formatWindSpeed(barb.speedMs, units)} (${Math.round(barb.speedKt)} kt)`
              }`;

              return (
                <g
                  key={lvl.pHpa}
                  data-skewt-element="wind-barb"
                  data-pressure-hpa={lvl.pHpa}
                  data-speed-kt={Math.round(barb.speedKt)}
                  data-barb-kind={barb.calm ? 'calm' : 'barbed'}
                  data-pennants={barb.pennants}
                  data-full-feathers={barb.fullFeathers}
                  data-half-feathers={barb.halfFeathers}
                >
                  <title>{barbTitle}</title>
                  {barb.calm ? (
                    barb.calmRings.map((ring, idx) => (
                      <circle
                        key={idx}
                        data-barb-part="calm"
                        cx={ring.cx}
                        cy={ring.cy}
                        r={ring.r}
                        fill={idx === 1 ? palette.fg : 'none'}
                        stroke={palette.fg}
                        strokeWidth={idx === 0 ? 1.2 : 0}
                      />
                    ))
                  ) : (
                    <>
                      <circle
                        data-barb-part="anchor"
                        cx={barb.cx}
                        cy={barb.cy}
                        r={1.6}
                        fill={palette.fg}
                      />
                      {barb.staff ? (
                        <line
                          data-barb-part="staff"
                          x1={barb.staff.x1}
                          y1={barb.staff.y1}
                          x2={barb.staff.x2}
                          y2={barb.staff.y2}
                          stroke={palette.fg}
                          strokeWidth={1.3}
                          strokeLinecap="round"
                        />
                      ) : null}
                      {barb.pennantPolygons.map((pts, idx) => (
                        <polygon
                          key={`p-${idx}`}
                          data-barb-part="pennant"
                          points={pts}
                          fill={palette.fg}
                          stroke={palette.fg}
                          strokeWidth={0.6}
                        />
                      ))}
                      {barb.fullFeatherLines.map((seg, idx) => (
                        <line
                          key={`f-${idx}`}
                          data-barb-part="full-feather"
                          x1={seg.x1}
                          y1={seg.y1}
                          x2={seg.x2}
                          y2={seg.y2}
                          stroke={palette.fg}
                          strokeWidth={1.2}
                          strokeLinecap="round"
                        />
                      ))}
                      {barb.halfFeatherLines.map((seg, idx) => (
                        <line
                          key={`h-${idx}`}
                          data-barb-part="half-feather"
                          x1={seg.x1}
                          y1={seg.y1}
                          x2={seg.x2}
                          y2={seg.y2}
                          stroke={palette.fg}
                          strokeWidth={1.2}
                          strokeLinecap="round"
                        />
                      ))}
                    </>
                  )}
                  <text
                    x={geom.windX + 19}
                    y={lvl.y + 3}
                    textAnchor="start"
                    fill={palette.muted}
                    fontSize={8}
                  >
                    {speedDisplay}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            fontSize: '10px',
            color: palette.muted,
            marginTop: '6px',
          }}
        >
          <span>
            <i
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: '10px',
                height: '3px',
                borderRadius: '2px',
                marginRight: '4px',
                verticalAlign: 'middle',
                background: palette.temp,
              }}
            />
            Temp (T)
          </span>
          <span>
            <i
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: '10px',
                height: '3px',
                borderRadius: '2px',
                marginRight: '4px',
                verticalAlign: 'middle',
                background: palette.td,
              }}
            />
            Dewpoint (Td)
          </span>
          <span>
            <i
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: '10px',
                height: '3px',
                borderRadius: '2px',
                marginRight: '4px',
                verticalAlign: 'middle',
                background: palette.parcel,
              }}
            />
            Thermal parcel
          </span>
          <span>
            <i
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: '10px',
                height: '3px',
                borderRadius: '2px',
                marginRight: '4px',
                verticalAlign: 'middle',
                background: palette.zero,
              }}
            />
            0°C isotherm
          </span>
        </div>
      </div>
    </section>
  );
}

export const skewtViewSpec: InspectorViewSpec = {
  id: 'skewt',
  label: 'Skew-T',
  description:
    '1000–300 hPa 25-level Skew-T Log-P atmospheric sounding with parcel ascent and wind barbs',
  supportsHourScrub: true,
  render: (props: InspectorViewProps) => <SkewTSvg {...props} />,
};
