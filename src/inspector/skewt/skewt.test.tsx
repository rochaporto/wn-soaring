import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PointAnalysisResponse, SkewTProfile, ThemeMode, UnitSystem } from '../../contracts/forecast';
import type { InspectorViewProps } from '../../contracts/inspector';
import { MS_TO_KT } from '../../domain/units';
import { SkewTSvg, skewtViewSpec } from './SkewTSvg';
import {
  altitudeMToPressureHpa,
  buildEnvironmentalCurves,
  buildWindBarbGeometry,
  computeDryAdiabatPoints,
  computeParcelAscentPoints,
  decomposeWindBarb,
  DEFAULT_SKEWT_GEOMETRY,
  formatCompassDirection,
  interpolatePressureAtAltitude,
  pressureHpaToAltitudeM,
  pressureToY,
  projectSkewT,
  selectWindBarbLevels,
  windFromUV,
} from './skewtMath';

interface NodeFsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

const PRESSURE_LEVELS_25 = [
  1000, 975, 950, 925, 900, 875, 850, 825, 800, 775, 750, 725, 700, 675, 650, 625, 600, 575, 550,
  500, 450, 400, 375, 350, 300,
] as const;

afterEach(() => {
  cleanup();
});

function makeUvFromSpeedKtAndDir(speedKt: number, dirDeg: number): { u: number; v: number } {
  const speedMs = speedKt / MS_TO_KT;
  const rad = (dirDeg * Math.PI) / 180;
  return {
    u: -speedMs * Math.sin(rad),
    v: -speedMs * Math.cos(rad),
  };
}

function makeSample25LevelProfile(overrides: Partial<SkewTProfile> = {}): SkewTProfile {
  const altM = PRESSURE_LEVELS_25.map((p) => Math.round(pressureHpaToAltitudeM(p)));
  const tC = altM.map((z) => {
    if (z <= 3200) return Number((24 - (z / 1000) * 9.6).toFixed(2));
    if (z <= 3500) return Number((24 - 3.2 * 9.6 + ((z - 3200) / 300) * 2.2).toFixed(2));
    return Number((24 - 3.2 * 9.6 + 2.2 - ((z - 3500) / 1000) * 6.5).toFixed(2));
  });
  const tdC = altM.map((z, idx) => {
    const raw = z <= 3200 ? 12 - (z / 1000) * 1.8 : 6.2 - 5.0 - ((z - 3200) / 1000) * 7.2;
    return Number(Math.min(tC[idx] - 0.5, raw).toFixed(2));
  });
  const uMs: number[] = [];
  const vMs: number[] = [];
  for (let i = 0; i < PRESSURE_LEVELS_25.length; i++) {
    const speedKt = 6 + i * 2.2;
    const dirDeg = 220 + i * 2.5;
    const { u, v } = makeUvFromSpeedKtAndDir(speedKt, dirDeg);
    uMs.push(Number(u.toFixed(2)));
    vMs.push(Number(v.toFixed(2)));
  }
  return {
    hour: 14,
    p_hpa: [...PRESSURE_LEVELS_25],
    alt_m: altM,
    t_c: tC,
    td_c: tdC,
    u_ms: uMs,
    v_ms: vMs,
    lcl_m: 2950,
    zero_lvl_m: 2680,
    hcrit_msl_m: 3200,
    bl_wind_kt: 14.5,
    bl_wind_dir_deg: 240,
    ...overrides,
  };
}

function makeSampleAnalysis(
  profileOverrides: Partial<SkewTProfile> = {},
  analysisOverrides: Partial<PointAnalysisResponse> = {},
): PointAnalysisResponse {
  const profile = makeSample25LevelProfile(profileOverrides);
  const hsurfM = analysisOverrides.hsurf_m ?? 1707;
  const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
  return {
    lat: 46.53,
    lng: 9.88,
    hsurf_m: hsurfM,
    inside_domain: true,
    model: 'icon-ch1',
    day: 0,
    airfield: {
      id: 'LSZS',
      name: 'Samedan (LSZS)',
      region: 'Engadin Alps',
      lat: 46.53,
      lng: 9.88,
      elev_m: hsurfM,
    },
    attribution: 'Sample forecast data (offline prototype)',
    disclaimer: 'Sample forecast data (offline prototype)',
    hours,
    pfd_by_polar: {
      club: { p10: 210, p50: 320, p90: 410 },
      '15m': { p10: 250, p50: 370, p90: 470 },
      '18m': { p10: 280, p50: 410, p90: 520 },
      open: { p10: 310, p50: 460, p90: 580 },
    },
    wstar: hours.map(() => 2.1),
    hcrit_msl: hours.map(() => profile.hcrit_msl_m),
    hcrit_agl: hours.map(() => Math.max(0, profile.hcrit_msl_m - hsurfM)),
    xc_by_polar: {
      club: hours.map(() => 72),
      '15m': hours.map(() => 84),
      '18m': hours.map(() => 92),
      open: hours.map(() => 104),
    },
    skewt_by_hour: {
      [profile.hour]: profile,
    },
    ...analysisOverrides,
  };
}

