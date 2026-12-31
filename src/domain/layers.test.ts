import { describe, expect, it } from 'vitest';
import type { EnsembleStat, SoaringLayer } from '../contracts/forecast';
import {
  computeAglM,
  decodeLayerValue,
  encodeLayerValue,
  HIGH_SPREAD_HCRIT_M,
  HIGH_SPREAD_PFD_KM,
  isBelowCutoff,
  isByteBelowCutoff,
  isHighHcritSpread,
  isHighPfdSpread,
  isHighSpread,
} from './layers';

describe('decodeLayerValue and encodeLayerValue', () => {
  it.each<[SoaringLayer, EnsembleStat, number, number]>([
    ['wstar', 'p50', 0, 0],
    ['wstar', 'p50', 3, 0.15],
    ['wstar', 'p50', 9, 0.45],
    ['wstar', 'p50', 10, 0.5],
    ['wstar', 'p50', 255, 12.75],
    ['wstar', 'spread', 4, 0.2],
    ['wstar', 'spread', 5, 0.25],
    ['pfd', 'p50', 0, 0],
    ['pfd', 'p50', 15, 75],
    ['pfd', 'p50', 16, 80],
    ['pfd', 'p50', 255, 1275],
    ['pfd', 'spread', 7, 35],
    ['pfd', 'spread', 8, 40],
    ['hcrit', 'p50', 0, 0],
    ['hcrit', 'p50', 12, 300],
    ['hcrit', 'p50', 137, 3425],
    ['hcrit', 'p50', 255, 6375],
    ['hcrit', 'spread', 5, 125],
    ['hcrit', 'spread', 6, 150],
    ['xc', 'p50', 0, 0],
    ['xc', 'p50', 39, 39],
    ['xc', 'p50', 40, 40],
    ['xc', 'p50', 255, 255],
    ['xc', 'spread', 9, 9],
    ['xc', 'spread', 10, 10],
  ])('decodes and re-encodes %s (%s) byte %i -> %d', (layer, stat, byte, expected) => {
    const decoded = decodeLayerValue(layer, byte, stat);
    expect(decoded).toBe(expected);
    expect(encodeLayerValue(layer, decoded, stat)).toBe(byte);
  });

  it('clamps finite out-of-range values on encode and rejects invalid bytes/NaN', () => {
    expect(encodeLayerValue('wstar', -1)).toBe(0);
    expect(encodeLayerValue('wstar', 99)).toBe(255);
    expect(encodeLayerValue('pfd', 5000)).toBe(255);
    expect(() => encodeLayerValue('wstar', Number.NaN)).toThrow(RangeError);
    expect(() => encodeLayerValue('pfd', Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => decodeLayerValue('wstar', -1)).toThrow(RangeError);
    expect(() => decodeLayerValue('wstar', 256)).toThrow(RangeError);
    expect(() => decodeLayerValue('wstar', 1.5)).toThrow(RangeError);
  });
});

describe('computeAglM and transparent cutoffs', () => {
  it('computes AGL clamped at 0 and rejects non-finite altitudes', () => {
    expect(computeAglM(3420, 1707)).toBe(1713);
    expect(computeAglM(1707, 1707)).toBe(0);
    expect(computeAglM(1200, 1707)).toBe(0);
    expect(() => computeAglM(Number.NaN, 1000)).toThrow(RangeError);
    expect(() => computeAglM(2000, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it.each<[SoaringLayer, number, number, EnsembleStat | undefined, number | undefined]>([
    ['wstar', 9, 10, 'p50', undefined],
    ['wstar', 4, 5, 'spread', undefined],
    ['pfd', 15, 16, 'p50', undefined],
    ['pfd', 7, 8, 'spread', undefined],
    ['hcrit', 79, 80, 'p50', 1700], // 79*25=1975 (AGL 275 < 300), 80*25=2000 (AGL 300 >= 300)
    ['hcrit', 11, 12, 'p50', 0], // 275 < 300, 300 >= 300
    ['hcrit', 5, 6, 'spread', 1700], // spread ignores hsurf: 125 < 150, 150 >= 150
    ['xc', 39, 40, 'p50', undefined],
    ['xc', 9, 10, 'spread', undefined],
  ])(
    'enforces exact cutoff boundary for %s (belowByte=%i, atByte=%i, stat=%s)',
    (layer, belowByte, atByte, stat, hsurfM) => {
      const opts = { stat, hsurfM };
      expect(isByteBelowCutoff(layer, belowByte, opts)).toBe(true);
      expect(isByteBelowCutoff(layer, atByte, opts)).toBe(false);
      expect(isBelowCutoff(layer, decodeLayerValue(layer, belowByte, stat), opts)).toBe(true);
      expect(isBelowCutoff(layer, decodeLayerValue(layer, atByte, stat), opts)).toBe(false);
    },
  );

  it('rejects non-finite cutoff values', () => {
    expect(() => isBelowCutoff('wstar', Number.NaN)).toThrow(RangeError);
  });
});

describe('High-spread predicates', () => {
  it('enforces strict greater-than thresholds (> 150 km PFD or > 600 m Hcrit)', () => {
    expect(HIGH_SPREAD_PFD_KM).toBe(150);
    expect(HIGH_SPREAD_HCRIT_M).toBe(600);

    expect(isHighPfdSpread(150)).toBe(false);
    expect(isHighPfdSpread(150.1)).toBe(true);
    expect(isHighPfdSpread(Number.NaN)).toBe(false);

    expect(isHighHcritSpread(600)).toBe(false);
    expect(isHighHcritSpread(601)).toBe(true);
    expect(isHighHcritSpread(Number.POSITIVE_INFINITY)).toBe(false);

    expect(isHighSpread(150, 600)).toBe(false);
    expect(isHighSpread(155, 400)).toBe(true);
    expect(isHighSpread(100, 625)).toBe(true);
    expect(isHighSpread(200, 700)).toBe(true);
  });
});
