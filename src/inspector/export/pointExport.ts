import type {
  Airfield,
  EnsembleQuantiles,
  GliderPolar,
  ModelId,
  PointAnalysisResponse,
  SkewTProfile,
  UnitSystem,
} from '../../contracts/forecast';
import {
  convertAltitude,
  convertWstar,
  convertXcSpeed,
  formatAltitude,
  formatAltitudePair,
  formatWstar,
  formatXcSpeed,
  GLIDER_POLARS,
} from '../../domain/units';

export type PointExportFormat = 'csv' | 'json';

export interface PointExportHourlyRow {
  readonly hour: number;
  readonly time_local: string;
  readonly wstar_ms: number;
  readonly wstar_display: string;
  readonly wstar_p10_ms: number | null;
  readonly wstar_p90_ms: number | null;
  readonly hcrit_msl_m: number;
  readonly hcrit_agl_m: number;
  readonly hcrit_display: string;
  readonly hcrit_p10_msl_m: number | null;
  readonly hcrit_p90_msl_m: number | null;
  readonly xc_kmh: number;
  readonly xc_display: string;
  readonly xc_by_polar_kmh: Readonly<Record<GliderPolar, number>>;
}

export interface PointAnalysisExportPayload {
  readonly schema_version: 1;
  readonly format: 'wn-soaring-point-analysis';
  readonly metadata: {
    readonly point_id: string;
    readonly label: string;
    readonly lat: number;
    readonly lng: number;
    readonly hsurf_m: number;
    readonly hsurf_display: string;
    readonly inside_domain: boolean;
    readonly model: ModelId;
    readonly day: number;
    readonly airfield: Airfield | null;
    readonly polar: GliderPolar;
    readonly polar_label: string;
    readonly units: UnitSystem;
    readonly attribution: string;
    readonly disclaimer: string;
  };
  readonly daily_pfd: {
    readonly active_polar: GliderPolar;
    readonly p10_km: number;
    readonly p50_km: number;
    readonly p90_km: number;
    readonly by_polar: Readonly<Record<GliderPolar, EnsembleQuantiles>>;
  };
  readonly hourly: readonly PointExportHourlyRow[];
  readonly skewt_by_hour: Readonly<Record<string, SkewTProfile>>;
}

export interface PointExportResult {
  readonly format: PointExportFormat;
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
  readonly triggered: boolean;
}

const POLAR_ORDER: readonly GliderPolar[] = ['club', '15m', '18m', 'open'];
const VALID_POLARS = new Set<string>(POLAR_ORDER);
const VALID_UNITS = new Set<string>(['metric', 'aviation']);
const VALID_FORMATS = new Set<string>(['csv', 'json']);

const CSV_COLUMNS = [
  'record_type',
  'point_id',
  'point_label',
  'lat',
  'lng',
  'hsurf_m',
  'inside_domain',
  'model',
  'day',
  'polar',
  'units',
  'attribution',
  'disclaimer',
  'pfd_p10_km',
  'pfd_p50_km',
  'pfd_p90_km',
  'hour',
  'wstar_ms',
  'wstar_unit_val',
  'wstar_unit',
  'wstar_p10_ms',
  'wstar_p90_ms',
  'hcrit_msl_m',
  'hcrit_agl_m',
  'hcrit_msl_unit_val',
  'hcrit_agl_unit_val',
  'alt_unit',
  'hcrit_p10_msl_m',
  'hcrit_p90_msl_m',
  'xc_kmh',
  'xc_unit_val',
  'xc_unit',
  'level_index',
  'p_hpa',
  'alt_m',
  't_c',
  'td_c',
  'u_ms',
  'v_ms',
  'lcl_m',
  'zero_lvl_m',
  'bl_wind_kt',
  'bl_wind_dir_deg',
] as const;

type CsvColumn = (typeof CSV_COLUMNS)[number];

function assertFinite(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`Invalid ${label}: expected finite number, got ${String(value)}`);
  }
}

function assertPolar(polar: GliderPolar): void {
  if (!VALID_POLARS.has(polar)) {
    throw new RangeError(`Invalid glider polar: "${String(polar)}"`);
  }
}

