import type { EnsembleStat, SoaringLayer } from '../contracts/forecast';
import {
  decodeLayerValue,
  encodeLayerValue,
  isBelowCutoff,
  isByteBelowCutoff,
  scaleForLayer,
  SOARING_LAYERS,
} from '../domain/layers';

export type PaletteMode = 'standard' | 'cvd';
export type RampKind = 'value' | 'spread';
export type RgbTuple = readonly [number, number, number];
export type RgbaTuple = readonly [number, number, number, number];

export interface LegendStop {
  readonly index: number;
  readonly minValue: number;
  readonly maxValue: number | null;
  readonly minByte: number;
  readonly maxByte: number;
  readonly hex: string;
  readonly rgba: RgbaTuple;
  readonly isCutoff: boolean;
  readonly label: string;
  readonly aviationLabel: string;
}

export interface LayerPalette {
  readonly layer: SoaringLayer;
  readonly kind: RampKind;
  readonly mode: PaletteMode;
  readonly cutoffByte: number;
  readonly stops: readonly LegendStop[];
  readonly lut: Uint8ClampedArray;
}

export interface PaletteLookupOptions {
  readonly stat?: EnsembleStat;
  readonly cvd?: boolean;
}

export interface ByteLookupOptions extends PaletteLookupOptions {
  readonly hsurfM?: number;
}

export interface IsoContourSampleOptions extends ByteLookupOptions {
  readonly zoomScale?: number;
  readonly opacity?: number;
}

export interface LegendStopsOptions extends PaletteLookupOptions {
  readonly order?: 'asc' | 'desc';
}

const HEX_COLOR_RE = /^#([0-9a-fA-F]{6})$/;
const MS_TO_KT = 1.94384;
const M_TO_FT = 3.28084;
const KMH_TO_KT = 0.539957;
const INT_FMT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

const VALUE_STANDARD_HEX: Readonly<Record<SoaringLayer, readonly string[]>> = {
  pfd: ['#e2e8f0', '#4f7ef7', '#4ad4f7', '#5ce09e', '#c8ec5b', '#fae854', '#f7a64b', '#e35b7c'],
  wstar: ['#e2e8f0', '#4f7ef7', '#4ad4f7', '#5ce09e', '#c8ec5b', '#fae854', '#f79c42', '#d94b78'],
  hcrit: ['#e2e8f0', '#4f7ef7', '#4ad4f7', '#5ce09e', '#c8ec5b', '#fae854', '#f7a64b', '#d94b78'],
  xc: ['#e2e8f0', '#4f7ef7', '#4ad4f7', '#5ce09e', '#c8ec5b', '#fae854', '#f79c42', '#d94b78'],
};

const VALUE_CVD_HEX: readonly string[] = [
  '#cbd5e1',
  '#1b2a4a',
  '#2c4f7c',
  '#4b6e8e',
  '#768989',
  '#a59e74',
  '#d6b656',
  '#fde725',
];

const SPREAD_STANDARD_HEX: readonly string[] = [
  '#f1f5f9',
  '#ddd6fe',
  '#c4b5fd',
  '#a78bfa',
  '#9333ea',
  '#c026d3',
  '#be185d',
  '#881337',
];

const SPREAD_CVD_HEX: readonly string[] = [
  '#e2e8f0',
  '#e0f2fe',
  '#bae6fd',
  '#7dd3fc',
  '#38bdf8',
  '#0284c7',
  '#075985',
  '#0c4a6e',
];

const VALUE_THRESHOLDS: Readonly<Record<SoaringLayer, readonly number[]>> = {
  wstar: [0.5, 1.2, 1.8, 2.4, 3.0, 3.5, 4.0],
  pfd: [80, 180, 300, 450, 600, 750, 900],
  hcrit: [300, 1800, 2200, 2600, 3000, 3400, 3800],
  xc: [40, 65, 80, 95, 110, 125, 140],
};

const SPREAD_THRESHOLDS: Readonly<Record<SoaringLayer, readonly number[]>> = {
  wstar: [0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 2.5],
  pfd: [40, 75, 110, 150, 200, 260, 320],
  hcrit: [150, 300, 450, 600, 800, 1000, 1200],
  xc: [10, 18, 26, 35, 45, 55, 65],
};

