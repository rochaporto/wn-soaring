import { describe, expect, it } from 'vitest';
import {
  ALPINE_AIRFIELDS,
  ALPINE_DOMAIN_BOUNDS,
  DEFAULT_FORECAST_BASE_DATE_UTC,
  GLIDER_POLARS,
  computeAgl,
  decodeHcritByte,
  decodeLayerByte,
  decodePfdByte,
  decodeWstarByte,
  decodeXcByte,
  encodeLayerValue,
  formatAltitude,
  formatForecastDate,
  formatInteger,
  formatPfd,
  formatThermalHeight,
  formatValue,
  formatWstar,
  formatXc,
  getDomainLatLngBounds,
  getGliderPolar,
  isHighSpread,
  isInsideDomain,
  isTransparentByte,
  isTransparentValue,
  latToTileY,
  lonToTileX,
  tileXToLon,
  tileYToLat,
} from '../soaring';
import {
  getBandForValue,
  getLayerPalette,
  hexToRgb,
  sampleLayerRgba,
} from '../palettes';
import { GLIDER_POLAR_IDS, SOARING_LAYERS } from '../../contracts/types';

describe('quantized uint8 decoders and transparent cutoffs (EDD §3.2)', () => {
  it.each([
    { byte: 0, expected: 0, transparent: true },
    { byte: 3, expected: 0.15, transparent: true },
    { byte: 9, expected: 0.45, transparent: true },
    { byte: 10, expected: 0.5, transparent: false },
    { byte: 11, expected: 0.55, transparent: false },
    { byte: 62, expected: 3.1, transparent: false },
    { byte: 255, expected: 12.75, transparent: false },
  ])(
    'decodes wstar byte $byte -> $expected m/s (transparent=$transparent)',
    ({ byte, expected, transparent }) => {
      expect(decodeWstarByte(byte)).toBe(expected);
      expect(isTransparentByte('wstar', byte)).toBe(transparent);
      expect(isTransparentValue('wstar', expected)).toBe(transparent);
      expect(decodeLayerByte('wstar', byte)).toEqual({
        layer: 'wstar',
        byte,
        value: expected,
        transparent,
      });
    },
  );

  it.each([
    { byte: 0, expected: 0, transparent: true },
    { byte: 15, expected: 75, transparent: true },
    { byte: 16, expected: 80, transparent: false },
    { byte: 17, expected: 85, transparent: false },
    { byte: 129, expected: 645, transparent: false },
    { byte: 255, expected: 1275, transparent: false },
  ])(
    'decodes pfd byte $byte -> $expected km (transparent=$transparent)',
    ({ byte, expected, transparent }) => {
      expect(decodePfdByte(byte)).toBe(expected);
      expect(isTransparentByte('pfd', byte)).toBe(transparent);
      expect(isTransparentValue('pfd', expected)).toBe(transparent);
      expect(decodeLayerByte('pfd', byte)).toEqual({
        layer: 'pfd',
        byte,
        value: expected,
        transparent,
      });
    },
  );

  it.each([
    { byte: 52, hsurfM: 1001, expectedMsl: 1300, expectedAgl: 299, transparent: true },
    { byte: 52, hsurfM: 1000, expectedMsl: 1300, expectedAgl: 300, transparent: false },
    { byte: 52, hsurfM: 999, expectedMsl: 1300, expectedAgl: 301, transparent: false },
    { byte: 80, hsurfM: 1707, expectedMsl: 2000, expectedAgl: 293, transparent: true },
    { byte: 81, hsurfM: 1707, expectedMsl: 2025, expectedAgl: 318, transparent: false },
    { byte: 136, hsurfM: 1707, expectedMsl: 3400, expectedAgl: 1693, transparent: false },
    { byte: 0, hsurfM: 400, expectedMsl: 0, expectedAgl: -400, transparent: true },
    { byte: 255, hsurfM: 1707, expectedMsl: 6375, expectedAgl: 4668, transparent: false },
  ])(
    'decodes hcrit byte $byte over hsurf=$hsurfM m -> $expectedMsl m MSL ($expectedAgl m AGL, transparent=$transparent)',
    ({ byte, hsurfM, expectedMsl, expectedAgl, transparent }) => {
      expect(decodeHcritByte(byte)).toBe(expectedMsl);
      expect(computeAgl(expectedMsl, hsurfM)).toBe(expectedAgl);
      expect(isTransparentByte('hcrit', byte, hsurfM)).toBe(transparent);
      expect(isTransparentValue('hcrit', expectedMsl, hsurfM)).toBe(transparent);
      expect(decodeLayerByte('hcrit', byte, hsurfM)).toEqual({
        layer: 'hcrit',
        byte,
        value: expectedMsl,
        aglM: expectedAgl,
        transparent,
      });
    },
  );

  it.each([
    { byte: 0, expected: 0, transparent: true },
    { byte: 39, expected: 39, transparent: true },
    { byte: 40, expected: 40, transparent: false },
    { byte: 41, expected: 41, transparent: false },
    { byte: 114, expected: 114, transparent: false },
    { byte: 255, expected: 255, transparent: false },
  ])(
    'decodes xc byte $byte -> $expected km/h (transparent=$transparent)',
    ({ byte, expected, transparent }) => {
      expect(decodeXcByte(byte)).toBe(expected);
      expect(isTransparentByte('xc', byte)).toBe(transparent);
      expect(isTransparentValue('xc', expected)).toBe(transparent);
      expect(decodeLayerByte('xc', byte)).toEqual({
        layer: 'xc',
        byte,
        value: expected,
        transparent,
      });
    },
  );

  it('rejects out-of-range or non-integer uint8 bytes instead of silently clamping', () => {
    for (const invalid of [-1, 256, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => decodeWstarByte(invalid)).toThrow(RangeError);
      expect(() => decodePfdByte(invalid)).toThrow(RangeError);
      expect(() => decodeHcritByte(invalid)).toThrow(RangeError);
      expect(() => decodeXcByte(invalid)).toThrow(RangeError);
    }
  });

  it('requires hsurfM when evaluating hcrit transparent cutoff', () => {
    expect(() => decodeLayerByte('hcrit', 100)).toThrow(RangeError);
    expect(() => isTransparentByte('hcrit', 100)).toThrow(RangeError);
    expect(() => isTransparentValue('hcrit', 2500)).toThrow(RangeError);
  });

  it('round-trips quantized encoding and decoding across all 4 layers', () => {
    expect(decodeWstarByte(encodeLayerValue('wstar', 3.1))).toBe(3.1);
    expect(decodePfdByte(encodeLayerValue('pfd', 645))).toBe(645);
    expect(decodeHcritByte(encodeLayerValue('hcrit', 3400))).toBe(3400);
    expect(decodeXcByte(encodeLayerValue('xc', 114))).toBe(114);
    expect(encodeLayerValue('pfd', 2000)).toBe(255);
    expect(() => encodeLayerValue('wstar', -0.1)).toThrow(RangeError);
  });
});

