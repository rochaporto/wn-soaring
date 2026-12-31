import type { BasemapStyle } from '../../contracts/basemap';
import type { GeoBounds, ThemeMode } from '../../contracts/forecast';
import { gridCellToLatLng, latLngToGridUV } from '../../domain/geo';
import {
  ALPINE_LAKES,
  ALPINE_RANGES,
  ALPINE_VALLEYS,
  RELIEF_DOMAIN_BOUNDS,
  RELIEF_TILE_EXTENT,
  sampleAlpineSurface,
  type ReliefTileExtent,
} from './geography';

/** Default 5:4 bundled relief raster dimensions (80 px per z=7 tile across 5x4 tiles). */
export const DEFAULT_RELIEF_WIDTH = 400;
export const DEFAULT_RELIEF_HEIGHT = 320;

const MIN_RELIEF_DIM = 16;
const MAX_RELIEF_DIM = 2048;

const VALID_STYLES: ReadonlySet<string> = new Set<BasemapStyle>(['terrain', 'roads', 'satellite']);
const VALID_THEMES: ReadonlySet<string> = new Set<ThemeMode>(['light', 'dark']);

export interface ReliefGenerationOptions {
  readonly width?: number;
  readonly height?: number;
  readonly style?: BasemapStyle;
  readonly theme?: ThemeMode;
}

export interface AlpineReliefAsset {
  readonly width: number;
  readonly height: number;
  readonly bounds: GeoBounds;
  readonly tileExtent: ReliefTileExtent;
  readonly style: BasemapStyle;
  readonly theme: ThemeMode;
  readonly rgba: Uint8ClampedArray;
}

interface ReliefHeightfield {
  readonly width: number;
  readonly height: number;
  readonly elevationM: Float32Array;
  readonly lakeMask: Float32Array;
  readonly valleyMask: Float32Array;
}

type RgbTuple = readonly [number, number, number];

const heightfieldCache = new Map<string, ReliefHeightfield>();
const assetCache = new Map<string, AlpineReliefAsset>();

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): [number, number, number] {
  const k = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

function sampleRamp(stops: readonly { readonly at: number; readonly rgb: RgbTuple }[], value: number): [number, number, number] {
  if (value <= stops[0].at) {
    return [stops[0].rgb[0], stops[0].rgb[1], stops[0].rgb[2]];
  }
  for (let i = 1; i < stops.length; i++) {
    if (value <= stops[i].at) {
      const prev = stops[i - 1];
      const next = stops[i];
      const span = next.at - prev.at;
      const t = span > 0 ? (value - prev.at) / span : 0;
      return lerpRgb(prev.rgb, next.rgb, t);
    }
  }
  const last = stops[stops.length - 1].rgb;
  return [last[0], last[1], last[2]];
}

// Hypsometric palettes engineered for crisp contrast and clean multiply-blend compatibility in light mode.
const LIGHT_TERRAIN_RAMP = [
  { at: 120, rgb: [226, 234, 224] as const }, // Po Valley / Rhine Graben lowlands
  { at: 420, rgb: [232, 238, 228] as const }, // Swiss Plateau / foothills
  { at: 850, rgb: [224, 228, 217] as const }, // Mittelgebirge / Prealps
  { at: 1450, rgb: [215, 216, 210] as const }, // Mid-Alpine slopes
  { at: 2150, rgb: [225, 227, 229] as const }, // High Alpine rock ridges
  { at: 3200, rgb: [243, 246, 250] as const }, // Glaciated Alpine crests
] as const;

const DARK_TERRAIN_RAMP = [
  { at: 120, rgb: [24, 34, 48] as const },
  { at: 420, rgb: [30, 42, 56] as const },
  { at: 850, rgb: [38, 51, 66] as const },
  { at: 1450, rgb: [49, 63, 80] as const },
  { at: 2150, rgb: [64, 80, 98] as const },
  { at: 3200, rgb: [92, 108, 128] as const },
] as const;

const LIGHT_ROADS_RAMP = [
  { at: 120, rgb: [237, 240, 242] as const },
  { at: 500, rgb: [240, 242, 244] as const },
  { at: 1200, rgb: [232, 235, 238] as const },
  { at: 2200, rgb: [224, 229, 234] as const },
  { at: 3200, rgb: [242, 245, 248] as const },
] as const;

const DARK_ROADS_RAMP = [
  { at: 120, rgb: [20, 28, 40] as const },
  { at: 500, rgb: [26, 36, 50] as const },
  { at: 1200, rgb: [34, 45, 60] as const },
  { at: 2200, rgb: [44, 58, 74] as const },
  { at: 3200, rgb: [66, 80, 98] as const },
] as const;

const SATELLITE_RAMP = [
  { at: 120, rgb: [48, 74, 56] as const },
  { at: 450, rgb: [56, 84, 62] as const },
  { at: 950, rgb: [66, 88, 66] as const },
  { at: 1550, rgb: [94, 102, 92] as const },
  { at: 2200, rgb: [132, 138, 136] as const },
  { at: 3200, rgb: [216, 224, 232] as const },
] as const;

function validateDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height)) {
    throw new RangeError(`Relief dimensions must be integers, got ${String(width)}x${String(height)}`);
  }
  if (width < MIN_RELIEF_DIM || width > MAX_RELIEF_DIM || height < MIN_RELIEF_DIM || height > MAX_RELIEF_DIM) {
    throw new RangeError(
      `Relief dimensions must be within ${MIN_RELIEF_DIM}..${MAX_RELIEF_DIM}, got ${width}x${height}`,
    );
  }
}

