import type { SoaringLayer } from '../contracts/types';
import {
  HCRIT_CUTOFF_AGL_M,
  PFD_CUTOFF_KM,
  WSTAR_CUTOFF_MS,
  XC_CUTOFF_KMH,
} from './soaring';

export type RgbColor = readonly [number, number, number];
export type RgbaColor = readonly [number, number, number, number];
export type PaletteMode = 'standard' | 'cvd';

export interface PaletteBand {
  readonly index: number;
  readonly minInclusive: number;
  readonly maxExclusive: number | null;
  readonly hex: string;
  readonly rgb: RgbColor;
  readonly transparent: boolean;
  readonly labelMetric: string;
  readonly labelAviation: string;
}

export interface LayerPalette {
  readonly layer: SoaringLayer;
  readonly mode: PaletteMode;
  readonly titleMetric: string;
  readonly titleAviation: string;
  readonly bands: readonly PaletteBand[];
}

const HEX_COLOR_RE = /^#?([0-9a-fA-F]{6})$/;

export function hexToRgb(hex: string): RgbColor {
  const match = HEX_COLOR_RE.exec(hex.trim());
  if (!match || !match[1]) {
    throw new RangeError(`Invalid 6-digit hex color "${hex}"`);
  }
  const digits = match[1];
  return [
    parseInt(digits.slice(0, 2), 16),
    parseInt(digits.slice(2, 4), 16),
    parseInt(digits.slice(4, 6), 16),
  ] as const;
}

const STANDARD_HEX_STOPS: Readonly<Record<SoaringLayer, readonly string[]>> = {
  pfd: [
    '#e2e8f0',
    '#4f7ef7',
    '#4ad4f7',
    '#5ce09e',
    '#c8ec5b',
    '#fae854',
    '#f7a64b',
    '#e35b7c',
  ],
  wstar: [
    '#e2e8f0',
    '#4f7ef7',
    '#4ad4f7',
    '#5ce09e',
    '#c8ec5b',
    '#fae854',
    '#f79c42',
    '#d94b78',
  ],
  hcrit: [
    '#e2e8f0',
    '#4f7ef7',
    '#4ad4f7',
    '#5ce09e',
    '#c8ec5b',
    '#fae854',
    '#f7a64b',
    '#d94b78',
  ],
  xc: [
    '#e2e8f0',
    '#4f7ef7',
    '#4ad4f7',
    '#5ce09e',
    '#c8ec5b',
    '#fae854',
    '#f79c42',
    '#d94b78',
  ],
};

// Cividis-inspired perceptually uniform palette for color-vision deficiency safety.
const CVD_HEX_STOPS: readonly string[] = [
  '#cbd5e1',
  '#1b2a4a',
  '#2c4f7c',
  '#4b6e8e',
  '#768989',
  '#a59e74',
  '#d6b656',
  '#fde725',
];

interface BandSpec {
  readonly minInclusive: number;
  readonly maxExclusive: number | null;
  readonly transparent: boolean;
  readonly labelMetric: string;
  readonly labelAviation: string;
}

const BAND_SPECS: Readonly<
  Record<
    SoaringLayer,
    {
      readonly titleMetric: string;
      readonly titleAviation: string;
      readonly bands: readonly BandSpec[];
    }
  >
