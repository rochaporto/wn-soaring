import type {
  AirfieldMetadata,
  GliderPolar,
  MercatorTileBounds,
  SoaringLayer,
  UnitSystem,
} from '../contracts/types';

export const MS_TO_KT = 1.94384;
export const M_TO_FT = 3.28084;
export const KMH_TO_KT = 0.539957;

export const WSTAR_SCALE_MS = 0.05;
export const WSTAR_CUTOFF_MS = 0.5;
export const WSTAR_CUTOFF_BYTE = 10;

export const PFD_SCALE_KM = 5;
export const PFD_CUTOFF_KM = 80;
export const PFD_CUTOFF_BYTE = 16;

export const HCRIT_SCALE_M = 25;
export const HCRIT_CUTOFF_AGL_M = 300;

export const XC_SCALE_KMH = 1;
export const XC_CUTOFF_KMH = 40;
export const XC_CUTOFF_BYTE = 40;

export const HIGH_SPREAD_PFD_THRESHOLD_KM = 150;
export const HIGH_SPREAD_HCRIT_THRESHOLD_M = 600;

export const DEFAULT_FORECAST_BASE_DATE_UTC = '2026-12-30';

/**
 * Spatial domain matching the EPSG:3857 z=7 Alpine & Southern Central Europe
 * tile mosaic (`x: 65..69`, `y: 43..46`, spanning 4 x 3 tiles).
 */
export const ALPINE_DOMAIN_BOUNDS: MercatorTileBounds = {
  zoom: 7,
  xMin: 65,
  xMax: 69,
  yMin: 43,
  yMax: 46,
};

export const ALPINE_AIRFIELDS: readonly AirfieldMetadata[] = [
  {
    id: 'LSZS',
    name: 'Samedan (LSZS)',
    region: 'Engadin Alps',
    lat: 46.53,
    lng: 9.88,
    elev_m: 1707,
  },
  {
    id: 'LSPU',
    name: 'Muenster (LSPU)',
    region: 'Upper Valais',
    lat: 46.48,
    lng: 8.26,
    elev_m: 1341,
  },
  {
    id: 'LSZX',
    name: 'Schaenis (LSZX)',
    region: 'Linth Valley',
    lat: 47.17,
    lng: 9.04,
    elev_m: 415,
  },
  {
    id: 'LSPA',
    name: 'Amlikon (LSPA)',
    region: 'Thurgau Flatlands',
    lat: 47.57,
    lng: 9.05,
    elev_m: 417,
  },
  {
    id: 'LSGN',
    name: 'St. Aubin (LSGN)',
    region: 'Jura Ridge',
    lat: 46.89,
    lng: 6.78,
    elev_m: 435,
  },
  {
    id: 'LOWI',
    name: 'Innsbruck (LOWI)',
    region: 'Inn Valley',
    lat: 47.26,
    lng: 11.34,
    elev_m: 579,
  },
  {
    id: 'EDPA',
    name: 'Aalen (EDPA)',
    region: 'Swabian Jura',
    lat: 48.78,
    lng: 10.26,
    elev_m: 584,
  },
] as const;

export interface LayerQuantizationSpec {
  readonly layer: SoaringLayer;
  readonly scale: number;
  readonly unitMetric: string;
  readonly unitAviation: string;
  readonly cutoffByte: number | null;
  readonly cutoffPhysical: number;
  readonly cutoffMode: 'value' | 'agl';
}

export const LAYER_QUANTIZATION: Readonly<
  Record<SoaringLayer, LayerQuantizationSpec>