function validateStyleAndTheme(style: BasemapStyle, theme: ThemeMode): void {
  if (!VALID_STYLES.has(style)) {
    throw new RangeError(`Invalid basemap style: "${String(style)}"`);
  }
  if (!VALID_THEMES.has(theme)) {
    throw new RangeError(`Invalid theme mode: "${String(theme)}"`);
  }
}

function getHeightfield(width: number, height: number): ReliefHeightfield {
  const key = `${width}x${height}`;
  const cached = heightfieldCache.get(key);
  if (cached) return cached;

  const total = width * height;
  const elevationM = new Float32Array(total);
  const lakeMask = new Float32Array(total);
  const valleyMask = new Float32Array(total);

  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const idx = row * width + col;
      const { lat, lng } = gridCellToLatLng(col, row, width, height, RELIEF_DOMAIN_BOUNDS);
      const sample = sampleAlpineSurface(lat, lng);
      elevationM[idx] = sample.elevationM;
      lakeMask[idx] = sample.lakeMask;
      valleyMask[idx] = sample.valleyMask;
    }
  }

  const field: ReliefHeightfield = { width, height, elevationM, lakeMask, valleyMask };
  heightfieldCache.set(key, field);
  return field;
}

/**
 * Generates a fresh deterministic offline Alpine shaded-relief RGBA raster covering
 * EPSG:3857 z=7 tiles 65..69 x 43..46 with zero network calls and zero Math.random usage.
 */
