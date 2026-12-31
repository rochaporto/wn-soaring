import type { EnsembleStat, SoaringLayer } from '../contracts/forecast';

export interface LayerQuantizationSpec {
  readonly layer: SoaringLayer;
  readonly label: string;
  readonly shortLabel: string;
  readonly cadence: 'daily' | 'hourly';
  readonly scale: number;
  readonly decimals: number;
  readonly cutoff: number;
  readonly cutoffIsAgl: boolean;
  readonly spreadScale: number;
  readonly spreadCutoff: number;
}

export const SOARING_LAYERS: readonly SoaringLayer[] = ['pfd', 'wstar', 'hcrit', 'xc'];

export const LAYER_QUANTIZATION: Readonly<Record<SoaringLayer, LayerQuantizationSpec>> = {
  wstar: { layer: 'wstar', label: 'Predicted thermals', shortLabel: 'W*', cadence: 'hourly', scale: 0.05, decimals: 2, cutoff: 0.5, cutoffIsAgl: false, spreadScale: 0.05, spreadCutoff: 0.25 },
  pfd: { layer: 'pfd', label: 'Potential flight distance', shortLabel: 'PFD', cadence: 'daily', scale: 5, decimals: 0, cutoff: 80, cutoffIsAgl: false, spreadScale: 5, spreadCutoff: 40 },
  hcrit: { layer: 'hcrit', label: 'Thermal height', shortLabel: 'Hcrit', cadence: 'hourly', scale: 25, decimals: 0, cutoff: 300, cutoffIsAgl: true, spreadScale: 25, spreadCutoff: 150 },
  xc: { layer: 'xc', label: 'XC speed', shortLabel: 'XC', cadence: 'hourly', scale: 1, decimals: 0, cutoff: 40, cutoffIsAgl: false, spreadScale: 1, spreadCutoff: 10 },
};

export const HIGH_SPREAD_PFD_KM = 150;
export const HIGH_SPREAD_HCRIT_M = 600;

export interface CutoffOptions {
  readonly stat?: EnsembleStat;
  readonly hsurfM?: number;
}

export function scaleForLayer(layer: SoaringLayer, stat: EnsembleStat = 'p50'): number {
  const spec = LAYER_QUANTIZATION[layer];
  return stat === 'spread' ? spec.spreadScale : spec.scale;
}

export function decodeLayerValue(layer: SoaringLayer, byte: number, stat: EnsembleStat = 'p50'): number {
  if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
    throw new RangeError(`Invalid uint8 byte for ${layer}: ${String(byte)}`);
  }
  const spec = LAYER_QUANTIZATION[layer];
  const scale = stat === 'spread' ? spec.spreadScale : spec.scale;
  const factor = 10 ** spec.decimals;
  return Math.round(byte * scale * factor) / factor;
}

export function encodeLayerValue(layer: SoaringLayer, value: number, stat: EnsembleStat = 'p50'): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Invalid non-finite value for ${layer}: ${String(value)}`);
  }
  return Math.min(255, Math.max(0, Math.round(value / scaleForLayer(layer, stat))));
}

export function computeAglM(mslM: number, hsurfM: number): number {
  if (!Number.isFinite(mslM) || !Number.isFinite(hsurfM)) {
    throw new RangeError(`Invalid altitude inputs: msl=${String(mslM)}, hsurf=${String(hsurfM)}`);
  }
  return Math.max(0, mslM - hsurfM);
}

export function isBelowCutoff(layer: SoaringLayer, value: number, options: CutoffOptions = {}): boolean {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Invalid non-finite value for ${layer} cutoff: ${String(value)}`);
  }
  const spec = LAYER_QUANTIZATION[layer];
  if (options.stat === 'spread') return value < spec.spreadCutoff;
  if (spec.cutoffIsAgl) return computeAglM(value, options.hsurfM ?? 0) < spec.cutoff;
  return value < spec.cutoff;
}

export function isByteBelowCutoff(layer: SoaringLayer, byte: number, options: CutoffOptions = {}): boolean {
  return isBelowCutoff(layer, decodeLayerValue(layer, byte, options.stat), options);
}

export function isHighPfdSpread(pfdSpreadKm: number): boolean {
  return Number.isFinite(pfdSpreadKm) && pfdSpreadKm > HIGH_SPREAD_PFD_KM;
}

export function isHighHcritSpread(hcritSpreadM: number): boolean {
  return Number.isFinite(hcritSpreadM) && hcritSpreadM > HIGH_SPREAD_HCRIT_M;
}

export function isHighSpread(pfdSpreadKm: number, hcritSpreadM: number): boolean {
  return isHighPfdSpread(pfdSpreadKm) || isHighHcritSpread(hcritSpreadM);
}