export function hexToRgb(hex: string): RgbTuple {
  const match = HEX_COLOR_RE.exec(hex);
  if (!match) {
    throw new RangeError(`Expected 6-digit hex color (#RRGGBB), got "${hex}"`);
  }
  const digits = match[1];
  return [
    Number.parseInt(digits.slice(0, 2), 16),
    Number.parseInt(digits.slice(2, 4), 16),
    Number.parseInt(digits.slice(4, 6), 16),
  ];
}

function srgbChannelToLinear(channel: number): number {
  if (!Number.isFinite(channel) || channel < 0 || channel > 255) {
    throw new RangeError(`Expected RGB channel in [0, 255], got ${String(channel)}`);
  }
  const normalized = channel / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: RgbTuple): number {
  const r = srgbChannelToLinear(rgb[0]);
  const g = srgbChannelToLinear(rgb[1]);
  const b = srgbChannelToLinear(rgb[2]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fg: RgbTuple, bg: RgbTuple): number {
  const lumFg = relativeLuminance(fg);
  const lumBg = relativeLuminance(bg);
  const lighter = Math.max(lumFg, lumBg);
  const darker = Math.min(lumFg, lumBg);
  return (lighter + 0.05) / (darker + 0.05);
}

export function rampKindForStat(stat: EnsembleStat = 'p50'): RampKind {
  return stat === 'spread' ? 'spread' : 'value';
}

function formatMetricStopValue(layer: SoaringLayer, value: number, kind: RampKind): string {
  if (layer === 'wstar') return value.toFixed(kind === 'spread' ? 2 : 1);
  return INT_FMT.format(Math.round(value));
}

function formatAviationStopValue(layer: SoaringLayer, value: number): string {
  if (layer === 'wstar') return (value * MS_TO_KT).toFixed(1);
  if (layer === 'hcrit') {
    const ft = Math.round(value * M_TO_FT);
    if (ft >= 1000) return `${(ft / 1000).toFixed(1)}k`;
    return INT_FMT.format(ft);
  }
  if (layer === 'xc') return INT_FMT.format(Math.round(value * KMH_TO_KT));
  return INT_FMT.format(Math.round(value));
}

function formatStopLabels(
  layer: SoaringLayer,
  kind: RampKind,
  minValue: number,
  isCutoff: boolean,
  isTop: boolean,
  cutoffValue: number,
): { readonly label: string; readonly aviationLabel: string } {
  if (isCutoff) {
    if (layer === 'hcrit' && kind === 'value') {
      return {
        label: `< ${INT_FMT.format(cutoffValue)} m AGL`,
        aviationLabel: `< ${INT_FMT.format(Math.round(cutoffValue * M_TO_FT))} ft AGL`,
      };
    }
    return {
      label: `< ${formatMetricStopValue(layer, cutoffValue, kind)}`,
      aviationLabel: `< ${formatAviationStopValue(layer, cutoffValue)}`,
    };
  }

  const prefix = isTop ? '>= ' : '';
  return {
    label: `${prefix}${formatMetricStopValue(layer, minValue, kind)}`,
    aviationLabel: `${prefix}${formatAviationStopValue(layer, minValue)}`,
  };
}

function findCutoffByte(layer: SoaringLayer, stat: EnsembleStat): number {
  for (let byte = 0; byte <= 255; byte += 1) {
    if (!isByteBelowCutoff(layer, byte, { stat })) {
      return byte;
    }
  }
  throw new RangeError(`Layer ${layer} (${stat}) has no byte above transparent cutoff`);
}

function hexRampFor(layer: SoaringLayer, kind: RampKind, mode: PaletteMode): readonly string[] {
  if (kind === 'spread') {
    return mode === 'cvd' ? SPREAD_CVD_HEX : SPREAD_STANDARD_HEX;
  }
  return mode === 'cvd' ? VALUE_CVD_HEX : VALUE_STANDARD_HEX[layer];
}

function buildLayerPalette(layer: SoaringLayer, kind: RampKind, mode: PaletteMode): LayerPalette {
  const stat: EnsembleStat = kind === 'spread' ? 'spread' : 'p50';
  const cutoffByte = findCutoffByte(layer, stat);
  const thresholds = kind === 'spread' ? SPREAD_THRESHOLDS[layer] : VALUE_THRESHOLDS[layer];
  const hexes = hexRampFor(layer, kind, mode);

  if (hexes.length !== thresholds.length + 1) {
    throw new RangeError(`Palette stop count mismatch for ${layer}/${kind}/${mode}`);
  }

  const activeBytes = thresholds.map((v) => encodeLayerValue(layer, v, stat));
  if (activeBytes[0] !== cutoffByte) {
    throw new RangeError(
      `First active stop byte (${activeBytes[0]}) does not match domain cutoff byte (${cutoffByte}) for ${layer}/${kind}`,
    );
  }

  const cutoffValue = decodeLayerValue(layer, cutoffByte, stat);
  const stops: LegendStop[] = [];

  // Stop 0: transparent below cutoff on map; swatch hex used in legend key
  const cutoffRgb = hexToRgb(hexes[0]);
  const cutoffLabels = formatStopLabels(layer, kind, 0, true, false, cutoffValue);
  stops.push(
    Object.freeze({
      index: 0,
      minValue: 0,
      maxValue: cutoffValue,
      minByte: 0,
      maxByte: cutoffByte - 1,
      hex: hexes[0],
      rgba: Object.freeze([cutoffRgb[0], cutoffRgb[1], cutoffRgb[2], 0] as const),
      isCutoff: true,
      label: cutoffLabels.label,
      aviationLabel: cutoffLabels.aviationLabel,
    }),
  );

  // Stops 1..7: active soarable / spread iso-contour bands
  for (let i = 0; i < thresholds.length; i += 1) {
    const minByte = activeBytes[i];
    const isTop = i === thresholds.length - 1;
    const maxByte = isTop ? 255 : activeBytes[i + 1] - 1;
    const minValue = decodeLayerValue(layer, minByte, stat);
    const maxValue = isTop ? null : decodeLayerValue(layer, activeBytes[i + 1], stat);
    const rgb = hexToRgb(hexes[i + 1]);
    const labels = formatStopLabels(layer, kind, minValue, false, isTop, cutoffValue);

    stops.push(
      Object.freeze({
        index: i + 1,
        minValue,
        maxValue,
        minByte,
        maxByte,
        hex: hexes[i + 1],
        rgba: Object.freeze([rgb[0], rgb[1], rgb[2], 255] as const),
        isCutoff: false,
        label: labels.label,
        aviationLabel: labels.aviationLabel,
      }),
    );
  }

  const lut = new Uint8ClampedArray(256 * 4);
  for (let byte = 0; byte <= 255; byte += 1) {
    if (isByteBelowCutoff(layer, byte, { stat })) {
      continue; // strictly [0, 0, 0, 0]
    }
    let stop = stops[1];
    for (let s = stops.length - 1; s >= 1; s -= 1) {
      if (byte >= stops[s].minByte) {
        stop = stops[s];
        break;
      }
    }
    const offset = byte * 4;
    lut[offset] = stop.rgba[0];
    lut[offset + 1] = stop.rgba[1];
    lut[offset + 2] = stop.rgba[2];
    lut[offset + 3] = 255;
  }

  return Object.freeze({
    layer,
    kind,
    mode,
    cutoffByte,
    stops: Object.freeze(stops),
    lut,
  });
}

type PaletteKey = `${SoaringLayer}:${RampKind}:${PaletteMode}`;

const PALETTE_CACHE: ReadonlyMap<PaletteKey, LayerPalette> = (() => {
  const map = new Map<PaletteKey, LayerPalette>();
  for (const layer of SOARING_LAYERS) {
    for (const kind of ['value', 'spread'] as const) {
      for (const mode of ['standard', 'cvd'] as const) {
        map.set(`${layer}:${kind}:${mode}`, buildLayerPalette(layer, kind, mode));
      }
    }
  }
  return map;
})();

export function getLayerPalette(layer: SoaringLayer, options: PaletteLookupOptions = {}): LayerPalette {
  const kind = rampKindForStat(options.stat ?? 'p50');
  const mode: PaletteMode = options.cvd ? 'cvd' : 'standard';
  const palette = PALETTE_CACHE.get(`${layer}:${kind}:${mode}`);
  if (!palette) {
    throw new RangeError(`Unknown layer palette requested: ${String(layer)}/${kind}/${mode}`);
  }
  return palette;
}

export function getLayerLut(layer: SoaringLayer, options: PaletteLookupOptions = {}): Uint8ClampedArray {
  return getLayerPalette(layer, options).lut;
}

export function getLegendStops(layer: SoaringLayer, options: LegendStopsOptions = {}): readonly LegendStop[] {
  const { stops } = getLayerPalette(layer, options);
  if (options.order === 'desc') {
    return [...stops].reverse();
  }
  return stops;
}

export function lookupByteRgba(layer: SoaringLayer, byte: number, options: ByteLookupOptions = {}): RgbaTuple {
  if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
    throw new RangeError(`Invalid uint8 byte for ${layer}: ${String(byte)}`);
  }
  const stat = options.stat ?? 'p50';
  if (isByteBelowCutoff(layer, byte, { stat, hsurfM: options.hsurfM })) {
    return [0, 0, 0, 0];
  }
  const lut = getLayerLut(layer, options);
  const offset = byte * 4;
  return [lut[offset], lut[offset + 1], lut[offset + 2], lut[offset + 3]];
}