> = {
  pfd: {
    titleMetric: 'PFD (km)',
    titleAviation: 'PFD (km)',
    bands: [
      { minInclusive: 0, maxExclusive: 80, transparent: true, labelMetric: '< 80', labelAviation: '< 80' },
      { minInclusive: 80, maxExclusive: 180, transparent: false, labelMetric: '80', labelAviation: '80' },
      { minInclusive: 180, maxExclusive: 300, transparent: false, labelMetric: '180', labelAviation: '180' },
      { minInclusive: 300, maxExclusive: 450, transparent: false, labelMetric: '300', labelAviation: '300' },
      { minInclusive: 450, maxExclusive: 600, transparent: false, labelMetric: '450', labelAviation: '450' },
      { minInclusive: 600, maxExclusive: 750, transparent: false, labelMetric: '600', labelAviation: '600' },
      { minInclusive: 750, maxExclusive: 900, transparent: false, labelMetric: '750', labelAviation: '750' },
      { minInclusive: 900, maxExclusive: null, transparent: false, labelMetric: '>= 900', labelAviation: '>= 900' },
    ],
  },
  wstar: {
    titleMetric: 'Thermals (m/s)',
    titleAviation: 'Thermals (kt)',
    bands: [
      { minInclusive: 0, maxExclusive: 0.5, transparent: true, labelMetric: '< 0.5', labelAviation: '< 1.0' },
      { minInclusive: 0.5, maxExclusive: 1.2, transparent: false, labelMetric: '0.5', labelAviation: '1.0' },
      { minInclusive: 1.2, maxExclusive: 1.8, transparent: false, labelMetric: '1.2', labelAviation: '2.3' },
      { minInclusive: 1.8, maxExclusive: 2.4, transparent: false, labelMetric: '1.8', labelAviation: '3.5' },
      { minInclusive: 2.4, maxExclusive: 3.0, transparent: false, labelMetric: '2.4', labelAviation: '4.7' },
      { minInclusive: 3.0, maxExclusive: 3.5, transparent: false, labelMetric: '3.0', labelAviation: '5.8' },
      { minInclusive: 3.5, maxExclusive: 4.0, transparent: false, labelMetric: '3.5', labelAviation: '6.8' },
      { minInclusive: 4.0, maxExclusive: null, transparent: false, labelMetric: '>= 4.0', labelAviation: '>= 7.8' },
    ],
  },
  hcrit: {
    titleMetric: 'Top (m MSL)',
    titleAviation: 'Top (ft MSL)',
    bands: [
      { minInclusive: 0, maxExclusive: 1400, transparent: true, labelMetric: '< 300 m AGL', labelAviation: '< 984 ft AGL' },
      { minInclusive: 0, maxExclusive: 1800, transparent: false, labelMetric: '1,400', labelAviation: '4.3k' },
      { minInclusive: 1800, maxExclusive: 2200, transparent: false, labelMetric: '1,800', labelAviation: '5.6k' },
      { minInclusive: 2200, maxExclusive: 2600, transparent: false, labelMetric: '2,200', labelAviation: '6.9k' },
      { minInclusive: 2600, maxExclusive: 3000, transparent: false, labelMetric: '2,600', labelAviation: '8.2k' },
      { minInclusive: 3000, maxExclusive: 3400, transparent: false, labelMetric: '3,000', labelAviation: '9.5k' },
      { minInclusive: 3400, maxExclusive: 3800, transparent: false, labelMetric: '3,400', labelAviation: '11.0k' },
      { minInclusive: 3800, maxExclusive: null, transparent: false, labelMetric: '>= 3,800', labelAviation: '>= 12.5k' },
    ],
  },
  xc: {
    titleMetric: 'XC speed (km/h)',
    titleAviation: 'XC speed (kt)',
    bands: [
      { minInclusive: 0, maxExclusive: 40, transparent: true, labelMetric: '< 40', labelAviation: '< 22' },
      { minInclusive: 40, maxExclusive: 65, transparent: false, labelMetric: '40', labelAviation: '22' },
      { minInclusive: 65, maxExclusive: 80, transparent: false, labelMetric: '65', labelAviation: '35' },
      { minInclusive: 80, maxExclusive: 95, transparent: false, labelMetric: '80', labelAviation: '44' },
      { minInclusive: 95, maxExclusive: 110, transparent: false, labelMetric: '95', labelAviation: '52' },
      { minInclusive: 110, maxExclusive: 125, transparent: false, labelMetric: '110', labelAviation: '60' },
      { minInclusive: 125, maxExclusive: 140, transparent: false, labelMetric: '125', labelAviation: '68' },
      { minInclusive: 140, maxExclusive: null, transparent: false, labelMetric: '>= 140', labelAviation: '>= 76' },
    ],
  },
};

function buildPalette(layer: SoaringLayer, mode: PaletteMode): LayerPalette {
  const spec = BAND_SPECS[layer];
  const hexStops =
    mode === 'cvd' ? CVD_HEX_STOPS : STANDARD_HEX_STOPS[layer];

  const bands: PaletteBand[] = spec.bands.map((band, index) => {
    const hex = hexStops[index];
    if (hex === undefined) {
      throw new Error(`Missing color stop ${index} for ${layer}/${mode}`);
    }
    return {
      index,
      minInclusive: band.minInclusive,
      maxExclusive: band.maxExclusive,
      hex,
      rgb: hexToRgb(hex),
      transparent: band.transparent,
      labelMetric: band.labelMetric,
      labelAviation: band.labelAviation,
    };
  });

  return {
    layer,
    mode,
    titleMetric: spec.titleMetric,
    titleAviation: spec.titleAviation,
    bands,
  };
}

export const LAYER_PALETTES: Readonly<
  Record<PaletteMode, Readonly<Record<SoaringLayer, LayerPalette>>>