export function generateAlpineReliefAsset(options: ReliefGenerationOptions = {}): AlpineReliefAsset {
  const width = options.width ?? DEFAULT_RELIEF_WIDTH;
  const height = options.height ?? DEFAULT_RELIEF_HEIGHT;
  const style = options.style ?? 'terrain';
  const theme = options.theme ?? 'light';

  validateDimensions(width, height);
  validateStyleAndTheme(style, theme);

  const hf = getHeightfield(width, height);
  const rgba = new Uint8ClampedArray(width * height * 4);

  const isDark = theme === 'dark';
  const isSat = style === 'satellite';
  const ramp = isSat
    ? SATELLITE_RAMP
    : style === 'roads'
      ? isDark
        ? DARK_ROADS_RAMP
        : LIGHT_ROADS_RAMP
      : isDark
        ? DARK_TERRAIN_RAMP
        : LIGHT_TERRAIN_RAMP;

  const lakeColor: RgbTuple = isSat
    ? isDark
      ? [20, 44, 72]
      : [28, 62, 98]
    : isDark
      ? [20, 48, 78]
      : [176, 208, 234];

  const shorelineColor: RgbTuple = isSat
    ? [46, 82, 114]
    : isDark
      ? [38, 74, 108]
      : [134, 174, 208];

  // Classic Swiss cartographic NW illumination (azimuth 315 deg, altitude 45 deg)
  const lx = -0.5;
  const ly = -0.5;
  const lz = 0.70710678;
  const zExaggeration = style === 'roads' ? 0.0022 : 0.0038;
  const shadeStrength = isSat ? 0.34 : style === 'roads' ? 0.18 : isDark ? 0.36 : 0.28;
  const satDarkDim = isSat && isDark ? 0.8 : 1.0;

  for (let row = 0; row < height; row++) {
    const rowPrev = row > 0 ? row - 1 : 0;
    const rowNext = row < height - 1 ? row + 1 : height - 1;
    const rowOffset = row * width;

    for (let col = 0; col < width; col++) {
      const colPrev = col > 0 ? col - 1 : 0;
      const colNext = col < width - 1 ? col + 1 : width - 1;
      const idx = rowOffset + col;

      const elev = hf.elevationM[idx];
      const dzdx = (hf.elevationM[rowOffset + colNext] - hf.elevationM[rowOffset + colPrev]) * 0.5 * zExaggeration;
      const dzdy = (hf.elevationM[rowNext * width + col] - hf.elevationM[rowPrev * width + col]) * 0.5 * zExaggeration;

      // Surface normal (-dzdx, -dzdy, 1) normalized
      const invLen = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      const dot = (-dzdx * lx - dzdy * ly + lz) * invLen;
      const shadeDelta = (dot - lz) * shadeStrength;

      const base = sampleRamp(ramp, elev);
      let r = base[0] * (1 + shadeDelta) * satDarkDim;
      let g = base[1] * (1 + shadeDelta) * satDarkDim;
      let b = base[2] * (1 + shadeDelta) * satDarkDim;

      // Subtle valley brightness/coolness cue
      const valley = hf.valleyMask[idx];
      if (valley > 0.05 && !isSat) {
        const vMix = valley * (isDark ? 0.08 : 0.06);
        if (isDark) {
          r *= 1 - vMix;
          g *= 1 - vMix * 0.6;
        } else {
          r = r * (1 - vMix) + 236 * vMix;
          g = g * (1 - vMix) + 242 * vMix;
          b = b * (1 - vMix) + 234 * vMix;
        }
      }

      // Crisp super-Gaussian lake water fill and shoreline definition
      const lake = hf.lakeMask[idx];
      if (lake > 0.24) {
        const fillAlpha = clamp01((lake - 0.34) / 0.28);
        const shoreAlpha = lake < 0.56 ? clamp01(1 - Math.abs(lake - 0.38) / 0.16) * 0.65 : 0;
        if (shoreAlpha > 0) {
          r = r * (1 - shoreAlpha) + shorelineColor[0] * shoreAlpha;
          g = g * (1 - shoreAlpha) + shorelineColor[1] * shoreAlpha;
          b = b * (1 - shoreAlpha) + shorelineColor[2] * shoreAlpha;
        }
        if (fillAlpha > 0) {
          r = r * (1 - fillAlpha) + lakeColor[0] * fillAlpha;
          g = g * (1 - fillAlpha) + lakeColor[1] * fillAlpha;
          b = b * (1 - fillAlpha) + lakeColor[2] * fillAlpha;
        }
      }

      const px = idx * 4;
      rgba[px] = clampByte(r);
      rgba[px + 1] = clampByte(g);
      rgba[px + 2] = clampByte(b);
      rgba[px + 3] = 255;
    }
  }

  return Object.freeze({
    width,
    height,
    bounds: RELIEF_DOMAIN_BOUNDS,
    tileExtent: RELIEF_TILE_EXTENT,
    style,
    theme,
    rgba,
  });
}

/**
 * Returns a cached offline Alpine relief asset for the requested style, theme, and dimensions.
 * Never performs network I/O.
 */
export function getAlpineReliefAsset(options: ReliefGenerationOptions = {}): AlpineReliefAsset {
  const width = options.width ?? DEFAULT_RELIEF_WIDTH;
  const height = options.height ?? DEFAULT_RELIEF_HEIGHT;
  const style = options.style ?? 'terrain';
  const theme = options.theme ?? 'light';

  validateDimensions(width, height);
  validateStyleAndTheme(style, theme);

  const key = `${style}:${theme}:${width}x${height}`;
  const cached = assetCache.get(key);
  if (cached) return cached;

  const built = generateAlpineReliefAsset({ width, height, style, theme });
  assetCache.set(key, built);
  return built;
}