export function sampleIsoContourRgba(
  layer: SoaringLayer,
  scalarByte: number,
  options: IsoContourSampleOptions = {},
): RgbaTuple {
  if (!Number.isFinite(scalarByte)) {
    throw new RangeError(`Invalid non-finite scalar byte for ${layer}: ${String(scalarByte)}`);
  }
  const zoomScale = options.zoomScale ?? 1;
  if (!Number.isFinite(zoomScale) || zoomScale <= 0) {
    throw new RangeError(`Invalid zoomScale: ${String(zoomScale)}`);
  }
  const opacity = options.opacity ?? 1;
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
    throw new RangeError(`Invalid opacity (expected [0, 1]): ${String(opacity)}`);
  }
  if (options.hsurfM !== undefined && (!Number.isFinite(options.hsurfM) || options.hsurfM < 0)) {
    throw new RangeError(`Invalid hsurfM: ${String(options.hsurfM)}`);
  }

  const stat = options.stat ?? 'p50';
  const palette = getLayerPalette(layer, options);
  if (scalarByte < palette.cutoffByte) {
    return [0, 0, 0, 0];
  }

  const physicalValue = scalarByte * scaleForLayer(layer, stat);
  if (isBelowCutoff(layer, physicalValue, { stat, hsurfM: options.hsurfM })) {
    return [0, 0, 0, 0];
  }

  const { stops } = palette;
  let bandIdx = 1;
  for (let s = stops.length - 1; s >= 1; s -= 1) {
    if (scalarByte >= stops[s].minByte) {
      bandIdx = s;
      break;
    }
  }

  const curr = stops[bandIdx];
  const alpha = Math.round(opacity * 255);
  if (bandIdx === stops.length - 1) {
    return [curr.rgba[0], curr.rgba[1], curr.rgba[2], alpha];
  }

  const next = stops[bandIdx + 1];
  const bandSpan = next.minByte - curr.minByte;
  const frac = bandSpan > 0 ? (scalarByte - curr.minByte) / bandSpan : 0;
  const invZ = zoomScale > 1 ? 1 / zoomScale : 1;
  const edgeStart = 1 - 0.14 * invZ;

  if (frac <= edgeStart) {
    return [curr.rgba[0], curr.rgba[1], curr.rgba[2], alpha];
  }

  const u = Math.min(1, Math.max(0, (frac - edgeStart) / (1 - edgeStart)));
  const smooth = u * u * (3 - 2 * u);
  const r = Math.round(curr.rgba[0] + (next.rgba[0] - curr.rgba[0]) * smooth);
  const g = Math.round(curr.rgba[1] + (next.rgba[1] - curr.rgba[1]) * smooth);
  const b = Math.round(curr.rgba[2] + (next.rgba[2] - curr.rgba[2]) * smooth);
  return [r, g, b, alpha];
}
