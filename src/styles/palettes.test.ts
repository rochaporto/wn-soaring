import { describe, expect, it } from 'vitest';
import type { EnsembleStat, SoaringLayer, ThemeMode } from '../contracts/forecast';
import { decodeLayerValue, SOARING_LAYERS } from '../domain/layers';
import {
  contrastRatio,
  getLayerLut,
  getLayerPalette,
  getLegendStops,
  hexToRgb,
  lookupByteRgba,
  rampKindForStat,
  relativeLuminance,
  sampleIsoContourRgba,
  type RgbTuple,
} from './palettes';

interface NodeFsLike {
  readFileSync(path: string | URL, encoding: 'utf8'): string;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function loadTokensCss(): string {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  if (!proc || !fs || !path) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule("node:fs")');
  }
  return fs.readFileSync(path.resolve(proc.cwd(), 'src/styles/tokens.css'), 'utf8');
}

const tokensCss = loadTokensCss();

const WCAG_AA_NORMAL_TEXT = 4.5;

function parseCssCustomProps(css: string, selectorRegex: RegExp): Record<string, string> {
  const match = css.match(selectorRegex);
  if (!match || !match[1]) {
    throw new Error(`Could not locate CSS block matching ${selectorRegex.source}`);
  }
  const props: Record<string, string> = {};
  const declRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m: RegExpExecArray | null = declRe.exec(match[1]);
  while (m !== null) {
    props[m[1]] = m[2].trim();
    m = declRe.exec(match[1]);
  }
  return props;
}

function parseColorOnBackdrop(value: string, backdrop?: RgbTuple): RgbTuple {
  if (value.startsWith('#')) {
    return hexToRgb(value);
  }
  const rgbaMatch = value.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/i);
  if (rgbaMatch) {
    if (!backdrop) {
      throw new Error(`Backdrop required to composite translucent color ${value}`);
    }
    const r = Number(rgbaMatch[1]);
    const g = Number(rgbaMatch[2]);
    const b = Number(rgbaMatch[3]);
    const a = Number(rgbaMatch[4]);
    return [
      r * a + backdrop[0] * (1 - a),
      g * a + backdrop[1] * (1 - a),
      b * a + backdrop[2] * (1 - a),
    ];
  }
  throw new Error(`Unsupported color token format: ${value}`);
}