function makeViewProps(overrides: Partial<InspectorViewProps> = {}): InspectorViewProps {
  return {
    analysis: makeSampleAnalysis(),
    loading: false,
    error: null,
    day: 0,
    hour: 14,
    polar: '18m',
    stat: 'p50',
    units: 'metric',
    theme: 'light',
    dockMode: 'side',
    ...overrides,
  };
}

function assertNoNaNInSvg(svg: SVGSVGElement): void {
  const serialized = svg.outerHTML;
  expect(serialized).not.toMatch(/\bNaN\b/);
  expect(serialized).not.toMatch(/\bInfinity\b/);
  const geomAttrs = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'width', 'height', 'points'];
  const elements = svg.querySelectorAll('*');
  expect(elements.length).toBeGreaterThan(20);
  for (const el of elements) {
    for (const attr of geomAttrs) {
      const val = el.getAttribute(attr);
      if (val !== null) {
        expect(val, `<${el.tagName} ${attr}="${val}">`).not.toContain('NaN');
        expect(val, `<${el.tagName} ${attr}="${val}">`).not.toContain('undefined');
      }
    }
  }
}

describe('skewtMath — coordinate projections & thermodynamics', () => {
  it('maps 1000 hPa to bottom axis and 300 hPa to top axis monotonically across all 25 levels', () => {
    const geom = DEFAULT_SKEWT_GEOMETRY;
    const yBottom = pressureToY(geom.pBottomHpa, geom);
    const yTop = pressureToY(geom.pTopHpa, geom);

    expect(yBottom).toBeCloseTo(geom.bottom, 6);
    expect(yTop).toBeCloseTo(geom.top, 6);
    expect(yTop).toBeLessThan(yBottom);

    let prevY = Infinity;
    for (const p of PRESSURE_LEVELS_25) {
      const y = pressureToY(p, geom);
      expect(Number.isFinite(y)).toBe(true);
      expect(y).toBeLessThan(prevY);
      expect(y).toBeGreaterThanOrEqual(geom.top - 1e-6);
      expect(y).toBeLessThanOrEqual(geom.bottom + 1e-6);
      prevY = y;
    }

    // Logarithmic spacing: 1000->500 hPa spans more vertical distance than 500->300 hPa (ln(2) vs ln(5/3))
    const span1000To500 = pressureToY(1000, geom) - pressureToY(500, geom);
    const span500To300 = pressureToY(500, geom) - pressureToY(300, geom);
    expect(span1000To500 / span500To300).toBeCloseTo(Math.log(2) / Math.log(5 / 3), 5);
  });

  it('skews isotherms at exact 45 degrees and shifts higher temperatures rightward', () => {
    const geom = DEFAULT_SKEWT_GEOMETRY;
    const ptBot = projectSkewT(0, 1000, geom);
    const ptMid = projectSkewT(0, 500, geom);
    const ptTop = projectSkewT(0, 300, geom);

    // Exact 45-degree skew: deltaX === -(deltaY) === bottom - y
    expect(ptMid.x - ptBot.x).toBeCloseTo(ptBot.y - ptMid.y, 6);
    expect(ptTop.x - ptBot.x).toBeCloseTo(ptBot.y - ptTop.y, 6);

    const angleDeg = (Math.atan2(ptBot.y - ptTop.y, ptTop.x - ptBot.x) * 180) / Math.PI;
    expect(angleDeg).toBeCloseTo(45, 6);

    // Higher temperature at identical pressure moves strictly rightward
    const cold = projectSkewT(-10, 700, geom);
    const warm = projectSkewT(10, 700, geom);
    expect(warm.y).toBeCloseTo(cold.y, 6);
    expect(warm.x).toBeGreaterThan(cold.x);
  });

  it('rejects non-finite or non-positive pressure/temperature inputs', () => {
    expect(() => pressureToY(0)).toThrow(RangeError);
    expect(() => pressureToY(-100)).toThrow(RangeError);
    expect(() => pressureToY(Number.NaN)).toThrow(RangeError);
    expect(() => projectSkewT(Number.NaN, 850)).toThrow(RangeError);
    expect(() => projectSkewT(10, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('round-trips ISA pressure and altitude cleanly', () => {
    for (const p of [1000, 850, 700, 500, 300]) {
      const alt = pressureHpaToAltitudeM(p);
      const roundTripped = altitudeMToPressureHpa(alt);
      expect(roundTripped).toBeCloseTo(p, 3);
    }
    expect(() => pressureHpaToAltitudeM(0)).toThrow(RangeError);
    expect(() => altitudeMToPressureHpa(Number.NaN)).toThrow(RangeError);
  });

  it('computes dry adiabat curves cooling with decreasing pressure via Poisson equation', () => {
    const pts = computeDryAdiabatPoints(20);
    expect(pts.length).toBeGreaterThanOrEqual(15);
    expect(pts[0].pHpa).toBe(1000);
    expect(pts[0].tempC).toBeCloseTo(20, 4);
    expect(pts[pts.length - 1].pHpa).toBe(300);

    const pt500 = pts.find((pt) => pt.pHpa === 500);
    expect(pt500).toBeDefined();
    expect(pt500!.tempC).toBeCloseTo(293.15 * 0.5 ** 0.2854 - 273.15, 2);

    for (let i = 1; i < pts.length; i++) {
      expect(pts[i].pHpa).toBeLessThan(pts[i - 1].pHpa);
      expect(pts[i].tempC).toBeLessThan(pts[i - 1].tempC);
      expect(Number.isFinite(pts[i].x)).toBe(true);
      expect(Number.isFinite(pts[i].y)).toBe(true);
    }
  });

  it('builds environmental T/Td curves starting at HSURF without underground tail or NaNs', () => {
    const profile = makeSample25LevelProfile();
    const hsurfM = 1707;
    const curves = buildEnvironmentalCurves(profile, hsurfM);

    expect(curves.pSurfHpa).toBeGreaterThan(800);
    expect(curves.pSurfHpa).toBeLessThan(850);
    expect(curves.tPoints.length).toBeGreaterThan(10);
    expect(curves.tdPoints.length).toBe(curves.tPoints.length);
    expect(curves.tPoints[0].pHpa).toBeCloseTo(curves.pSurfHpa, 2);
    expect(curves.tPoints[curves.tPoints.length - 1].pHpa).toBe(300);
    for (let i = 0; i < curves.tPoints.length; i++) {
      expect(Number.isFinite(curves.tPoints[i].x)).toBe(true);
      expect(Number.isFinite(curves.tPoints[i].y)).toBe(true);
      expect(Number.isFinite(curves.tdPoints[i].x)).toBe(true);
      expect(Number.isFinite(curves.tdPoints[i].y)).toBe(true);
      if (i > 0) {
        expect(curves.tPoints[i].y).toBeLessThanOrEqual(curves.tPoints[i - 1].y);
      }
    }
  });

  it('computes surface-based parcel ascent curve following dry adiabat below LCL and moist adiabat above LCL', () => {
    const profile = makeSample25LevelProfile({ lcl_m: 2200, hcrit_msl_m: 3400 });
    const parcel = computeParcelAscentPoints(profile, 500);

    expect(parcel.length).toBeGreaterThanOrEqual(8);
    expect(parcel[0].pHpa).toBeCloseTo(interpolatePressureAtAltitude(500, profile), 1);

    for (let i = 1; i < parcel.length; i++) {
      expect(parcel[i].pHpa).toBeLessThan(parcel[i - 1].pHpa);
      expect(parcel[i].tempC).toBeLessThan(parcel[i - 1].tempC);
      expect(Number.isFinite(parcel[i].x)).toBe(true);
      expect(Number.isFinite(parcel[i].y)).toBe(true);
    }

    const pLcl = interpolatePressureAtAltitude(2200, profile);
    const below = parcel.filter((pt) => pt.pHpa >= pLcl);
    const above = parcel.filter((pt) => pt.pHpa <= pLcl);
    expect(below.length).toBeGreaterThanOrEqual(2);
    expect(above.length).toBeGreaterThanOrEqual(2);

    const lastPt = parcel[parcel.length - 1];
    const pureDryAtTop = (parcel[0].tempC + 273.15) * (lastPt.pHpa / parcel[0].pHpa) ** 0.2854 - 273.15;
    expect(lastPt.tempC).toBeGreaterThan(pureDryAtTop);
  });
});

describe('skewtMath — meteorological wind barb decomposition & geometry', () => {
  it('converts meteorological (u_ms, v_ms) vectors to speed (kt) and compass direction accurately', () => {
    const north = windFromUV(0, -10);
    expect(north.speedMs).toBeCloseTo(10, 5);
    expect(north.speedKt).toBeCloseTo(10 * MS_TO_KT, 4);
    expect(north.dirDeg).toBeCloseTo(0, 4);

    expect(windFromUV(-5, 0).dirDeg).toBeCloseTo(90, 4);
    expect(windFromUV(0, 5).dirDeg).toBeCloseTo(180, 4);
    expect(windFromUV(5, 0).dirDeg).toBeCloseTo(270, 4);
    expect(windFromUV(5, 5).dirDeg).toBeCloseTo(225, 4);
    expect(formatCompassDirection(225)).toBe('SW');
    expect(formatCompassDirection(248)).toBe('WSW');
    expect(formatCompassDirection(0)).toBe('N');
    expect(formatCompassDirection(359)).toBe('N');
  });

  it('decomposes 0, 5, 10, 15, 50, 55, 65, and 100 kt into exact calm/half/full/pennant counts', () => {
    const cases = [
      { kt: 0, calm: true, pennants: 0, fullFeathers: 0, halfFeathers: 0 },
      { kt: 2.4, calm: true, pennants: 0, fullFeathers: 0, halfFeathers: 0 },
      { kt: 2.5, calm: false, pennants: 0, fullFeathers: 0, halfFeathers: 1 },
      { kt: 5, calm: false, pennants: 0, fullFeathers: 0, halfFeathers: 1 },
      { kt: 10, calm: false, pennants: 0, fullFeathers: 1, halfFeathers: 0 },
      { kt: 15, calm: false, pennants: 0, fullFeathers: 1, halfFeathers: 1 },
      { kt: 50, calm: false, pennants: 1, fullFeathers: 0, halfFeathers: 0 },
      { kt: 55, calm: false, pennants: 1, fullFeathers: 0, halfFeathers: 1 },
      { kt: 65, calm: false, pennants: 1, fullFeathers: 1, halfFeathers: 1 },
      { kt: 100, calm: false, pennants: 2, fullFeathers: 0, halfFeathers: 0 },
    ] as const;

    for (const tc of cases) {
      const result = decomposeWindBarb(tc.kt);
      expect(result.calm, `kt=${tc.kt}`).toBe(tc.calm);
      expect(result.pennants, `kt=${tc.kt}`).toBe(tc.pennants);
      expect(result.fullFeathers, `kt=${tc.kt}`).toBe(tc.fullFeathers);
      expect(result.halfFeathers, `kt=${tc.kt}`).toBe(tc.halfFeathers);
    }

    expect(() => decomposeWindBarb(-1)).toThrow(RangeError);
    expect(() => decomposeWindBarb(Number.NaN)).toThrow(RangeError);
  });

  it('builds finite SVG geometry for calm (0 kt), 15 kt (full+half), and 55 kt (pennant+half) wind barbs', () => {
    const calmBarb = buildWindBarbGeometry(336, 120, 0, 0);
    expect(calmBarb.calm).toBe(true);
    expect(calmBarb.staff).toBeNull();
    expect(calmBarb.pennantPolygons).toHaveLength(0);
    expect(calmBarb.fullFeatherLines).toHaveLength(0);
    expect(calmBarb.halfFeatherLines).toHaveLength(0);
    expect(calmBarb.calmRings.length).toBeGreaterThanOrEqual(1);

    const w15 = makeUvFromSpeedKtAndDir(15, 270);
    const barb15 = buildWindBarbGeometry(336, 120, w15.u, w15.v);
    expect(barb15.calm).toBe(false);
    expect(barb15.staff).not.toBeNull();
    expect(barb15.staff!.x2).toBeLessThan(barb15.staff!.x1);
    expect(barb15.staff!.y2).toBeCloseTo(barb15.staff!.y1, 4);
    expect(barb15.pennantPolygons).toHaveLength(0);
    expect(barb15.fullFeatherLines).toHaveLength(1);
    expect(barb15.halfFeatherLines).toHaveLength(1);

    const w55 = makeUvFromSpeedKtAndDir(55, 225);
    const barb55 = buildWindBarbGeometry(336, 80, w55.u, w55.v);
    expect(barb55.calm).toBe(false);
    expect(barb55.staff).not.toBeNull();
    expect(barb55.pennantPolygons).toHaveLength(1);
    expect(barb55.fullFeatherLines).toHaveLength(0);
    expect(barb55.halfFeatherLines).toHaveLength(1);
    expect(barb55.pennantPolygons[0]).not.toContain('NaN');
  });

  it('selects non-overlapping above-ground wind barb levels from a 25-level sounding', () => {
    const profile = makeSample25LevelProfile();
    const selected = selectWindBarbLevels(profile, 1707);

    expect(selected.length).toBeGreaterThanOrEqual(4);
    expect(selected.length).toBeLessThanOrEqual(10);
    for (let i = 0; i < selected.length; i++) {
      expect(selected[i].altM).toBeGreaterThanOrEqual(1707 - 50);
      if (i > 0) {
        expect(Math.abs(selected[i].y - selected[i - 1].y)).toBeGreaterThanOrEqual(20);
      }
    }
  });
});

describe('SkewTSvg & skewtViewSpec — rendering, units, themes, wind barbs & a11y', () => {
  it('implements InspectorViewSpec contract with id="skewt" and supportsHourScrub=true', () => {
    expect(skewtViewSpec.id).toBe('skewt');
    expect(skewtViewSpec.label).toBe('Skew-T');
    expect(skewtViewSpec.supportsHourScrub).toBe(true);
    expect(skewtViewSpec.description.length).toBeGreaterThan(10);

    const { container } = render(<>{skewtViewSpec.render(makeViewProps())}</>);
    const svg = container.querySelector('svg[data-skewt-svg="true"]') as SVGSVGElement | null;
    expect(svg).not.toBeNull();
    assertNoNaNInSvg(svg!);
  });

  it.each<[UnitSystem, ThemeMode]>([
    ['metric', 'light'],
    ['metric', 'dark'],
    ['aviation', 'light'],
    ['aviation', 'dark'],
  ])(
    'renders T, Td, parcel ascent, 0°C, HSURF, Hcrit (MSL & AGL), LCL, and wind barbs without NaN in %s / %s',
    (units, theme) => {
      const { container } = render(<SkewTSvg {...makeViewProps({ units, theme })} />);
      const svg = container.querySelector('svg[data-skewt-svg="true"]') as SVGSVGElement | null;
      expect(svg).not.toBeNull();
      expect(svg!.getAttribute('role')).toBe('img');
      expect(svg!.getAttribute('aria-label')).toMatch(/Skew-T Log-P/i);
      expect(svg!.querySelector('title')?.textContent).toMatch(/Samedan/i);
      assertNoNaNInSvg(svg!);

      // Core thermodynamic layers present with real geometry
      const tCurve = svg!.querySelector('[data-skewt-element="t-curve"]');
      const tdCurve = svg!.querySelector('[data-skewt-element="td-curve"]');
      const parcelCurve = svg!.querySelector('[data-skewt-element="parcel-curve"]');
      const zeroIsotherm = svg!.querySelector('[data-skewt-element="zero-isotherm"]');
      const zeroLevel = svg!.querySelector('[data-skewt-element="zero-level"]');
      const hsurfMask = svg!.querySelector('[data-skewt-element="hsurf-mask"]');
      const hcritMarker = svg!.querySelector('[data-skewt-element="hcrit-marker"]');
      const lclMarker = svg!.querySelector('[data-skewt-element="lcl-marker"]');
      const windBarbs = svg!.querySelectorAll('[data-skewt-element="wind-barb"]');
      const dryAdiabats = svg!.querySelectorAll('[data-skewt-element="dry-adiabat"]');

      expect(tCurve?.getAttribute('points')?.split(' ').length).toBeGreaterThanOrEqual(8);
      expect(tdCurve?.getAttribute('points')?.split(' ').length).toBeGreaterThanOrEqual(8);
      expect(parcelCurve?.getAttribute('points')?.split(' ').length).toBeGreaterThanOrEqual(4);
      expect(zeroIsotherm).not.toBeNull();
      expect(zeroLevel).not.toBeNull();
      expect(hsurfMask).not.toBeNull();
      expect(hcritMarker).not.toBeNull();
      expect(lclMarker).not.toBeNull();
      expect(windBarbs.length).toBeGreaterThanOrEqual(4);
      expect(dryAdiabats.length).toBeGreaterThanOrEqual(6);

      // Verify Hcrit displays both MSL and AGL in active units
      const hcritText = hcritMarker!.textContent ?? '';
      expect(hcritText).toContain('Hcrit');
      expect(hcritText).toContain('MSL');
      expect(hcritText).toContain('AGL');

      const fullText = container.textContent ?? '';
      if (units === 'aviation') {
        expect(fullText).toContain('hPa · °C · kt');
        expect(hcritText).toContain('ft');
        expect(hsurfMask!.textContent).toContain('ft');
        expect(lclMarker!.textContent).toContain('ft');
      } else {
        expect(fullText).toContain('hPa · °C · km/h');
        expect(hcritText).toContain('m');
        expect(hsurfMask!.textContent).toContain('m');
        expect(lclMarker!.textContent).toContain('m');
      }

      // Theme-specific T stroke color matches Light vs Dark styling
      const expectedTempStroke = theme === 'dark' ? '#f87171' : '#dc2626';
      expect(tCurve?.getAttribute('stroke')).toBe(expectedTempStroke);
    },
  );

  it('renders calm circle (0 kt), full+half feathers (15 kt), and pennant+half feather (55 kt) on the SVG wind rail', () => {
    const baseProfile = makeSample25LevelProfile();
    const uMs = [...baseProfile.u_ms];
    const vMs = [...baseProfile.v_ms];

    // Pin mandatory levels 850 hPa -> 0 kt (calm), 700 hPa -> 15 kt (full+half), 500 hPa -> 55 kt (pennant+half)
    const idx850 = baseProfile.p_hpa.indexOf(850);
    const idx700 = baseProfile.p_hpa.indexOf(700);
    const idx500 = baseProfile.p_hpa.indexOf(500);
    expect(idx850).toBeGreaterThanOrEqual(0);
    expect(idx700).toBeGreaterThanOrEqual(0);
    expect(idx500).toBeGreaterThanOrEqual(0);

    uMs[idx850] = 0;
    vMs[idx850] = 0;

    const w15 = makeUvFromSpeedKtAndDir(15, 250);
    uMs[idx700] = w15.u;
    vMs[idx700] = w15.v;

    const w55 = makeUvFromSpeedKtAndDir(55, 270);
    uMs[idx500] = w55.u;
    vMs[idx500] = w55.v;

    const analysis = makeSampleAnalysis(
      { u_ms: uMs, v_ms: vMs },
      { hsurf_m: 415 }, // Flatland station so 850, 700, and 500 hPa are all above ground
    );

    const { container } = render(<SkewTSvg {...makeViewProps({ analysis, units: 'aviation' })} />);
    const svg = container.querySelector('svg[data-skewt-svg="true"]') as SVGSVGElement;
    assertNoNaNInSvg(svg);

    const barb850 = svg.querySelector('[data-skewt-element="wind-barb"][data-pressure-hpa="850"]');
    const barb700 = svg.querySelector('[data-skewt-element="wind-barb"][data-pressure-hpa="700"]');
    const barb500 = svg.querySelector('[data-skewt-element="wind-barb"][data-pressure-hpa="500"]');

    expect(barb850).not.toBeNull();
    expect(barb850!.getAttribute('data-barb-kind')).toBe('calm');
    expect(barb850!.querySelectorAll('[data-barb-part="calm"]').length).toBeGreaterThanOrEqual(1);
    expect(barb850!.querySelectorAll('[data-barb-part="staff"]')).toHaveLength(0);
    expect(barb850!.querySelector('title')?.textContent).toMatch(/Calm/i);

    expect(barb700).not.toBeNull();
    expect(barb700!.getAttribute('data-barb-kind')).toBe('barbed');
    expect(barb700!.querySelectorAll('[data-barb-part="pennant"]')).toHaveLength(0);
    expect(barb700!.querySelectorAll('[data-barb-part="full-feather"]')).toHaveLength(1);
    expect(barb700!.querySelectorAll('[data-barb-part="half-feather"]')).toHaveLength(1);

    expect(barb500).not.toBeNull();
    expect(barb500!.getAttribute('data-barb-kind')).toBe('barbed');
    expect(barb500!.querySelectorAll('[data-barb-part="pennant"]')).toHaveLength(1);
    expect(barb500!.querySelectorAll('[data-barb-part="full-feather"]')).toHaveLength(0);
    expect(barb500!.querySelectorAll('[data-barb-part="half-feather"]')).toHaveLength(1);
  });

  it('handles loading, error (with retry callback), null analysis, out-of-domain, and missing-hour states cleanly', () => {
    const onRetry = vi.fn();

    const { rerender } = render(
      <SkewTSvg {...makeViewProps({ analysis: null, loading: true, error: null })} />,
    );
    expect(screen.getByRole('status').textContent).toMatch(/loading/i);

    rerender(
      <SkewTSvg
        {...makeViewProps({ analysis: null, loading: false, error: 'Sounding fetch failed', onRetry })}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Sounding fetch failed');
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<SkewTSvg {...makeViewProps({ analysis: null, loading: false, error: null })} />);
    expect(screen.getByText(/select a point/i)).toBeTruthy();

    rerender(
      <SkewTSvg
        {...makeViewProps({
          analysis: makeSampleAnalysis({}, { inside_domain: false }),
        })}
      />,
    );
    expect(screen.getByText(/outside the Alpine forecast domain/i)).toBeTruthy();

    rerender(<SkewTSvg {...makeViewProps({ hour: 19 })} />);
    expect(screen.getByText(/no sounding profile/i)).toBeTruthy();
  });

  it('supports bottom dock mode, arbitrary coordinates without airfield, and extreme terrain elevations without NaN', () => {
    const seaLevelAnalysis = makeSampleAnalysis(
      { lcl_m: 1200, hcrit_msl_m: 1800, zero_lvl_m: 2600 },
      { hsurf_m: 0, airfield: undefined },
    );
    const { container, rerender } = render(
      <SkewTSvg {...makeViewProps({ analysis: seaLevelAnalysis, dockMode: 'bottom', hour: 14 })} />,
    );
    const svgSea = container.querySelector('svg[data-skewt-svg="true"]') as SVGSVGElement;
    assertNoNaNInSvg(svgSea);
    expect(svgSea.querySelector('title')?.textContent).toContain('46.53°N, 9.88°E');
    expect(container.querySelector('[data-skewt-view="true"]')?.getAttribute('data-dock')).toBe('bottom');

    // High Alpine morning inversion (hsurf = 2500 m, weak Hcrit = 2650 m -> 150 m AGL)
    const highMorningAnalysis = makeSampleAnalysis(
      { hour: 8, lcl_m: 3800, hcrit_msl_m: 2650, zero_lvl_m: 2900 },
      { hsurf_m: 2500 },
    );
    rerender(
      <SkewTSvg {...makeViewProps({ analysis: highMorningAnalysis, hour: 8, units: 'aviation', theme: 'dark' })} />,
    );
    const svgHigh = container.querySelector('svg[data-skewt-svg="true"]') as SVGSVGElement;
    assertNoNaNInSvg(svgHigh);
    expect(container.textContent).toContain('Morning inversion');
    expect(container.textContent).toContain('stable BL');
  });

  it('generates distinct clipPath IDs when two SkewTSvg instances mount simultaneously', () => {
    const { container } = render(
      <>
        <SkewTSvg {...makeViewProps({ theme: 'light' })} />
        <SkewTSvg {...makeViewProps({ theme: 'dark' })} />
      </>,
    );
    const clips = Array.from(container.querySelectorAll('clipPath')).map((el) => el.id);
    expect(clips).toHaveLength(2);
    expect(clips[0]).not.toBe(clips[1]);
  });

  it('maintains strict import boundaries with zero dependency on src/data/ or src/state/', () => {
    const proc = (globalThis as { process?: NodeProcessLike }).process;
    const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
    const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
    expect(proc).toBeDefined();
    expect(fs).toBeDefined();
    expect(path).toBeDefined();
    const files = ['skewtMath.ts', 'SkewTSvg.tsx', 'index.ts'];
    for (const file of files) {
      const fullPath = path!.resolve(proc!.cwd(), 'src/inspector/skewt', file);
      const src = fs!.readFileSync(fullPath, 'utf8');
      expect(src, `${file} must not import from data/`).not.toMatch(/from\s+['"][^'"]*\/data(?:\/|['"])/);
      expect(src, `${file} must not import from state/`).not.toMatch(/from\s+['"][^'"]*\/state(?:\/|['"])/);
    }
  });

  it('renders fluid SVG with preserveAspectRatio="xMidYMid meet" and zero legacy 320px/260px height caps across side and bottom docks', () => {
    const { container, rerender } = render(<SkewTSvg {...makeViewProps({ dockMode: 'side' })} />);
    const sideSvg = container.querySelector('svg[data-skewt-svg="true"]') as SVGSVGElement;
    expect(sideSvg.getAttribute('class')).toContain('skewt-svg');
    expect(sideSvg.getAttribute('viewBox')).toBe('0 0 388 286');
    expect(sideSvg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(sideSvg.getAttribute('style')).toBeNull();

    rerender(<SkewTSvg {...makeViewProps({ dockMode: 'bottom', theme: 'dark' })} />);
    const bottomSvg = container.querySelector('svg[data-skewt-svg="true"]') as SVGSVGElement;
    expect(bottomSvg.getAttribute('class')).toContain('skewt-svg');
    expect(bottomSvg.getAttribute('viewBox')).toBe('0 0 388 286');
    expect(bottomSvg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(bottomSvg.getAttribute('style')).toBeNull();
  });

  it('imports skewt.css and enforces fluid Side-dock aspect ratio, Bottom-dock height-bounded flex scaling, and zero legacy height caps', () => {
    const proc = (globalThis as { process?: NodeProcessLike }).process;
    const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
    const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
    expect(proc && fs && path).toBeTruthy();

    const tsx = fs!.readFileSync(path!.resolve(proc!.cwd(), 'src/inspector/skewt/SkewTSvg.tsx'), 'utf8');
    expect(tsx).toMatch(/import\s+['"]\.\/skewt\.css['"]/);
    expect(tsx).not.toMatch(/maxHeight:\s*dockMode|['"]320px['"]|['"]260px['"]/);

    const css = fs!.readFileSync(path!.resolve(proc!.cwd(), 'src/inspector/skewt/skewt.css'), 'utf8');

    // Zero legacy hardcoded height caps (320px, 260px, 198px)
    expect(css).not.toMatch(/\b(?:max-)?height:\s*(?:320|260|198)px\b/);

    // Fluid Side-dock SVG scaling matching live viewBox (388 / 286)
    expect(css).toMatch(
      /\.skewt-svg\s*\{[^}]*width:\s*100%;[^}]*height:\s*auto;[^}]*aspect-ratio:\s*388\s*\/\s*286;[^}]*max-height:\s*min\(72vh,\s*680px\);[^}]*display:\s*block;/s,
    );

    // Bottom-dock flex-fill container and safe 135px SVG floor keyed on .inspector-dock[data-dock="bottom"]
    expect(css).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.skewt-view[^{]*\{[^}]*flex:\s*1\s+1\s+0;[^}]*min-height:\s*0;/s,
    );
    expect(css).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.skewt-chart-card[^{]*\{[^}]*flex:\s*1\s+1\s+0;[^}]*min-height:\s*min-content;/s,
    );
    expect(css).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.skewt-svg[^{]*\{[^}]*flex:\s*1\s+1\s+0;[^}]*min-height:\s*135px;[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*max-height:\s*100%;/s,
    );

    // Mobile <= 720px reverts Bottom-dock SVG to auto-height aspect-ratio flow without desktop min-height floor
    const mobileBlockMatch = css.match(/@media\s*\(max-width:\s*720px\)\s*\{([\s\S]*)\}\s*$/);
    expect(mobileBlockMatch, 'Expected @media (max-width: 720px) block in skewt.css').not.toBeNull();
    expect(mobileBlockMatch![1]).toMatch(
      /\.inspector-dock\[data-dock="bottom"\]\s+\.skewt-svg[^{]*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*min-height:\s*0;[^}]*height:\s*auto;[^}]*aspect-ratio:\s*388\s*\/\s*286;/s,
    );

    // Pane-scoped unnamed container query for Skew-T KPIs (never targeting named inspector-dock)
    const kpiRuleMatch = css.match(/\.skewt-kpis\s*\{([^}]*)\}/);
    expect(kpiRuleMatch).not.toBeNull();
    expect(kpiRuleMatch![1]).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(kpiRuleMatch![1]).not.toMatch(/container-type/);
    expect(css).not.toMatch(/@container\s+inspector-dock/);
    expect(css).toMatch(
      /@container\s*\(\s*min-width:\s*580px\s*\)\s*\{\s*\.skewt-kpis\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\);/s,
    );
  });
});