> = {
  standard: {
    pfd: buildPalette('pfd', 'standard'),
    wstar: buildPalette('wstar', 'standard'),
    hcrit: buildPalette('hcrit', 'standard'),
    xc: buildPalette('xc', 'standard'),
  },
  cvd: {
    pfd: buildPalette('pfd', 'cvd'),
    wstar: buildPalette('wstar', 'cvd'),
    hcrit: buildPalette('hcrit', 'cvd'),
    xc: buildPalette('xc', 'cvd'),
  },
};

export function getLayerPalette(
  layer: SoaringLayer,
  mode: PaletteMode = 'standard',
): LayerPalette {
  return LAYER_PALETTES[mode][layer];
}

export interface BandLookupOptions {
  readonly aglM?: number;
  readonly mode?: PaletteMode;
}

/**
 * Returns the discrete SkySight-style iso-contour band for a physical value.
 * Honors exact EDD §3.2 transparent cutoffs (`< 80 km`, `< 0.5 m/s`,
 * `< 300 m AGL`, `< 40 km/h`).
 */
export function getBandForValue(
  layer: SoaringLayer,
  value: number,
  options: BandLookupOptions = {},
): PaletteBand {
  const palette = getLayerPalette(layer, options.mode ?? 'standard');
  const transparentBand = palette.bands[0]!;

  if (!Number.isFinite(value)) {
    return transparentBand;
  }

  if (layer === 'hcrit') {
    if (options.aglM === undefined || !Number.isFinite(options.aglM)) {
      throw new RangeError('aglM is required to look up hcrit palette band');
    }
    if (options.aglM < HCRIT_CUTOFF_AGL_M) {
      return transparentBand;
    }
    for (let i = 1; i < palette.bands.length; i++) {
      const band = palette.bands[i]!;
      if (band.maxExclusive === null || value < band.maxExclusive) {
        return band;
      }
    }
    return palette.bands[palette.bands.length - 1]!;
  }

  if (
    (layer === 'pfd' && value < PFD_CUTOFF_KM) ||
    (layer === 'wstar' && value < WSTAR_CUTOFF_MS) ||
    (layer === 'xc' && value < XC_CUTOFF_KMH)
  ) {
    return transparentBand;
  }

  for (let i = 1; i < palette.bands.length; i++) {
    const band = palette.bands[i]!;
    if (band.maxExclusive === null || value < band.maxExclusive) {
      return band;
    }
  }
  return palette.bands[palette.bands.length - 1]!;
}

export interface SampleRgbaOptions {
  readonly aglM?: number;
  readonly mode?: PaletteMode;
  readonly baseAlpha?: number;
  readonly zoomScale?: number;
}

/**
 * Computes an RGBA color for iso-contour canvas rendering with zoom-adaptive
 * anti-aliased transitions between discrete SkySight bands and strict
 * transparent cutouts below EDD §3.2 thresholds.
 */
export function sampleLayerRgba(
  layer: SoaringLayer,
  value: number,
  options: SampleRgbaOptions = {},
): RgbaColor {
  const mode = options.mode ?? 'standard';
  const baseAlpha = options.baseAlpha ?? 0.78;
  const zoomScale = options.zoomScale ?? 1;
  const palette = getLayerPalette(layer, mode);

  if (!Number.isFinite(value)) {
    return [0, 0, 0, 0];
  }

  const band = getBandForValue(layer, value, { aglM: options.aglM, mode });
  if (band.transparent) {
    return [0, 0, 0, 0];
  }

  const invZ = zoomScale > 1 ? 1 / zoomScale : 1;
  const idx = band.index;
  let blend = 0;

  if (band.maxExclusive !== null && idx < palette.bands.length - 1) {
    const lo = layer === 'hcrit' && idx === 1 ? 1400 : band.minInclusive;
    const span = band.maxExclusive - lo;
    const frac = span > 0 ? Math.max(0, Math.min(1, (value - lo) / span)) : 0;
    const edgeStart = 1 - 0.14 * invZ;
    if (frac > edgeStart) {
      const u = (frac - edgeStart) / (1 - edgeStart);
      blend = u * u * (3 - 2 * u);
    }
  }

  const c0 = palette.bands[idx]!.rgb;
  const c1 = palette.bands[Math.min(palette.bands.length - 1, idx + 1)]!.rgb;

  const r = Math.round(c0[0] + (c1[0] - c0[0]) * blend);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * blend);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * blend);
  const a = Math.round(Math.max(0, Math.min(1, baseAlpha)) * 255);
  return [r, g, b, a] as const;
}