function assertUnits(units: UnitSystem): void {
  if (!VALID_UNITS.has(units)) {
    throw new RangeError(`Invalid unit system: "${String(units)}"`);
  }
}

function assertExportFormat(format: PointExportFormat): void {
  if (!VALID_FORMATS.has(format)) {
    throw new RangeError(`Invalid export format: "${String(format)}"`);
  }
}

function formatHourClock(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function formatCoordSlug(lat: number, lng: number): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lngHem = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}${latHem}-${Math.abs(lng).toFixed(2)}${lngHem}`;
}

function formatCoordDisplay(lat: number, lng: number): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lngHem = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latHem}, ${Math.abs(lng).toFixed(2)}°${lngHem}`;
}

function sanitizeFilenameToken(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : 'point';
}

function validateSkewTProfile(hourKey: number, profile: SkewTProfile): SkewTProfile {
  if (typeof profile !== 'object' || profile === null) {
    throw new RangeError(`Invalid Skew-T profile at hour ${hourKey}`);
  }
  const n = profile.p_hpa.length;
  if (
    profile.alt_m.length !== n ||
    profile.t_c.length !== n ||
    profile.td_c.length !== n ||
    profile.u_ms.length !== n ||
    profile.v_ms.length !== n
  ) {
    throw new RangeError(
      `Mismatched Skew-T level array lengths at hour ${hourKey}: p_hpa=${n}, alt_m=${profile.alt_m.length}, t_c=${profile.t_c.length}, td_c=${profile.td_c.length}, u_ms=${profile.u_ms.length}, v_ms=${profile.v_ms.length}`,
    );
  }
  assertFinite(profile.lcl_m, `skewt[${hourKey}].lcl_m`);
  assertFinite(profile.zero_lvl_m, `skewt[${hourKey}].zero_lvl_m`);
  assertFinite(profile.hcrit_msl_m, `skewt[${hourKey}].hcrit_msl_m`);
  assertFinite(profile.bl_wind_kt, `skewt[${hourKey}].bl_wind_kt`);
  assertFinite(profile.bl_wind_dir_deg, `skewt[${hourKey}].bl_wind_dir_deg`);
  return {
    hour: profile.hour,
    p_hpa: [...profile.p_hpa],
    alt_m: [...profile.alt_m],
    t_c: [...profile.t_c],
    td_c: [...profile.td_c],
    u_ms: [...profile.u_ms],
    v_ms: [...profile.v_ms],
    lcl_m: profile.lcl_m,
    zero_lvl_m: profile.zero_lvl_m,
    hcrit_msl_m: profile.hcrit_msl_m,
    bl_wind_kt: profile.bl_wind_kt,
    bl_wind_dir_deg: profile.bl_wind_dir_deg,
  };
}