describe('tokens.css — Light/Dark WCAG AA tokens & responsive layout rules', () => {
  const rootTokens = parseCssCustomProps(tokensCss, /:root\s*\{([^}]+)\}/);
  const lightTokens = parseCssCustomProps(tokensCss, /:root,\s*\n?\[data-theme="light"\]\s*\{([^}]+)\}/);
  const darkTokens = parseCssCustomProps(tokensCss, /\[data-theme="dark"\]\s*\{([^}]+)\}/);

  it('declares required structural, z-index, and layout tokens plus responsive breakpoints', () => {
    for (const key of [
      '--header-height',
      '--dock-height',
      '--dock-width',
      '--rail-width',
      '--legend-width',
      '--z-basemap-fallback',
      '--z-basemap-tiles',
      '--z-overlay-canvas',
      '--z-interaction-canvas',
      '--z-map-float',
      '--z-scrubber',
      '--z-attribution',
      '--z-map-controls',
      '--z-rail',
      '--z-inspector',
      '--z-popover',
      '--z-banner',
      '--z-header',
      '--z-toast',
    ]) {
      expect(rootTokens[key], `Missing root token ${key}`).toBeDefined();
    }

    // Focus-visible accessibility ring
    expect(tokensCss).toMatch(/:focus-visible\s*\{[^}]*box-shadow:\s*var\(--focus-ring\)/);

    // Responsive media queries covering 1280x800, 1920x1080, <= 1024px, <= 720px
    expect(tokensCss).toMatch(/@media\s*\(max-height:\s*820px\)/);
    expect(tokensCss).toMatch(/@media\s*\(min-width:\s*1600px\)/);
    expect(tokensCss).toMatch(/@media\s*\(max-width:\s*1024px\)/);
    expect(tokensCss).toMatch(/@media\s*\(max-width:\s*720px\)/);
  });

  it('maintains identical theme token keys across Light and Dark themes', () => {
    const lightKeys = Object.keys(lightTokens).sort();
    const darkKeys = Object.keys(darkTokens).sort();
    expect(darkKeys).toEqual(lightKeys);

    for (const prefix of ['--bg-', '--surface-', '--fg-', '--border-', '--accent-', '--warn-']) {
      expect(lightKeys.some((k) => k.startsWith(prefix)), `Missing light prefix ${prefix}`).toBe(true);
      expect(darkKeys.some((k) => k.startsWith(prefix)), `Missing dark prefix ${prefix}`).toBe(true);
    }
  });

  it.each<[ThemeMode, Record<string, string>]>([
    ['light', lightTokens],
    ['dark', darkTokens],
  ])('satisfies WCAG AA contrast (>= 4.5:1) for all %s theme text/surface pairs', (_theme, tokens) => {
    const cardRgb = hexToRgb(tokens['--surface-card']);
    const subtleRgb = hexToRgb(tokens['--surface-subtle']);

    const pairs: ReadonlyArray<readonly [string, RgbTuple, RgbTuple]> = [
      ['fg-primary on bg-canvas', hexToRgb(tokens['--fg-primary']), hexToRgb(tokens['--bg-canvas'])],
      ['fg-primary on surface-card', hexToRgb(tokens['--fg-primary']), cardRgb],
      ['fg-primary on surface-subtle', hexToRgb(tokens['--fg-primary']), subtleRgb],
      ['fg-primary on surface-hover', hexToRgb(tokens['--fg-primary']), hexToRgb(tokens['--surface-hover'])],
      ['fg-muted on bg-canvas', hexToRgb(tokens['--fg-muted']), hexToRgb(tokens['--bg-canvas'])],
      ['fg-muted on surface-card', hexToRgb(tokens['--fg-muted']), cardRgb],
      ['fg-muted on surface-subtle', hexToRgb(tokens['--fg-muted']), subtleRgb],
      ['fg-muted on surface-hover', hexToRgb(tokens['--fg-muted']), hexToRgb(tokens['--surface-hover'])],
      ['accent-fg on accent-primary', hexToRgb(tokens['--accent-fg']), hexToRgb(tokens['--accent-primary'])],
      ['accent-fg on accent-hover', hexToRgb(tokens['--accent-fg']), hexToRgb(tokens['--accent-hover'])],
      ['accent-primary on surface-card', hexToRgb(tokens['--accent-primary']), cardRgb],
      ['accent-primary on surface-subtle', hexToRgb(tokens['--accent-primary']), subtleRgb],
      [
        'accent-primary on accent-soft over surface-card',
        hexToRgb(tokens['--accent-primary']),
        parseColorOnBackdrop(tokens['--accent-soft'], cardRgb),
      ],
      [
        'accent-primary on accent-soft over surface-subtle',
        hexToRgb(tokens['--accent-primary']),
        parseColorOnBackdrop(tokens['--accent-soft'], subtleRgb),
      ],
      ['warn-fg on warn-bg', hexToRgb(tokens['--warn-fg']), parseColorOnBackdrop(tokens['--warn-bg'], cardRgb)],
      ['warn-fg on surface-card', hexToRgb(tokens['--warn-fg']), cardRgb],
      ['warn-fg on surface-subtle', hexToRgb(tokens['--warn-fg']), subtleRgb],
      [
        'success-fg on success-bg',
        hexToRgb(tokens['--success-fg']),
        parseColorOnBackdrop(tokens['--success-bg'], cardRgb),
      ],
      ['success-fg on surface-card', hexToRgb(tokens['--success-fg']), cardRgb],
      ['success-fg on surface-subtle', hexToRgb(tokens['--success-fg']), subtleRgb],
      [
        'danger-fg on danger-bg',
        hexToRgb(tokens['--danger-fg']),
        parseColorOnBackdrop(tokens['--danger-bg'], cardRgb),
      ],
      ['danger-fg on surface-card', hexToRgb(tokens['--danger-fg']), cardRgb],
      ['danger-fg on surface-subtle', hexToRgb(tokens['--danger-fg']), subtleRgb],
      ['fg-harness on bg-harness', hexToRgb(tokens['--fg-harness']), hexToRgb(tokens['--bg-harness'])],
      ['fg-harness-muted on bg-harness', hexToRgb(tokens['--fg-harness-muted']), hexToRgb(tokens['--bg-harness'])],
      ['fg-toast on bg-toast', hexToRgb(tokens['--fg-toast']), hexToRgb(tokens['--bg-toast'])],
    ];

    for (const [label, fg, bg] of pairs) {
      const ratio = contrastRatio(fg, bg);
      expect(ratio, `${label} contrast ${ratio.toFixed(2)} < ${WCAG_AA_NORMAL_TEXT}`).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_TEXT,
      );
    }
  });
});