> = {
  wstar: {
    layer: 'wstar',
    scale: WSTAR_SCALE_MS,
    unitMetric: 'm/s',
    unitAviation: 'kt',
    cutoffByte: WSTAR_CUTOFF_BYTE,
    cutoffPhysical: WSTAR_CUTOFF_MS,
    cutoffMode: 'value',
  },
  pfd: {
    layer: 'pfd',
    scale: PFD_SCALE_KM,
    unitMetric: 'km',
    unitAviation: 'km',
    cutoffByte: PFD_CUTOFF_BYTE,
    cutoffPhysical: PFD_CUTOFF_KM,
    cutoffMode: 'value',
  },
  hcrit: {
    layer: 'hcrit',
    scale: HCRIT_SCALE_M,
    unitMetric: 'm MSL',
    unitAviation: 'ft MSL',
    cutoffByte: null,
    cutoffPhysical: HCRIT_CUTOFF_AGL_M,
    cutoffMode: 'agl',
  },
  xc: {
    layer: 'xc',
    scale: XC_SCALE_KMH,
    unitMetric: 'km/h',
    unitAviation: 'kt',
    cutoffByte: XC_CUTOFF_BYTE,
    cutoffPhysical: XC_CUTOFF_KMH,
    cutoffMode: 'value',
  },
};

export interface DecodedLayerSample {
  readonly layer: SoaringLayer;
  readonly byte: number;
  readonly value: number;
  readonly aglM?: number;
  readonly transparent: boolean;
}

function assertUint8(byte: number, label = 'byte'): void {
  if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
    throw new RangeError(
      `${label} must be an integer in [0, 255] (got ${String(byte)})`,
    );
  }
}

