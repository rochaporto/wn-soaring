import type { EnsembleStat, GliderPolar, SoaringLayer, UnitSystem } from '../contracts/forecast';
import { computeAglM } from './layers';

export const MS_TO_KT = 1.94384;
export const M_TO_FT = 3.28084;
export const KMH_TO_KT = 0.539957;
export const MS_TO_KMH = 3.6;

export interface PolarSpec {
  readonly id: GliderPolar;
  readonly label: string;
  readonly shortLabel: string;
  readonly factor: number;
  readonly bestGlide: number;
}

export const GLIDER_POLARS: Readonly<Record<GliderPolar, PolarSpec>> = {
  club: { id: 'club', label: 'Club class', shortLabel: 'Club', factor: 0.8, bestGlide: 36 },
  '15m': { id: '15m', label: '15m standard', shortLabel: '15m std', factor: 0.92, bestGlide: 44 },
  '18m': { id: '18m', label: '18m class', shortLabel: '18m', factor: 1.0, bestGlide: 50 },
  open: { id: 'open', label: 'Open class', shortLabel: 'Open', factor: 1.13, bestGlide: 60 },
};

export const GLIDER_POLAR_LIST: readonly PolarSpec[] = [
  GLIDER_POLARS.club,
  GLIDER_POLARS['15m'],
  GLIDER_POLARS['18m'],
  GLIDER_POLARS.open,
];

export const OD4_FORMULA_TOOLTIP =
  'OD-4: PFD and XC speed are pre-computed per ensemble member for the selected glider polar incorporating boundary-layer (BL) wind and lifted condensation level (LCL) under the hood, while v1 displays the 4 core thermal layers.';

export const SAMPLE_ATTRIBUTION = 'Sample forecast data (offline prototype)';
export const SAMPLE_DISCLAIMER =
  'Sample forecast data (offline prototype) · v1 thermal layers only — not for official flight briefings';
export const V1_THERMAL_LAYERS_NOTE =
  'v1 thermal layers only — cloudbase, rain, and multi-level wind map overlays are planned for later iterations.';

const INT_FORMATTER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function formatInt(value: number): string {
  return INT_FORMATTER.format(Math.round(value));
}

export function convertWstar(ms: number, units: UnitSystem): number {
  return roundTo(units === 'aviation' ? ms * MS_TO_KT : ms, 1);
}

export function formatWstar(ms: number, units: UnitSystem): string {
  return `${convertWstar(ms, units).toFixed(1)} ${units === 'aviation' ? 'kt' : 'm/s'}`;
}

export function convertAltitude(m: number, units: UnitSystem): number {
  return Math.round(units === 'aviation' ? m * M_TO_FT : m);
}

export function formatAltitude(m: number, units: UnitSystem): string {
  return `${formatInt(convertAltitude(m, units))} ${units === 'aviation' ? 'ft' : 'm'}`;
}

export function formatAltitudePair(mslM: number, aglM: number, units: UnitSystem): string {
  const unit = units === 'aviation' ? 'ft' : 'm';
  return `${formatInt(convertAltitude(mslM, units))} ${unit} MSL (${formatInt(convertAltitude(aglM, units))} ${unit} AGL)`;
}

export function convertXcSpeed(kmh: number, units: UnitSystem): number {
  return Math.round(units === 'aviation' ? kmh * KMH_TO_KT : kmh);
}

export function formatXcSpeed(kmh: number, units: UnitSystem): string {
  return `${formatInt(convertXcSpeed(kmh, units))} ${units === 'aviation' ? 'kt' : 'km/h'}`;
}

export function convertPfd(km: number, _units: UnitSystem = 'metric'): number {
  return Math.round(km);
}

export function formatPfd(km: number, units: UnitSystem = 'metric'): string {
  return `${formatInt(convertPfd(km, units))} km`;
}

export function convertWindSpeed(ms: number, units: UnitSystem): number {
  return Math.round(units === 'aviation' ? ms * MS_TO_KT : ms * MS_TO_KMH);
}

export function formatWindSpeed(ms: number, units: UnitSystem): string {
  return `${formatInt(convertWindSpeed(ms, units))} ${units === 'aviation' ? 'kt' : 'km/h'}`;
}

export function formatTemperature(c: number): string {
  return `${roundTo(c, 1).toFixed(1)}°C`;
}

export function unitLabelForLayer(layer: SoaringLayer, units: UnitSystem): string {
  if (layer === 'pfd') return 'km';
  if (layer === 'wstar') return units === 'aviation' ? 'kt' : 'm/s';
  if (layer === 'hcrit') return units === 'aviation' ? 'ft MSL' : 'm MSL';
  return units === 'aviation' ? 'kt' : 'km/h';
}

export function formatLayerValue(
  layer: SoaringLayer,
  value: number,
  units: UnitSystem,
  options?: { readonly stat?: EnsembleStat; readonly hsurfM?: number },
): string {
  if (layer === 'pfd') return formatPfd(value, units);
  if (layer === 'wstar') return formatWstar(value, units);
  if (layer === 'xc') return formatXcSpeed(value, units);
  if (options?.stat !== 'spread' && options?.hsurfM !== undefined) {
    return formatAltitudePair(value, computeAglM(value, options.hsurfM), units);
  }
  return formatAltitude(value, units);
}