describe('metric and aviation unit formatters', () => {
  it('formats integers with locale-independent ASCII comma grouping', () => {
    expect(formatInteger(0)).toBe('0');
    expect(formatInteger(-0)).toBe('0');
    expect(formatInteger(999)).toBe('999');
    expect(formatInteger(1000)).toBe('1,000');
    expect(formatInteger(11155)).toBe('11,155');
    expect(formatInteger(-1693)).toBe('-1,693');
  });

  it('converts and formats all 4 layers deterministically between metric and aviation', () => {
    expect(formatValue('pfd', 645, 'metric')).toBe('645 km');
    expect(formatValue('pfd', 645, 'aviation')).toBe('645 km');
    expect(formatPfd(1200)).toBe('1,200 km');

    expect(formatValue('wstar', 3.1, 'metric')).toBe('3.1 m/s');
    expect(formatValue('wstar', 3.1, 'aviation')).toBe('6.0 kt');
    expect(formatWstar(0.5, 'aviation')).toBe('1.0 kt');

    expect(formatValue('xc', 114, 'metric')).toBe('114 km/h');
    expect(formatValue('xc', 114, 'aviation')).toBe('62 kt');
    expect(formatXc(40, 'aviation')).toBe('22 kt');
  });

  it('formats thermal heights consistently with MSL and AGL datums', () => {
    expect(formatValue('hcrit', 3400, 'metric')).toBe('3,400 m MSL');
    expect(formatValue('hcrit', 3400, 'aviation')).toBe('11,155 ft MSL');
    expect(formatValue('hcrit', 1693, 'metric', { datum: 'AGL' })).toBe(
      '1,693 m AGL',
    );
    expect(formatValue('hcrit', 1693, 'aviation', { datum: 'AGL' })).toBe(
      '5,554 ft AGL',
    );

    expect(formatValue('hcrit', 3400, 'metric', { hsurfM: 1707 })).toBe(
      '3,400 m MSL (1,693 m AGL)',
    );
    expect(formatValue('hcrit', 3400, 'aviation', { hsurfM: 1707 })).toBe(
      '11,155 ft MSL (5,554 ft AGL)',
    );
    expect(formatThermalHeight(3400, 1707, 'metric')).toBe(
      '3,400 m MSL (1,693 m AGL)',
    );
    expect(formatAltitude(1707, 'metric')).toBe('1,707 m');
    expect(formatAltitude(1707, 'aviation')).toBe('5,600 ft');
  });
});