function assertFiniteNumber(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number (got ${String(value)})`);
  }
}

export function decodeWstarByte(byte: number): number {
  assertUint8(byte, 'wstar byte');
  // Multiply by 5 then divide by 100 to avoid IEEE-754 0.05 step drift (e.g. 3 * 0.05).
  return (byte * 5) / 100;
}

export function decodePfdByte(byte: number): number {
  assertUint8(byte, 'pfd byte');
  return byte * PFD_SCALE_KM;
}

export function decodeHcritByte(byte: number): number {
  assertUint8(byte, 'hcrit byte');
  return byte * HCRIT_SCALE_M;
}

export function decodeXcByte(byte: number): number {
  assertUint8(byte, 'xc byte');
  return byte * XC_SCALE_KMH;
}

export function computeAgl(hcritMslM: number, hsurfM: number): number {
  assertFiniteNumber(hcritMslM, 'hcritMslM');
  assertFiniteNumber(hsurfM, 'hsurfM');
  return hcritMslM - hsurfM;
}

export function isTransparentValue(
  layer: SoaringLayer,
  value: number,
  hsurfM?: number,
): boolean {
  assertFiniteNumber(value, `${layer} value`);
  switch (layer) {
    case 'wstar':
      return value < WSTAR_CUTOFF_MS;
    case 'pfd':
      return value < PFD_CUTOFF_KM;
    case 'hcrit': {
      if (hsurfM === undefined) {
        throw new RangeError(
          'hsurfM is required to evaluate hcrit AGL transparent cutoff',
        );
      }
      return computeAgl(value, hsurfM) < HCRIT_CUTOFF_AGL_M;
    }
    case 'xc':
      return value < XC_CUTOFF_KMH;
  }
}

export function isTransparentByte(
  layer: SoaringLayer,
  byte: number,
  hsurfM?: number,
): boolean {
  assertUint8(byte, `${layer} byte`);
  switch (layer) {
    case 'wstar':
      return byte < WSTAR_CUTOFF_BYTE;
    case 'pfd':
      return byte < PFD_CUTOFF_BYTE;
    case 'hcrit': {
      if (hsurfM === undefined) {
        throw new RangeError(
          'hsurfM is required to evaluate hcrit AGL transparent cutoff',
        );
      }
      return computeAgl(decodeHcritByte(byte), hsurfM) < HCRIT_CUTOFF_AGL_M;
    }
    case 'xc':
      return byte < XC_CUTOFF_BYTE;
  }
}

export function decodeLayerByte(
  layer: SoaringLayer,
  byte: number,
  hsurfM?: number,
): DecodedLayerSample {
  assertUint8(byte, `${layer} byte`);
  switch (layer) {
    case 'wstar': {
      const value = decodeWstarByte(byte);
      return {
        layer,
        byte,
        value,
        transparent: byte < WSTAR_CUTOFF_BYTE,
      };
    }
    case 'pfd': {
      const value = decodePfdByte(byte);
      return {
        layer,
        byte,
        value,
        transparent: byte < PFD_CUTOFF_BYTE,
      };
    }
    case 'hcrit': {
      if (hsurfM === undefined) {
        throw new RangeError(
          'hsurfM is required to decode hcrit byte with AGL cutoff',
        );
      }
      const value = decodeHcritByte(byte);
      const aglM = computeAgl(value, hsurfM);
      return {
        layer,
        byte,
        value,
        aglM,
        transparent: aglM < HCRIT_CUTOFF_AGL_M,
      };
    }
    case 'xc': {
      const value = decodeXcByte(byte);
      return {
        layer,
        byte,
        value,
        transparent: byte < XC_CUTOFF_BYTE,
      };
    }
  }
}

/**
 * Quantizes a non-negative physical layer value into `[0, 255]` using the
 * layer's exact EDD §3.2 step size. Rejects negative or non-finite inputs.
 */
export function encodeLayerValue(layer: SoaringLayer, value: number): number {
  assertFiniteNumber(value, `${layer} value`);
  if (value < 0) {
    throw new RangeError(`${layer} value must be non-negative (got ${value})`);
  }
  const spec = LAYER_QUANTIZATION[layer];
  const raw = Math.round(value / spec.scale);
  return raw > 255 ? 255 : raw;
}

/**
 * Deterministic locale-independent integer formatter with ASCII `,` thousands
 * separators (avoids OS/ICU drift in `toLocaleString`).
 */
export function formatInteger(value: number): string {
  assertFiniteNumber(value, 'integer value');
  const rounded = Math.round(value);
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const negative = normalized < 0;
  const digits = String(Math.abs(normalized));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return negative ? `-${grouped}` : grouped;
}

export function formatWstar(ms: number, units: UnitSystem): string {
  assertFiniteNumber(ms, 'wstar');
  if (units === 'aviation') {
    const kt = ms * MS_TO_KT;
    const normalized = Math.abs(kt) < 0.05 ? 0 : kt;
    return `${normalized.toFixed(1)} kt`;
  }
  const normalized = Math.abs(ms) < 0.05 ? 0 : ms;
  return `${normalized.toFixed(1)} m/s`;
}

export function formatPfd(km: number): string {
  assertFiniteNumber(km, 'pfd');
  return `${formatInteger(km)} km`;
}

export function formatAltitude(
  meters: number,
  units: UnitSystem,
  datum?: 'MSL' | 'AGL',
): string {
  assertFiniteNumber(meters, 'altitude');
  const suffix = datum ? ` ${datum}` : '';
  if (units === 'aviation') {
    return `${formatInteger(meters * M_TO_FT)} ft${suffix}`;
  }
  return `${formatInteger(meters)} m${suffix}`;
}

export function formatThermalHeight(
  hcritMslM: number,
  hsurfM: number,
  units: UnitSystem,
): string {
  const aglM = computeAgl(hcritMslM, hsurfM);
  return `${formatAltitude(hcritMslM, units, 'MSL')} (${formatAltitude(aglM, units, 'AGL')})`;
}

export function formatXc(kmh: number, units: UnitSystem): string {
  assertFiniteNumber(kmh, 'xc');
  if (units === 'aviation') {
    return `${formatInteger(kmh * KMH_TO_KT)} kt`;
  }
  return `${formatInteger(kmh)} km/h`;
}

export interface FormatValueOptions {
  readonly hsurfM?: number;
  readonly datum?: 'MSL' | 'AGL';
}

/**
 * Formats a decoded physical value for any soaring layer in `metric` or
 * `aviation` units with deterministic zero-drift strings. For `hcrit`, formats
 * both `MSL` and `AGL` when `hsurfM` is supplied, or uses `datum` (default
 * `'MSL'`).
 */
export function formatValue(
  layer: SoaringLayer,
  value: number,
  units: UnitSystem,
  options: FormatValueOptions = {},
): string {
  switch (layer) {
    case 'pfd':
      return formatPfd(value);
    case 'wstar':
      return formatWstar(value, units);
    case 'hcrit':
      if (options.hsurfM !== undefined) {
        return formatThermalHeight(value, options.hsurfM, units);
      }
      return formatAltitude(value, units, options.datum ?? 'MSL');
    case 'xc':
      return formatXc(value, units);
  }
}

export interface GliderPolarDescriptor {
  readonly id: GliderPolar;
  readonly label: string;
  readonly shortLabel: string;
  readonly referenceGlider: string;
  readonly bestGlideRatio: number;
  readonly performanceFactor: number;
}

export const GLIDER_POLARS: Readonly<Record<GliderPolar, GliderPolarDescriptor>> =
  {
    club: {
      id: 'club',
      label: 'Club class',
      shortLabel: 'Club',
      referenceGlider: 'LS4 / Discus CS',
      bestGlideRatio: 38,
      performanceFactor: 0.8,
    },
    '15m': {
      id: '15m',
      label: '15m standard',
      shortLabel: '15m std',
      referenceGlider: 'LS8 / Discus-2',
      bestGlideRatio: 44,
      performanceFactor: 0.92,
    },
    '18m': {
      id: '18m',
      label: '18m class',
      shortLabel: '18m',
      referenceGlider: 'JS3 / Ventus-3',
      bestGlideRatio: 50,
      performanceFactor: 1.0,
    },
    open: {
      id: 'open',
      label: 'Open class',
      shortLabel: 'Open',
      referenceGlider: 'EB29 / JS1-21m',
      bestGlideRatio: 60,
      performanceFactor: 1.13,
    },
  };

export function getGliderPolar(polar: GliderPolar): GliderPolarDescriptor {
  return GLIDER_POLARS[polar];
}

/**
 * High-spread ensemble warning predicate: true iff PFD spread exceeds 150 km
 * OR thermal height spread exceeds 600 m.
 */
export function isHighSpread(
  p10Pfd: number,
  p90Pfd: number,
  p10Hcrit: number,
  p90Hcrit: number,
): boolean {
  assertFiniteNumber(p10Pfd, 'p10Pfd');
  assertFiniteNumber(p90Pfd, 'p90Pfd');
  assertFiniteNumber(p10Hcrit, 'p10Hcrit');
  assertFiniteNumber(p90Hcrit, 'p90Hcrit');
  return (
    p90Pfd - p10Pfd > HIGH_SPREAD_PFD_THRESHOLD_KM ||
    p90Hcrit - p10Hcrit > HIGH_SPREAD_HCRIT_THRESHOLD_M
  );
}

const MONTHS_UPPER = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/;

/**
 * Formats a forecast date as `DD MON YYYY` (e.g. `30 DEC 2026`, `03 JAN 2027`)
 * using UTC calendar arithmetic so output never drifts across local timezones
 * or year boundaries.
 */
export function formatForecastDate(
  baseDate: Date | string = DEFAULT_FORECAST_BASE_DATE_UTC,
  dayOffset = 0,
): string {
  if (!Number.isInteger(dayOffset)) {
    throw new RangeError(
      `dayOffset must be an integer (got ${String(dayOffset)})`,
    );
  }

  let year: number;
  let monthIndex: number;
  let day: number;

  if (typeof baseDate === 'string') {
    const match = ISO_DATE_PREFIX_RE.exec(baseDate.trim());
    if (!match) {
      throw new RangeError(
        `baseDate string must start with YYYY-MM-DD (got "${baseDate}")`,
      );
    }
    year = Number(match[1]);
    monthIndex = Number(match[2]) - 1;
    day = Number(match[3]);
    const check = new Date(Date.UTC(year, monthIndex, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== monthIndex ||
      check.getUTCDate() !== day
    ) {
      throw new RangeError(`Invalid calendar date "${baseDate}"`);
    }
  } else {
    if (!(baseDate instanceof Date) || Number.isNaN(baseDate.getTime())) {
      throw new RangeError('baseDate must be a valid Date');
    }
    year = baseDate.getUTCFullYear();
    monthIndex = baseDate.getUTCMonth();
    day = baseDate.getUTCDate();
  }

  const shifted = new Date(Date.UTC(year, monthIndex, day + dayOffset));
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mon = MONTHS_UPPER[shifted.getUTCMonth()];
  const yyyy = shifted.getUTCFullYear();
  return `${dd} ${mon} ${yyyy}`;
}

const MAX_MERCATOR_LAT = 85.0511287798066;

function assertValidZoom(zoom: number): void {
  if (!Number.isFinite(zoom) || zoom < 0 || zoom > 24) {
    throw new RangeError(`zoom must be in [0, 24] (got ${String(zoom)})`);
  }
}

export function lonToTileX(
  lng: number,
  zoom: number = ALPINE_DOMAIN_BOUNDS.zoom,
): number {
  assertFiniteNumber(lng, 'lng');
  assertValidZoom(zoom);
  return ((lng + 180) / 360) * Math.pow(2, zoom);
}

export function latToTileY(
  lat: number,
  zoom: number = ALPINE_DOMAIN_BOUNDS.zoom,
): number {
  assertFiniteNumber(lat, 'lat');
  assertValidZoom(zoom);
  if (lat < -MAX_MERCATOR_LAT || lat > MAX_MERCATOR_LAT) {
    throw new RangeError(
      `lat must be within Web Mercator bounds [-${MAX_MERCATOR_LAT}, ${MAX_MERCATOR_LAT}] (got ${lat})`,
    );
  }
  const rad = (lat * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
    Math.pow(2, zoom)
  );
}

export function tileXToLon(
  tileX: number,
  zoom: number = ALPINE_DOMAIN_BOUNDS.zoom,
): number {
  assertFiniteNumber(tileX, 'tileX');
  assertValidZoom(zoom);
  return (tileX / Math.pow(2, zoom)) * 360 - 180;
}

export function tileYToLat(
  tileY: number,
  zoom: number = ALPINE_DOMAIN_BOUNDS.zoom,
): number {
  assertFiniteNumber(tileY, 'tileY');
  assertValidZoom(zoom);
  const n = Math.PI - (2 * Math.PI * tileY) / Math.pow(2, zoom);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

export interface LatLngBounds {
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLng: number;
  readonly maxLng: number;
}

export function getDomainLatLngBounds(
  bounds: MercatorTileBounds = ALPINE_DOMAIN_BOUNDS,
): LatLngBounds {
  return {
    minLat: tileYToLat(bounds.yMax, bounds.zoom),
    maxLat: tileYToLat(bounds.yMin, bounds.zoom),
    minLng: tileXToLon(bounds.xMin, bounds.zoom),
    maxLng: tileXToLon(bounds.xMax, bounds.zoom),
  };
}

/**
 * Classifies whether `(lat, lng)` lies inside the EPSG:3857 `z=7` Alpine tile
 * domain (`x: 65..69`, `y: 43..46` by default). Non-finite or out-of-range
 * coordinates return `false`.
 */
export function isInsideDomain(
  lat: number,
  lng: number,
  bounds: MercatorTileBounds = ALPINE_DOMAIN_BOUNDS,
): boolean {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -MAX_MERCATOR_LAT ||
    lat > MAX_MERCATOR_LAT ||
    lng < -180 ||
    lng > 180
  ) {
    return false;
  }
  const tx = lonToTileX(lng, bounds.zoom);
  const ty = latToTileY(lat, bounds.zoom);
  return (
    tx >= bounds.xMin &&
    tx <= bounds.xMax &&
    ty >= bounds.yMin &&
    ty <= bounds.yMax
  );
}
