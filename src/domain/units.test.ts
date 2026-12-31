import { describe, expect, it } from 'vitest';
import {
  convertAltitude,
  convertPfd,
  convertWindSpeed,
  convertWstar,
  convertXcSpeed,
  formatAltitude,
  formatAltitudePair,
  formatLayerValue,
  formatPfd,
  formatTemperature,
  formatWindSpeed,
  formatWstar,
  formatXcSpeed,
  GLIDER_POLAR_LIST,
  GLIDER_POLARS,
  OD4_FORMULA_TOOLTIP,
  SAMPLE_ATTRIBUTION,
  SAMPLE_DISCLAIMER,
  unitLabelForLayer,
} from './units';

describe('units conversion and deterministic formatting', () => {
  it('formats W* in Metric and Aviation consistently', () => {
    expect(convertWstar(3.1, 'metric')).toBe(3.1);
    expect(formatWstar(3.1, 'metric')).toBe('3.1 m/s');
    expect(convertWstar(3.1, 'aviation')).toBe(6.0);
    expect(formatWstar(3.1, 'aviation')).toBe('6.0 kt');
  });

  it('formats altitude and MSL/AGL pairs deterministically', () => {
    expect(convertAltitude(3420, 'metric')).toBe(3420);
    expect(formatAltitude(3420, 'metric')).toBe('3,420 m');
    expect(convertAltitude(3420, 'aviation')).toBe(11220);
    expect(formatAltitude(3420, 'aviation')).toBe('11,220 ft');
    expect(formatAltitudePair(3420, 1713, 'metric')).toBe('3,420 m MSL (1,713 m AGL)');
    expect(formatAltitudePair(3420, 1713, 'aviation')).toBe('11,220 ft MSL (5,620 ft AGL)');
  });

  it('formats XC speed, PFD, wind speed, and temperature', () => {
    expect(convertXcSpeed(114, 'metric')).toBe(114);
    expect(formatXcSpeed(114, 'metric')).toBe('114 km/h');
    expect(convertXcSpeed(114, 'aviation')).toBe(62);
    expect(formatXcSpeed(114, 'aviation')).toBe('62 kt');

    expect(convertPfd(645, 'metric')).toBe(645);
    expect(formatPfd(645, 'metric')).toBe('645 km');
    expect(formatPfd(645, 'aviation')).toBe('645 km');

    expect(convertWindSpeed(10, 'metric')).toBe(36);
    expect(formatWindSpeed(10, 'metric')).toBe('36 km/h');
    expect(convertWindSpeed(10, 'aviation')).toBe(19);
    expect(formatWindSpeed(10, 'aviation')).toBe('19 kt');

    expect(formatTemperature(18.46)).toBe('18.5°C');
  });

  it('formats layer values and unit labels for all 4 layers', () => {
    expect(unitLabelForLayer('pfd', 'metric')).toBe('km');
    expect(unitLabelForLayer('wstar', 'metric')).toBe('m/s');
    expect(unitLabelForLayer('wstar', 'aviation')).toBe('kt');
    expect(unitLabelForLayer('hcrit', 'metric')).toBe('m MSL');
    expect(unitLabelForLayer('hcrit', 'aviation')).toBe('ft MSL');
    expect(unitLabelForLayer('xc', 'metric')).toBe('km/h');
    expect(unitLabelForLayer('xc', 'aviation')).toBe('kt');

    expect(formatLayerValue('pfd', 645, 'metric')).toBe('645 km');
    expect(formatLayerValue('wstar', 2.5, 'metric')).toBe('2.5 m/s');
    expect(formatLayerValue('xc', 100, 'aviation')).toBe('54 kt');
    expect(formatLayerValue('hcrit', 3425, 'metric', { hsurfM: 1707 })).toBe('3,425 m MSL (1,718 m AGL)');
    expect(formatLayerValue('hcrit', 250, 'metric', { stat: 'spread', hsurfM: 1707 })).toBe('250 m');
  });

  it('exposes all 4 glider polars, OD-4 tooltip, and pinned sample disclaimer', () => {
    expect(GLIDER_POLAR_LIST.map((p) => p.id)).toEqual(['club', '15m', '18m', 'open']);
    expect(GLIDER_POLARS.club.factor).toBeLessThan(GLIDER_POLARS['15m'].factor);
    expect(GLIDER_POLARS['15m'].factor).toBeLessThan(GLIDER_POLARS['18m'].factor);
    expect(GLIDER_POLARS['18m'].factor).toBeLessThan(GLIDER_POLARS.open.factor);
    expect(OD4_FORMULA_TOOLTIP).toContain('BL');
    expect(OD4_FORMULA_TOOLTIP).toContain('LCL');
    expect(SAMPLE_ATTRIBUTION).toContain('Sample forecast data');
    expect(SAMPLE_DISCLAIMER).toBe(
      'Sample forecast data (offline prototype) · v1 thermal layers only — not for official flight briefings',
    );
  });
});