/**
 * Builds a pure self-contained SVG data URI representing the Alpine relief domain
 * (5:4 aspect ratio matching z=7 tiles 65..69 x 43..46) with zero external URLs or scripts.
 */
export function createAlpineReliefSvgDataUri(
  options: { readonly style?: BasemapStyle; readonly theme?: ThemeMode } = {},
): string {
  const style = options.style ?? 'terrain';
  const theme = options.theme ?? 'light';
  validateStyleAndTheme(style, theme);

  const w = 500;
  const h = 400;
  const dark = theme === 'dark';
  const sat = style === 'satellite';

  const bg = sat ? (dark ? '#1e3226' : '#2f4c39') : dark ? '#1a2534' : '#e7ede4';
  const alpineStroke = sat ? 'rgba(218,226,234,0.45)' : dark ? 'rgba(128,150,174,0.34)' : 'rgba(164,168,162,0.42)';
  const mittelStroke = sat ? 'rgba(150,170,146,0.35)' : dark ? 'rgba(92,114,136,0.28)' : 'rgba(176,184,170,0.36)';
  const valleyStroke = dark ? 'rgba(18,28,42,0.45)' : 'rgba(234,242,232,0.65)';
  const lakeFill = sat ? (dark ? '#162f4e' : '#1d4066') : dark ? '#173656' : '#adcde8';
  const lakeStroke = dark ? '#2a5580' : '#7ea9cc';

  const toXY = (lat: number, lng: number): [string, string] => {
    const uv = latLngToGridUV(lat, lng, RELIEF_DOMAIN_BOUNDS);
    return [(uv.u * w).toFixed(1), (uv.v * h).toFixed(1)];
  };

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">`,
    `<rect width="${w}" height="${h}" fill="${bg}"/>`,
  ];

  for (const r of ALPINE_RANGES) {
    const [x1, y1] = toXY(r.lat1, r.lng1);
    const [x2, y2] = toXY(r.lat2, r.lng2);
    const sw = Math.round(r.halfWidth * 115);
    const stroke = r.category === 'alpine' ? alpineStroke : mittelStroke;
    parts.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round"/>`,
    );
  }

  for (const v of ALPINE_VALLEYS) {
    const [x1, y1] = toXY(v.lat1, v.lng1);
    const [x2, y2] = toXY(v.lat2, v.lng2);
    const sw = Math.max(6, Math.round(v.halfWidth * 70));
    parts.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${valleyStroke}" stroke-width="${sw}" stroke-linecap="round"/>`,
    );
  }

  for (const lake of ALPINE_LAKES) {
    if (lake.kind === 'ellipse') {
      const [cx, cy] = toXY(lake.centerLat, lake.centerLng);
      const uvEdgeX = latLngToGridUV(lake.centerLat, lake.centerLng + lake.radiusLng, RELIEF_DOMAIN_BOUNDS);
      const uvCenter = latLngToGridUV(lake.centerLat, lake.centerLng, RELIEF_DOMAIN_BOUNDS);
      const uvEdgeY = latLngToGridUV(lake.centerLat + lake.radiusLat, lake.centerLng, RELIEF_DOMAIN_BOUNDS);
      const rx = Math.max(2, Math.abs(uvEdgeX.u - uvCenter.u) * w).toFixed(1);
      const ry = Math.max(2, Math.abs(uvEdgeY.v - uvCenter.v) * h).toFixed(1);
      parts.push(
        `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${lakeFill}" stroke="${lakeStroke}" stroke-width="0.9"/>`,
      );
    } else {
      const [x1, y1] = toXY(lake.lat1, lake.lng1);
      const [x2, y2] = toXY(lake.lat2, lake.lng2);
      const sw = Math.max(3, Math.round(lake.halfWidth * 68));
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${lakeFill}" stroke-width="${sw}" stroke-linecap="round"/>`,
      );
    }
  }

  parts.push('</svg>');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(parts.join(''))}`;
}