describe('WCAG color math helpers', () => {
  it('computes exact WCAG 2.1 luminance and contrast reference pairs', () => {
    expect(relativeLuminance([0, 0, 0])).toBeCloseTo(0, 6);
    expect(relativeLuminance([255, 255, 255])).toBeCloseTo(1, 6);
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrastRatio([15, 23, 42], [15, 23, 42])).toBeCloseTo(1, 6);
    expect(contrastRatio(hexToRgb('#767676'), hexToRgb('#ffffff'))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(hexToRgb('#777777'), hexToRgb('#ffffff'))).toBeLessThan(4.5);
  });

  it('rejects malformed hex colors and out-of-range RGB channels', () => {
    expect(() => hexToRgb('#fff')).toThrow(RangeError);
    expect(() => hexToRgb('#zzzzzz')).toThrow(RangeError);
    expect(() => hexToRgb('12345')).toThrow(RangeError);
    expect(() => relativeLuminance([-1, 0, 0])).toThrow(RangeError);
    expect(() => relativeLuminance([0, 256, 0])).toThrow(RangeError);
    expect(() => relativeLuminance([0, 0, Number.NaN])).toThrow(RangeError);
  });
});

describe('palettes.ts — 256-entry LUTs and transparent cutoffs', () => {
  const cutoffTable: ReadonlyArray<readonly [SoaringLayer, EnsembleStat, number]> = [
    ['wstar', 'p50', 10],
    ['wstar', 'p10', 10],
    ['wstar', 'p90', 10],
    ['wstar', 'spread', 5],
    ['pfd', 'p50', 16],
    ['pfd', 'p10', 16],
    ['pfd', 'p90', 16],
    ['pfd', 'spread', 8],
    ['hcrit', 'p50', 12],
    ['hcrit', 'p10', 12],
    ['hcrit', 'p90', 12],
    ['hcrit', 'spread', 6],
    ['xc', 'p50', 40],
    ['xc', 'p10', 40],
    ['xc', 'p90', 40],
    ['xc', 'spread', 10],
  ];

  it.each(cutoffTable)(
    'sets alpha === 0 strictly below cutoff byte (%s, %s, cutoff=%i) in standard and CVD LUTs',
    (layer, stat, cutoffByte) => {
      for (const cvd of [false, true]) {
        const palette = getLayerPalette(layer, { stat, cvd });
        const lut = getLayerLut(layer, { stat, cvd });

        expect(lut).toBeInstanceOf(Uint8ClampedArray);
        expect(lut.length).toBe(256 * 4);
        expect(palette.lut).toBe(lut);
        expect(palette.cutoffByte).toBe(cutoffByte);

        for (let b = 0; b < cutoffByte; b += 1) {
          const offset = b * 4;
          expect(lut[offset + 3], `${layer}/${stat}/cvd=${String(cvd)} byte ${b} alpha`).toBe(0);
          expect(lookupByteRgba(layer, b, { stat, cvd })).toEqual([0, 0, 0, 0]);
        }

        for (let b = cutoffByte; b <= 255; b += 1) {
          const offset = b * 4;
          expect(lut[offset + 3], `${layer}/${stat}/cvd=${String(cvd)} byte ${b} alpha`).toBe(255);
          const rgba = lookupByteRgba(layer, b, { stat, cvd });
          expect(rgba[3]).toBe(255);
          expect(rgba).toEqual([lut[offset], lut[offset + 1], lut[offset + 2], 255]);
        }
      }
    },
  );

  it('applies terrain-relative AGL < 300 m transparent cutoff for hcrit deterministic/percentile lookups only', () => {
    // At hsurf = 1700 m: byte 79 = 1975 m MSL (275 m AGL < 300 -> transparent), byte 80 = 2000 m MSL (300 m AGL -> opaque)
    for (const cvd of [false, true]) {
      expect(lookupByteRgba('hcrit', 79, { stat: 'p50', cvd, hsurfM: 1700 })).toEqual([0, 0, 0, 0]);
      expect(lookupByteRgba('hcrit', 80, { stat: 'p50', cvd, hsurfM: 1700 })[3]).toBe(255);

      // Spread ignores hsurfM (uses spreadCutoff = 150 m -> byte 6)
      expect(lookupByteRgba('hcrit', 5, { stat: 'spread', cvd, hsurfM: 1700 })).toEqual([0, 0, 0, 0]);
      expect(lookupByteRgba('hcrit', 6, { stat: 'spread', cvd, hsurfM: 1700 })[3]).toBe(255);
    }
  });

  it('enforces transparent cutoff and smooth iso-contour sampling in sampleIsoContourRgba', () => {
    // Below cutoff fractional values must still be strictly transparent
    expect(sampleIsoContourRgba('wstar', 9.99, { stat: 'p50', cvd: false })[3]).toBe(0);
    expect(sampleIsoContourRgba('pfd', 15.99, { stat: 'p50', cvd: true })[3]).toBe(0);
    expect(sampleIsoContourRgba('xc', 39.99, { stat: 'p50', cvd: false })[3]).toBe(0);
    expect(sampleIsoContourRgba('wstar', 4.99, { stat: 'spread', cvd: false })[3]).toBe(0);
    expect(sampleIsoContourRgba('hcrit', 79.5, { stat: 'p50', hsurfM: 1700 })[3]).toBe(0);

    // Above cutoff respects opacity scaling
    const full = sampleIsoContourRgba('pfd', 120, { stat: 'p50', opacity: 1 });
    const half = sampleIsoContourRgba('pfd', 120, { stat: 'p50', opacity: 0.5 });
    expect(full[3]).toBe(255);
    expect(half[3]).toBe(128);
    expect(full.slice(0, 3)).toEqual(half.slice(0, 3));

    // Zoom-adaptive crisp edge: band 1 of pfd is bytes 16..35 (span 20), 90% = 34.0
    // At zoomScale = 1, edgeStart = 0.86 so 34.0 blends toward band 2; at zoomScale = 3, edgeStart = 0.953 so 34.0 stays pure band 1
    const stops = getLegendStops('pfd', { stat: 'p50', cvd: false });
    const blended = sampleIsoContourRgba('pfd', 34.0, { stat: 'p50', cvd: false, zoomScale: 1 });
    const crisp = sampleIsoContourRgba('pfd', 34.0, { stat: 'p50', cvd: false, zoomScale: 3 });
    expect(crisp).toEqual(stops[1].rgba);
    expect(blended).not.toEqual(stops[1].rgba);
    expect(blended).not.toEqual(stops[2].rgba);

    // Top open-ended band saturates cleanly at stops[7]
    expect(sampleIsoContourRgba('pfd', 255, { stat: 'p50', cvd: false })).toEqual(stops[7].rgba);
  });

  it('shares cached LUT instances across p10, p50, and p90 while isolating spread', () => {
    expect(rampKindForStat('p10')).toBe('value');
    expect(rampKindForStat('p50')).toBe('value');
    expect(rampKindForStat('p90')).toBe('value');
    expect(rampKindForStat('spread')).toBe('spread');

    for (const layer of SOARING_LAYERS) {
      const p10 = getLayerLut(layer, { stat: 'p10' });
      const p50 = getLayerLut(layer, { stat: 'p50' });
      const p90 = getLayerLut(layer, { stat: 'p90' });
      const spread = getLayerLut(layer, { stat: 'spread' });
      expect(p10).toBe(p50);
      expect(p90).toBe(p50);
      expect(spread).not.toBe(p50);
    }
  });

  it('rejects out-of-range or non-finite lookup inputs with RangeError', () => {
    expect(() => lookupByteRgba('wstar', -1)).toThrow(RangeError);
    expect(() => lookupByteRgba('wstar', 256)).toThrow(RangeError);
    expect(() => lookupByteRgba('wstar', 10.5)).toThrow(RangeError);
    expect(() => lookupByteRgba('wstar', Number.NaN)).toThrow(RangeError);
    expect(() => sampleIsoContourRgba('pfd', Number.NaN)).toThrow(RangeError);
    expect(() => sampleIsoContourRgba('pfd', 20, { zoomScale: 0 })).toThrow(RangeError);
    expect(() => sampleIsoContourRgba('pfd', 20, { opacity: 1.2 })).toThrow(RangeError);
    expect(() => sampleIsoContourRgba('pfd', 20, { opacity: -0.1 })).toThrow(RangeError);
    expect(() => sampleIsoContourRgba('hcrit', 100, { hsurfM: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });
});

describe('palettes.ts — monotonic band stops, CVD distinction, and spread uncertainty ramp', () => {
  it('enforces strictly monotonic band stops aligned with domain quantization for every layer and stat', () => {
    for (const layer of SOARING_LAYERS) {
      for (const stat of ['p50', 'spread'] as const) {
        for (const cvd of [false, true]) {
          const palette = getLayerPalette(layer, { stat, cvd });
          const ascStops = getLegendStops(layer, { stat, cvd, order: 'asc' });
          const descStops = getLegendStops(layer, { stat, cvd, order: 'desc' });

          expect(ascStops).toEqual(palette.stops);
          expect(descStops).toEqual([...ascStops].reverse());
          expect(ascStops.length).toBe(8);

          // Stop 0 is the transparent cutoff stop
          expect(ascStops[0].isCutoff).toBe(true);
          expect(ascStops[0].minByte).toBe(0);
          expect(ascStops[0].maxByte).toBe(palette.cutoffByte - 1);
          expect(ascStops[0].minValue).toBe(0);
          expect(ascStops[0].rgba[3]).toBe(0);

          for (let i = 1; i < ascStops.length; i += 1) {
            const prev = ascStops[i - 1];
            const curr = ascStops[i];

            expect(curr.isCutoff).toBe(false);
            expect(curr.index).toBe(i);
            expect(curr.minByte).toBe(prev.maxByte + 1);
            expect(curr.minByte).toBeGreaterThan(prev.minByte);
            expect(curr.maxByte).toBeGreaterThanOrEqual(curr.minByte);
            expect(curr.minValue).toBeGreaterThan(prev.minValue);
            expect(curr.minValue).toBe(decodeLayerValue(layer, curr.minByte, stat));
            expect(curr.rgba[3]).toBe(255);
            expect(curr.label.length).toBeGreaterThan(0);
            expect(curr.aviationLabel.length).toBeGreaterThan(0);

            // LUT endpoints for this band match the stop RGBA exactly
            expect(lookupByteRgba(layer, curr.minByte, { stat, cvd })).toEqual(curr.rgba);
            expect(lookupByteRgba(layer, curr.maxByte, { stat, cvd })).toEqual(curr.rgba);
          }

          const last = ascStops[ascStops.length - 1];
          expect(last.maxByte).toBe(255);
          expect(last.maxValue).toBeNull();
        }
      }
    }
  });

  it('guarantees standard and CVD-safe ramps are completely distinct across all layers and stats', () => {
    for (const layer of SOARING_LAYERS) {
      for (const stat of ['p50', 'spread'] as const) {
        const stdStops = getLegendStops(layer, { stat, cvd: false }).slice(1);
        const cvdStops = getLegendStops(layer, { stat, cvd: true }).slice(1);

        const stdHexSet = new Set(stdStops.map((s) => s.hex.toLowerCase()));
        for (const stop of cvdStops) {
          expect(
            stdHexSet.has(stop.hex.toLowerCase()),
            `Overlap between standard and CVD stop ${stop.hex} on ${layer}/${stat}`,
          ).toBe(false);
        }

        // Verify CVD active stops are strictly monotonic in luminance for color-vision safety
        const luminances = cvdStops.map((s) => relativeLuminance([s.rgba[0], s.rgba[1], s.rgba[2]]));
        const strictlyIncreasing = luminances.every((l, i) => i === 0 || l > luminances[i - 1]);
        const strictlyDecreasing = luminances.every((l, i) => i === 0 || l < luminances[i - 1]);
        expect(strictlyIncreasing || strictlyDecreasing, `CVD luminance not monotonic for ${layer}/${stat}`).toBe(true);
      }
    }
  });

  it('returns a dedicated uncertainty ramp for stat === "spread" distinct from deterministic/percentile ramps', () => {
    for (const layer of SOARING_LAYERS) {
      for (const cvd of [false, true]) {
        const valueStops = getLegendStops(layer, { stat: 'p50', cvd }).slice(1);
        const spreadStops = getLegendStops(layer, { stat: 'spread', cvd }).slice(1);

        const valueHexSet = new Set(valueStops.map((s) => s.hex.toLowerCase()));
        for (const stop of spreadStops) {
          expect(
            valueHexSet.has(stop.hex.toLowerCase()),
            `Spread ramp color ${stop.hex} collided with value ramp on ${layer} (cvd=${String(cvd)})`,
          ).toBe(false);
        }

        // Cutoff bytes and value ranges also differ for spread vs deterministic
        expect(getLayerPalette(layer, { stat: 'spread', cvd }).cutoffByte).not.toBe(
          getLayerPalette(layer, { stat: 'p50', cvd }).cutoffByte,
        );
      }
    }
  });
});