describe('glider polar descriptors', () => {
  it('defines all 4 glider polars with strictly increasing performance factors', () => {
    const factors = GLIDER_POLAR_IDS.map(
      (id) => getGliderPolar(id).performanceFactor,
    );
    expect(Object.keys(GLIDER_POLARS)).toEqual(['club', '15m', '18m', 'open']);
    expect(factors).toEqual([0.8, 0.92, 1.0, 1.13]);
    expect(getGliderPolar('18m').label).toBe('18m class');
  });
});

describe('high-spread ensemble predicate', () => {
  it.each([
    { p10Pfd: 300, p90Pfd: 450, p10Hcrit: 2000, p90Hcrit: 2600, expected: false },
    { p10Pfd: 300, p90Pfd: 450.1, p10Hcrit: 2000, p90Hcrit: 2600, expected: true },
    { p10Pfd: 300, p90Pfd: 450, p10Hcrit: 2000, p90Hcrit: 2600.1, expected: true },
    { p10Pfd: 200, p90Pfd: 400, p10Hcrit: 2000, p90Hcrit: 2900, expected: true },
    { p10Pfd: 500, p90Pfd: 649, p10Hcrit: 2400, p90Hcrit: 2999, expected: false },
  ])(
    'isHighSpread($p10Pfd, $p90Pfd, $p10Hcrit, $p90Hcrit) -> $expected',
    ({ p10Pfd, p90Pfd, p10Hcrit, p90Hcrit, expected }) => {
      expect(isHighSpread(p10Pfd, p90Pfd, p10Hcrit, p90Hcrit)).toBe(expected);
    },
  );
});

describe('DD MON YYYY forecast date formatter', () => {
  it('advances cleanly across year boundary from 30 DEC 2026 to 03 JAN 2027', () => {
    expect(formatForecastDate(DEFAULT_FORECAST_BASE_DATE_UTC, 0)).toBe(
      '30 DEC 2026',
    );
    expect(formatForecastDate(DEFAULT_FORECAST_BASE_DATE_UTC, 1)).toBe(
      '31 DEC 2026',
    );
    expect(formatForecastDate(DEFAULT_FORECAST_BASE_DATE_UTC, 2)).toBe(
      '01 JAN 2027',
    );
    expect(formatForecastDate(DEFAULT_FORECAST_BASE_DATE_UTC, 3)).toBe(
      '02 JAN 2027',
    );
    expect(formatForecastDate(DEFAULT_FORECAST_BASE_DATE_UTC, 4)).toBe(
      '03 JAN 2027',
    );
  });

  it('supports Date objects, ISO timestamps, and leap-year transitions in UTC', () => {
    expect(
      formatForecastDate(new Date('2026-12-30T23:55:00Z'), 4),
    ).toBe('03 JAN 2027');
    expect(formatForecastDate('2028-02-28T06:00:00Z', 1)).toBe('29 FEB 2028');
    expect(formatForecastDate('2028-02-28', 2)).toBe('01 MAR 2028');
  });

  it('rejects invalid dates and non-integer day offsets', () => {
    expect(() => formatForecastDate('2026-02-30', 0)).toThrow(RangeError);
    expect(() => formatForecastDate('not-a-date', 0)).toThrow(RangeError);
    expect(() => formatForecastDate('2026-12-30', 1.5)).toThrow(RangeError);
    expect(() => formatForecastDate(new Date('invalid'), 0)).toThrow(RangeError);
  });
});

describe('EPSG:3857 z=7 Mercator helpers and Alpine domain bounds', () => {
  it('round-trips lon/lat <-> z=7 tile coordinates within 1e-6 degrees', () => {
    for (const af of ALPINE_AIRFIELDS) {
      const tx = lonToTileX(af.lng, 7);
      const ty = latToTileY(af.lat, 7);
      expect(tileXToLon(tx, 7)).toBeCloseTo(af.lng, 6);
      expect(tileYToLat(ty, 7)).toBeCloseTo(af.lat, 6);
    }
  });

  it('classifies all 7 Alpine reference airfields inside z=7 tiles 65..69 x 43..46', () => {
    expect(ALPINE_DOMAIN_BOUNDS).toEqual({
      zoom: 7,
      xMin: 65,
      xMax: 69,
      yMin: 43,
      yMax: 46,
    });

    for (const af of ALPINE_AIRFIELDS) {
      expect(isInsideDomain(af.lat, af.lng)).toBe(true);
    }

    // Explicit acceptance-criteria spot checks
    expect(isInsideDomain(46.53, 9.88)).toBe(true); // LSZS
    expect(isInsideDomain(47.26, 11.34)).toBe(true); // LOWI
    expect(isInsideDomain(48.78, 10.26)).toBe(true); // EDPA
  });

  it('classifies distant and just-outside-edge coordinates outside the domain', () => {
    const bounds = getDomainLatLngBounds();
    expect(isInsideDomain(bounds.maxLat, bounds.minLng)).toBe(true);
    expect(isInsideDomain(bounds.minLat, bounds.maxLng)).toBe(true);

    expect(isInsideDomain(bounds.maxLat + 0.01, 9.88)).toBe(false);
    expect(isInsideDomain(bounds.minLat - 0.01, 9.88)).toBe(false);
    expect(isInsideDomain(47.0, bounds.minLng - 0.01)).toBe(false);
    expect(isInsideDomain(47.0, bounds.maxLng + 0.01)).toBe(false);

    expect(isInsideDomain(51.5074, -0.1278)).toBe(false); // London
    expect(isInsideDomain(41.9028, 12.4964)).toBe(false); // Rome
    expect(isInsideDomain(40.4168, -3.7038)).toBe(false); // Madrid
    expect(isInsideDomain(48.2082, 16.3738)).toBe(false); // Vienna
    expect(isInsideDomain(40.7128, -74.006)).toBe(false); // New York
    expect(isInsideDomain(Number.NaN, 9.88)).toBe(false);
    expect(isInsideDomain(90, 9.88)).toBe(false);
  });
});