function validateAnalysis(analysis: PointAnalysisResponse): void {
  if (typeof analysis !== 'object' || analysis === null) {
    throw new RangeError('Invalid PointAnalysisResponse: expected non-null object');
  }
  assertFinite(analysis.lat, 'analysis.lat');
  assertFinite(analysis.lng, 'analysis.lng');
  assertFinite(analysis.hsurf_m, 'analysis.hsurf_m');
  if (!Number.isInteger(analysis.day) || analysis.day < 0) {
    throw new RangeError(`Invalid analysis.day: ${String(analysis.day)}`);
  }

  const len = analysis.hours.length;
  if (
    analysis.wstar.length !== len ||
    analysis.hcrit_msl.length !== len ||
    analysis.hcrit_agl.length !== len
  ) {
    throw new RangeError(
      `Mismatched hourly array lengths: hours=${len}, wstar=${analysis.wstar.length}, hcrit_msl=${analysis.hcrit_msl.length}, hcrit_agl=${analysis.hcrit_agl.length}`,
    );
  }
  if (analysis.wstar_p10 !== undefined && analysis.wstar_p10.length !== len) {
    throw new RangeError(
      `Mismatched wstar_p10 length: expected ${len}, got ${analysis.wstar_p10.length}`,
    );
  }
  if (analysis.wstar_p90 !== undefined && analysis.wstar_p90.length !== len) {
    throw new RangeError(
      `Mismatched wstar_p90 length: expected ${len}, got ${analysis.wstar_p90.length}`,
    );
  }
  if (analysis.hcrit_p10_msl !== undefined && analysis.hcrit_p10_msl.length !== len) {
    throw new RangeError(
      `Mismatched hcrit_p10_msl length: expected ${len}, got ${analysis.hcrit_p10_msl.length}`,
    );
  }
  if (analysis.hcrit_p90_msl !== undefined && analysis.hcrit_p90_msl.length !== len) {
    throw new RangeError(
      `Mismatched hcrit_p90_msl length: expected ${len}, got ${analysis.hcrit_p90_msl.length}`,
    );
  }
  for (let i = 0; i < len; i += 1) {
    assertFinite(analysis.hours[i]!, `analysis.hours[${i}]`);
    assertFinite(analysis.wstar[i]!, `analysis.wstar[${i}]`);
    assertFinite(analysis.hcrit_msl[i]!, `analysis.hcrit_msl[${i}]`);
    assertFinite(analysis.hcrit_agl[i]!, `analysis.hcrit_agl[${i}]`);
  }
  for (const p of POLAR_ORDER) {
    const pfd = analysis.pfd_by_polar[p];
    if (!pfd) {
      throw new RangeError(`Missing pfd_by_polar entry for "${p}"`);
    }
    assertFinite(pfd.p10, `analysis.pfd_by_polar[${p}].p10`);
    assertFinite(pfd.p50, `analysis.pfd_by_polar[${p}].p50`);
    assertFinite(pfd.p90, `analysis.pfd_by_polar[${p}].p90`);
    const xc = analysis.xc_by_polar[p];
    if (!xc || xc.length !== len) {
      throw new RangeError(
        `Mismatched xc_by_polar[${p}] length: expected ${len}, got ${String(xc?.length)}`,
      );
    }
    for (let i = 0; i < len; i += 1) {
      assertFinite(xc[i]!, `analysis.xc_by_polar[${p}][${i}]`);
    }
  }
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function encodeCsvRow(record: Partial<Record<CsvColumn, string | number | boolean | null>>): string {
  return CSV_COLUMNS.map((col) => escapeCsvCell(record[col])).join(',');
}

function sortedSkewTHours(skewtByHour: Readonly<Record<number, SkewTProfile>>): number[] {
  return Object.keys(skewtByHour)
    .map((key) => Number(key))
    .filter((hr) => Number.isFinite(hr))
    .sort((a, b) => a - b);
}

export function buildPointExportFilename(
  analysis: PointAnalysisResponse,
  polar: GliderPolar,
  format: PointExportFormat,
): string {
  validateAnalysis(analysis);
  assertPolar(polar);
  assertExportFormat(format);
  const pointSlug = analysis.airfield
    ? sanitizeFilenameToken(analysis.airfield.id)
    : formatCoordSlug(analysis.lat, analysis.lng);
  return `wn-soaring-${pointSlug}-day${analysis.day}-${polar}.${format}`;
}

export function buildPointAnalysisExportPayload(
  analysis: PointAnalysisResponse,
  polar: GliderPolar,
  units: UnitSystem,
): PointAnalysisExportPayload {
  validateAnalysis(analysis);
  assertPolar(polar);
  assertUnits(units);

  const polarSpec = GLIDER_POLARS[polar];
  const pointId = analysis.airfield ? analysis.airfield.id : formatCoordSlug(analysis.lat, analysis.lng);
  const label = analysis.airfield
    ? analysis.airfield.name
    : formatCoordDisplay(analysis.lat, analysis.lng);

  const byPolar: Record<GliderPolar, EnsembleQuantiles> = {
    club: { ...analysis.pfd_by_polar.club },
    '15m': { ...analysis.pfd_by_polar['15m'] },
    '18m': { ...analysis.pfd_by_polar['18m'] },
    open: { ...analysis.pfd_by_polar.open },
  };
  const activePfd = byPolar[polar];

  const hourly: PointExportHourlyRow[] = analysis.hours.map((hour, i) => {
    const wstarMs = analysis.wstar[i]!;
    const hcritMslM = analysis.hcrit_msl[i]!;
    const hcritAglM = analysis.hcrit_agl[i]!;
    const xcKmh = analysis.xc_by_polar[polar][i]!;

    return {
      hour,
      time_local: formatHourClock(hour),
      wstar_ms: wstarMs,
      wstar_display: formatWstar(wstarMs, units),
      wstar_p10_ms: analysis.wstar_p10 ? analysis.wstar_p10[i]! : null,
      wstar_p90_ms: analysis.wstar_p90 ? analysis.wstar_p90[i]! : null,
      hcrit_msl_m: hcritMslM,
      hcrit_agl_m: hcritAglM,
      hcrit_display: formatAltitudePair(hcritMslM, hcritAglM, units),
      hcrit_p10_msl_m: analysis.hcrit_p10_msl ? analysis.hcrit_p10_msl[i]! : null,
      hcrit_p90_msl_m: analysis.hcrit_p90_msl ? analysis.hcrit_p90_msl[i]! : null,
      xc_kmh: xcKmh,
      xc_display: formatXcSpeed(xcKmh, units),
      xc_by_polar_kmh: {
        club: analysis.xc_by_polar.club[i]!,
        '15m': analysis.xc_by_polar['15m'][i]!,
        '18m': analysis.xc_by_polar['18m'][i]!,
        open: analysis.xc_by_polar.open[i]!,
      },
    };
  });

  const skewtNormalized: Record<string, SkewTProfile> = {};
  for (const hr of sortedSkewTHours(analysis.skewt_by_hour)) {
    const profile = analysis.skewt_by_hour[hr];
    if (profile !== undefined) {
      skewtNormalized[String(hr)] = validateSkewTProfile(hr, profile);
    }
  }

  return {
    schema_version: 1,
    format: 'wn-soaring-point-analysis',
    metadata: {
      point_id: pointId,
      label,
      lat: analysis.lat,
      lng: analysis.lng,
      hsurf_m: analysis.hsurf_m,
      hsurf_display: formatAltitude(analysis.hsurf_m, units),
      inside_domain: analysis.inside_domain,
      model: analysis.model,
      day: analysis.day,
      airfield: analysis.airfield ? { ...analysis.airfield } : null,
      polar,
      polar_label: polarSpec.label,
      units,
      attribution: analysis.attribution,
      disclaimer: analysis.disclaimer,
    },
    daily_pfd: {
      active_polar: polar,
      p10_km: activePfd.p10,
      p50_km: activePfd.p50,
      p90_km: activePfd.p90,
      by_polar: byPolar,
    },
    hourly,
    skewt_by_hour: skewtNormalized,
  };
}

export function formatPointAnalysisJson(
  analysis: PointAnalysisResponse,
  polar: GliderPolar,
  units: UnitSystem,
): string {
  const payload = buildPointAnalysisExportPayload(analysis, polar, units);
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function formatPointAnalysisCsv(
  analysis: PointAnalysisResponse,
  polar: GliderPolar,
  units: UnitSystem,
): string {
  const payload = buildPointAnalysisExportPayload(analysis, polar, units);
  const { metadata, daily_pfd, hourly, skewt_by_hour } = payload;

  const wstarUnit = units === 'aviation' ? 'kt' : 'm/s';
  const altUnit = units === 'aviation' ? 'ft' : 'm';
  const xcUnit = units === 'aviation' ? 'kt' : 'km/h';

  const lines: string[] = [CSV_COLUMNS.join(',')];

  // Metadata summary row (always present even when hourly / Skew-T arrays are empty).
  lines.push(
    encodeCsvRow({
      record_type: 'metadata',
      point_id: metadata.point_id,
      point_label: metadata.label,
      lat: metadata.lat,
      lng: metadata.lng,
      hsurf_m: metadata.hsurf_m,
      inside_domain: metadata.inside_domain,
      model: metadata.model,
      day: metadata.day,
      polar: metadata.polar,
      units: metadata.units,
      attribution: metadata.attribution,
      disclaimer: metadata.disclaimer,
      pfd_p10_km: daily_pfd.p10_km,
      pfd_p50_km: daily_pfd.p50_km,
      pfd_p90_km: daily_pfd.p90_km,
    }),
  );

  // Hourly meteogram rows.
  for (const row of hourly) {
    const profile = skewt_by_hour[String(row.hour)];
    lines.push(
      encodeCsvRow({
        record_type: 'hourly',
        point_id: metadata.point_id,
        point_label: metadata.label,
        lat: metadata.lat,
        lng: metadata.lng,
        hsurf_m: metadata.hsurf_m,
        inside_domain: metadata.inside_domain,
        model: metadata.model,
        day: metadata.day,
        polar: metadata.polar,
        units: metadata.units,
        hour: row.hour,
        wstar_ms: row.wstar_ms,
        wstar_unit_val: convertWstar(row.wstar_ms, units).toFixed(1),
        wstar_unit: wstarUnit,
        wstar_p10_ms: row.wstar_p10_ms,
        wstar_p90_ms: row.wstar_p90_ms,
        hcrit_msl_m: row.hcrit_msl_m,
        hcrit_agl_m: row.hcrit_agl_m,
        hcrit_msl_unit_val: convertAltitude(row.hcrit_msl_m, units),
        hcrit_agl_unit_val: convertAltitude(row.hcrit_agl_m, units),
        alt_unit: altUnit,
        hcrit_p10_msl_m: row.hcrit_p10_msl_m,
        hcrit_p90_msl_m: row.hcrit_p90_msl_m,
        xc_kmh: row.xc_kmh,
        xc_unit_val: convertXcSpeed(row.xc_kmh, units),
        xc_unit: xcUnit,
        lcl_m: profile ? profile.lcl_m : null,
        zero_lvl_m: profile ? profile.zero_lvl_m : null,
        bl_wind_kt: profile ? profile.bl_wind_kt : null,
        bl_wind_dir_deg: profile ? profile.bl_wind_dir_deg : null,
      }),
    );
  }

  // 25-level Skew-T profile rows sorted deterministically by hour and level_index.
  for (const hr of sortedSkewTHours(analysis.skewt_by_hour)) {
    const profile = skewt_by_hour[String(hr)];
    if (!profile) continue;
    for (let lvl = 0; lvl < profile.p_hpa.length; lvl += 1) {
      lines.push(
        encodeCsvRow({
          record_type: 'skewt_level',
          point_id: metadata.point_id,
          point_label: metadata.label,
          lat: metadata.lat,
          lng: metadata.lng,
          hsurf_m: metadata.hsurf_m,
          inside_domain: metadata.inside_domain,
          model: metadata.model,
          day: metadata.day,
          polar: metadata.polar,
          units: metadata.units,
          hour: hr,
          level_index: lvl,
          p_hpa: profile.p_hpa[lvl]!,
          alt_m: profile.alt_m[lvl]!,
          t_c: profile.t_c[lvl]!,
          td_c: profile.td_c[lvl]!,
          u_ms: profile.u_ms[lvl]!,
          v_ms: profile.v_ms[lvl]!,
          lcl_m: profile.lcl_m,
          zero_lvl_m: profile.zero_lvl_m,
          bl_wind_kt: profile.bl_wind_kt,
          bl_wind_dir_deg: profile.bl_wind_dir_deg,
        }),
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

export function downloadTextFile(content: string, filename: string, mimeType: string): boolean {
  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }

  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';

  try {
    document.body.appendChild(anchor);
    anchor.click();
    return true;
  } finally {
    if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
    if (typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
      }, 0);
    }
  }
}

export function downloadPointAnalysis(
  analysis: PointAnalysisResponse,
  polar: GliderPolar,
  units: UnitSystem,
  format: PointExportFormat,
): PointExportResult {
  assertExportFormat(format);
  const filename = buildPointExportFilename(analysis, polar, format);
  const mimeType =
    format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  const content =
    format === 'csv'
      ? formatPointAnalysisCsv(analysis, polar, units)
      : formatPointAnalysisJson(analysis, polar, units);
  const triggered = downloadTextFile(content, filename, mimeType);
  return { format, filename, mimeType, content, triggered };
}