describe('SkySight and CVD-safe palettes', () => {
  it('provides 8 valid RGB bands for all 4 layers in standard and CVD modes', () => {
    for (const layer of SOARING_LAYERS) {
      const std = getLayerPalette(layer, 'standard');
      const cvd = getLayerPalette(layer, 'cvd');
      expect(std.bands).toHaveLength(8);
      expect(cvd.bands).toHaveLength(8);
      expect(std.bands[0]?.transparent).toBe(true);
      expect(cvd.bands[0]?.transparent).toBe(true);
      for (let i = 1; i < 8; i++) {
        expect(std.bands[i]?.transparent).toBe(false);
        expect(cvd.bands[i]?.transparent).toBe(false);
        expect(std.bands[i]?.hex).not.toBe(cvd.bands[i]?.hex);
      }
    }
    expect(hexToRgb('#4f7ef7')).toEqual([79, 126, 247]);
    expect(() => hexToRgb('not-hex')).toThrow(RangeError);
  });

  it('matches transparent cutoff boundaries in getBandForValue and sampleLayerRgba', () => {
    expect(getBandForValue('wstar', 0.45).transparent).toBe(true);
    expect(getBandForValue('wstar', 0.5).transparent).toBe(false);
    expect(sampleLayerRgba('wstar', 0.45)[3]).toBe(0);
    expect(sampleLayerRgba('wstar', 0.5)[3]).toBeGreaterThan(0);

    expect(getBandForValue('pfd', 75).transparent).toBe(true);
    expect(getBandForValue('pfd', 80).transparent).toBe(false);
    expect(sampleLayerRgba('pfd', 75)[3]).toBe(0);
    expect(sampleLayerRgba('pfd', 80)[3]).toBeGreaterThan(0);

    expect(getBandForValue('hcrit', 1300, { aglM: 299 }).transparent).toBe(true);
    expect(getBandForValue('hcrit', 1300, { aglM: 300 }).transparent).toBe(false);
    expect(sampleLayerRgba('hcrit', 1300, { aglM: 299 })[3]).toBe(0);
    expect(sampleLayerRgba('hcrit', 1300, { aglM: 300 })[3]).toBeGreaterThan(0);

    expect(getBandForValue('xc', 39).transparent).toBe(true);
    expect(getBandForValue('xc', 40).transparent).toBe(false);
    expect(sampleLayerRgba('xc', 39)[3]).toBe(0);
    expect(sampleLayerRgba('xc', 40)[3]).toBeGreaterThan(0);
  });

  it('keeps sampleLayerRgba RGB aligned with discrete band stops across all bands', () => {
    const pfdPalette = getLayerPalette('pfd', 'standard');
    expect(sampleLayerRgba('pfd', 80, { baseAlpha: 1 }).slice(0, 3)).toEqual(
      pfdPalette.bands[1]!.rgb,
    );
    expect(sampleLayerRgba('pfd', 300, { baseAlpha: 1 }).slice(0, 3)).toEqual(
      pfdPalette.bands[3]!.rgb,
    );
    expect(sampleLayerRgba('pfd', 950, { baseAlpha: 1 }).slice(0, 3)).toEqual(
      pfdPalette.bands[7]!.rgb,
    );

    const cvdPalette = getLayerPalette('wstar', 'cvd');
    expect(
      sampleLayerRgba('wstar', 2.4, { mode: 'cvd', baseAlpha: 1 }).slice(0, 3),
    ).toEqual(cvdPalette.bands[4]!.rgb);
  });
});
