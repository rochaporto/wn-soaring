import { describe, expect, it } from 'vitest';
import type { SkewTProfile } from '../../contracts/forecast';
import { CANONICAL_AIRFIELDS, DAYLIGHT_HOURS, DOMAIN_BOUNDS, getAirfieldById } from '../../domain/geo';
import {
  PRESSURE_LEVELS_HPA,
  altitudeMToPressureHpa,
  generateDiurnalSounding,
  pressureHpaToAltitudeM,
} from './index';
import type { SoundingInput, SoundingProfile } from './index';

function windSpeedMs(u: number, v: number): number {
  return Math.hypot(u, v);
}

function windDirectionDeg(u: number, v: number): number {
  return ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
}

function requireAirfield(id: string) {
  const af = getAirfieldById(id);
  if (!af) throw new Error(`Missing canonical airfield ${id}`);
  return af;
}

describe('PRESSURE_LEVELS_HPA and ISA barometric conversions', () => {
  it('defines 25 strictly descending frozen pressure levels spanning 1000..300 hPa', () => {
    expect(PRESSURE_LEVELS_HPA).toHaveLength(25);
    expect(Object.isFrozen(PRESSURE_LEVELS_HPA)).toBe(true);
    expect(PRESSURE_LEVELS_HPA[0]).toBe(1000);
    expect(PRESSURE_LEVELS_HPA[PRESSURE_LEVELS_HPA.length - 1]).toBe(300);

    for (let i = 0; i < PRESSURE_LEVELS_HPA.length - 1; i++) {
      expect(PRESSURE_LEVELS_HPA[i]).toBeGreaterThan(PRESSURE_LEVELS_HPA[i + 1]);
    }

    for (const mandatory of [1000, 925, 850, 700, 500, 400, 300]) {
      expect(PRESSURE_LEVELS_HPA).toContain(mandatory);
    }
  });

  it('round-trips ISA pressure and altitude cleanly and rejects invalid inputs', () => {
    expect(pressureHpaToAltitudeM(1013.25)).toBeCloseTo(0, 4);
    expect(pressureHpaToAltitudeM(850)).toBeCloseTo(1457.3, 0);
    expect(pressureHpaToAltitudeM(700)).toBeCloseTo(3012.2, 0);
    expect(pressureHpaToAltitudeM(500)).toBeCloseTo(5574.4, 0);
    expect(pressureHpaToAltitudeM(300)).toBeCloseTo(9163.9, 0);

    for (const p of PRESSURE_LEVELS_HPA) {
      const alt = pressureHpaToAltitudeM(p);
      expect(altitudeMToPressureHpa(alt)).toBeCloseTo(p, 8);
    }

    expect(() => pressureHpaToAltitudeM(0)).toThrow(RangeError);
    expect(() => pressureHpaToAltitudeM(-50)).toThrow(RangeError);
    expect(() => pressureHpaToAltitudeM(Number.NaN)).toThrow(RangeError);
    expect(() => pressureHpaToAltitudeM(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => altitudeMToPressureHpa(-1500)).toThrow(RangeError);
    expect(() => altitudeMToPressureHpa(45000)).toThrow(RangeError);
    expect(() => altitudeMToPressureHpa(Number.NaN)).toThrow(RangeError);
  });
});

describe('generateDiurnalSounding structural & thermodynamic invariants', () => {
  it('returns 25 valid levels with td_c <= t_c and finite metrics for all canonical airfields and daylight hours', () => {
    for (const af of CANONICAL_AIRFIELDS) {
      for (const hour of DAYLIGHT_HOURS) {
        const diurnal = Math.max(0, Math.sin(((hour - 8) / 11) * Math.PI));
        const wstar_ms = Number((0.2 + diurnal * 2.6).toFixed(2));
        const hcrit_msl_m = Math.round(af.elev_m + 220 + diurnal * 1650);

        const profile: SoundingProfile = generateDiurnalSounding({
          lat: af.lat,
          lng: af.lng,
          hsurf_m: af.elev_m,
          day: 0,
          hour,
          wstar_ms,
          hcrit_msl_m,
        });

        // Structural compatibility with SkewTProfile contract
        const asContract: SkewTProfile = profile;
        expect(asContract.hour).toBe(hour);
        expect(profile.p_hpa).toHaveLength(25);
        expect(profile.alt_m).toHaveLength(25);
        expect(profile.t_c).toHaveLength(25);
        expect(profile.td_c).toHaveLength(25);
        expect(profile.u_ms).toHaveLength(25);
        expect(profile.v_ms).toHaveLength(25);

        expect(profile.p_hpa).toEqual([...PRESSURE_LEVELS_HPA]);
        expect(Number.isFinite(profile.lcl_m)).toBe(true);
        expect(Number.isFinite(profile.zero_lvl_m)).toBe(true);
        expect(Number.isFinite(profile.hcrit_msl_m)).toBe(true);
        expect(Number.isFinite(profile.bl_wind_kt)).toBe(true);
        expect(Number.isFinite(profile.bl_wind_dir_deg)).toBe(true);
        expect(profile.lcl_m).toBeGreaterThanOrEqual(af.elev_m);
        expect(profile.zero_lvl_m).toBeGreaterThanOrEqual(0);
        expect(profile.hcrit_msl_m).toBeGreaterThanOrEqual(af.elev_m);
        expect(profile.bl_wind_kt).toBeGreaterThanOrEqual(0);
        expect(profile.bl_wind_dir_deg).toBeGreaterThanOrEqual(0);
        expect(profile.bl_wind_dir_deg).toBeLessThan(360);

        for (let i = 0; i < 25; i++) {
          expect(Number.isFinite(profile.alt_m[i])).toBe(true);
          expect(Number.isFinite(profile.t_c[i])).toBe(true);
          expect(Number.isFinite(profile.td_c[i])).toBe(true);
          expect(Number.isFinite(profile.u_ms[i])).toBe(true);
          expect(Number.isFinite(profile.v_ms[i])).toBe(true);
          expect(profile.td_c[i]).toBeLessThanOrEqual(profile.t_c[i]);
          if (i < 24) {
            expect(profile.alt_m[i]).toBeLessThan(profile.alt_m[i + 1]);
          }
        }
      }
    }
  });

  it('satisfies all 25-level invariants across all 5 forecast days and domain corners', () => {
    const corners = [
      { lat: DOMAIN_BOUNDS.south, lng: DOMAIN_BOUNDS.west, hsurf_m: 320 },
      { lat: DOMAIN_BOUNDS.north, lng: DOMAIN_BOUNDS.east, hsurf_m: 650 },
      { lat: 46.55, lng: 7.98, hsurf_m: 2600 },
    ];
    for (const pt of corners) {
      for (let day = 0; day <= 4; day++) {
        const profile = generateDiurnalSounding({
          lat: pt.lat,
          lng: pt.lng,
          hsurf_m: pt.hsurf_m,
          day,
          hour: 14,
          wstar_ms: 2.4,
          hcrit_msl_m: pt.hsurf_m + 1500,
        });
        expect(profile.p_hpa).toHaveLength(25);
        for (let i = 0; i < 25; i++) {
          expect(profile.td_c[i]).toBeLessThanOrEqual(profile.t_c[i]);
        }
        expect(Number.isFinite(profile.lcl_m)).toBe(true);
        expect(Number.isFinite(profile.zero_lvl_m)).toBe(true);
      }
    }
  });
});

describe('Alpine diurnal BL evolution at LSZS (1707 m)', () => {
  const lszs = requireAirfield('LSZS');
  const idx800 = PRESSURE_LEVELS_HPA.indexOf(800);
  const idx775 = PRESSURE_LEVELS_HPA.indexOf(775);
  const idx500 = PRESSURE_LEVELS_HPA.indexOf(500);
  const idx300 = PRESSURE_LEVELS_HPA.indexOf(300);

  it('shows morning surface inversion at 08:00 progressively burning off through 09:00..10:00 into a 14:00 dry-adiabatic BL', () => {
    const s08 = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 8,
      wstar_ms: 0.3,
      hcrit_msl_m: 1950,
    });
    const s09 = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 9,
      wstar_ms: 0.7,
      hcrit_msl_m: 2150,
    });
    const s10 = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 10,
      wstar_ms: 1.4,
      hcrit_msl_m: 2550,
    });
    const s14 = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 14,
      wstar_ms: 2.8,
      hcrit_msl_m: 3400,
    });

    // At 08:00, low levels above LSZS (800 hPa -> 775 hPa) exhibit a real temperature inversion (dT/dz > 0)
    const inv08 = s08.t_c[idx775] - s08.t_c[idx800];
    const inv09 = s09.t_c[idx775] - s09.t_c[idx800];
    const inv10 = s10.t_c[idx775] - s10.t_c[idx800];
    const inv14 = s14.t_c[idx775] - s14.t_c[idx800];

    expect(inv08).toBeGreaterThan(1.0);
    expect(inv09).toBeGreaterThan(0);
    expect(inv09).toBeLessThan(inv08);
    expect(inv10).toBeLessThan(0);
    expect(inv14).toBeLessThan(inv10);

    // Low-level air warms monotonically through the morning into the 14:00 peak
    expect(s08.t_c[idx800]).toBeLessThan(s09.t_c[idx800]);
    expect(s09.t_c[idx800]).toBeLessThan(s10.t_c[idx800]);
    expect(s10.t_c[idx800]).toBeLessThan(s14.t_c[idx800]);

    // Inside the 14:00 convective BL (between hsurf_m and hcrit_msl_m = 3400 m), lapse rate is dry-adiabatic (~9.8 °C/km)
    const blIndices: number[] = [];
    for (let i = 0; i < 25; i++) {
      if (s14.alt_m[i] > lszs.elev_m && s14.alt_m[i] <= 3400) {
        blIndices.push(i);
      }
    }
    expect(blIndices.length).toBeGreaterThanOrEqual(5);
    for (let k = 0; k < blIndices.length - 1; k++) {
      const a = blIndices[k];
      const b = blIndices[k + 1];
      const dzKm = (s14.alt_m[b] - s14.alt_m[a]) / 1000;
      const lapseCPerKm = -(s14.t_c[b] - s14.t_c[a]) / dzKm;
      expect(lapseCPerKm).toBeGreaterThan(9.4);
      expect(lapseCPerKm).toBeLessThan(10.2);
    }

    // Free troposphere aloft (500 hPa and 300 hPa) remains nearly invariant diurnally
    expect(Math.abs(s14.t_c[idx500] - s08.t_c[idx500])).toBeLessThan(0.6);
    expect(Math.abs(s14.t_c[idx300] - s08.t_c[idx300])).toBeLessThan(0.6);
  });

  it('produces a capping inversion and moisture drop directly above hcrit_msl_m across phase alignments', () => {
    for (const hcrit of [3310, 3400, 3440, 3580]) {
      const s14 = generateDiurnalSounding({
        lat: lszs.lat,
        lng: lszs.lng,
        hsurf_m: lszs.elev_m,
        day: 0,
        hour: 14,
        wstar_ms: 2.8,
        hcrit_msl_m: hcrit,
      });

      // Find the level immediately below and immediately above hcrit
      const idxAbove = s14.alt_m.findIndex((alt) => alt > hcrit);
      expect(idxAbove).toBeGreaterThan(0);
      expect(idxAbove).toBeLessThan(23);

      // A genuine temperature reversal (capping inversion) appears right at or immediately above hcrit
      const capRiseHere = s14.t_c[idxAbove] - s14.t_c[idxAbove - 1];
      const capRiseNext = s14.t_c[idxAbove + 1] - s14.t_c[idxAbove];
      expect(Math.max(capRiseHere, capRiseNext)).toBeGreaterThan(0.2);

      // Dry free-troposphere air above cap has noticeably wider dewpoint depression than BL top
      const blSpread = s14.t_c[idxAbove - 1] - s14.td_c[idxAbove - 1];
      const aboveCapSpread = s14.t_c[idxAbove + 1] - s14.td_c[idxAbove + 1];
      expect(aboveCapSpread).toBeGreaterThan(blSpread + 2.0);
    }
  });

  it('shows late-evening surface stabilization at 19:00 compared to 14:00 peak', () => {
    const s14 = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 14,
      wstar_ms: 2.8,
      hcrit_msl_m: 3400,
    });
    const s19 = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 19,
      wstar_ms: 0.4,
      hcrit_msl_m: 2600,
    });
    expect(s19.t_c[idx800]).toBeLessThan(s14.t_c[idx800]);
  });

  it('also shows morning inversion burn-off into dry-adiabatic BL at low-elevation flatland airfield LSZX (415 m)', () => {
    const lszx = requireAirfield('LSZX');
    const idx950 = PRESSURE_LEVELS_HPA.indexOf(950);
    const idx925 = PRESSURE_LEVELS_HPA.indexOf(925);
    const s08 = generateDiurnalSounding({
      lat: lszx.lat,
      lng: lszx.lng,
      hsurf_m: lszx.elev_m,
      day: 0,
      hour: 8,
      wstar_ms: 0.25,
      hcrit_msl_m: 700,
    });
    const s14 = generateDiurnalSounding({
      lat: lszx.lat,
      lng: lszx.lng,
      hsurf_m: lszx.elev_m,
      day: 0,
      hour: 14,
      wstar_ms: 2.2,
      hcrit_msl_m: 2400,
    });

    // At 08:00, 950 -> 925 hPa (540 m -> 762 m) shows positive morning inversion
    expect(s08.t_c[idx925]).toBeGreaterThan(s08.t_c[idx950]);
    // At 14:00, same layer is dry-adiabatic (~9.8 °C/km)
    const dzKm = (s14.alt_m[idx925] - s14.alt_m[idx950]) / 1000;
    const lapse14 = -(s14.t_c[idx925] - s14.t_c[idx950]) / dzKm;
    expect(lapse14).toBeGreaterThan(9.4);
    expect(lapse14).toBeLessThan(10.2);
  });
});

describe('LCL, freezing level (0 °C), and vertical wind shear physics', () => {
  const lszs = requireAirfield('LSZS');
  const lszx = requireAirfield('LSZX');

  it('computes physically consistent LCL rising with afternoon drying and thermal strength', () => {
    const morning = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 8,
      wstar_ms: 0.3,
      hcrit_msl_m: 1950,
    });
    const weakAfternoon = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 14,
      wstar_ms: 0.4,
      hcrit_msl_m: 2300,
    });
    const strongAfternoon = generateDiurnalSounding({
      lat: lszs.lat,
      lng: lszs.lng,
      hsurf_m: lszs.elev_m,
      day: 0,
      hour: 14,
      wstar_ms: 3.0,
      hcrit_msl_m: 3500,
    });

    expect(strongAfternoon.lcl_m).toBeGreaterThan(morning.lcl_m);
    expect(strongAfternoon.lcl_m).toBeGreaterThan(weakAfternoon.lcl_m);
    expect(strongAfternoon.lcl_m).toBeGreaterThan(lszs.elev_m + 1000);
    expect(strongAfternoon.lcl_m).toBeLessThan(5500);
  });

  it('places zero_lvl_m consistently with the 0 °C isotherm crossing of the profile and responds to synoptic day', () => {
    const warmDay = generateDiurnalSounding({
      lat: lszx.lat,
      lng: lszx.lng,
      hsurf_m: lszx.elev_m,
      day: 3,
      hour: 14,
      wstar_ms: 2.8,
      hcrit_msl_m: 2800,
    });
    const coolDay = generateDiurnalSounding({
      lat: lszx.lat,
      lng: lszx.lng,
      hsurf_m: lszx.elev_m,
      day: 4,
      hour: 14,
      wstar_ms: 1.4,
      hcrit_msl_m: 2100,
    });

    expect(warmDay.zero_lvl_m).toBeGreaterThan(coolDay.zero_lvl_m);

    for (const prof of [warmDay, coolDay]) {
      // Every level strictly above zero_lvl_m + 1 m must be below freezing (< 0 °C)
      for (let i = 0; i < 25; i++) {
        if (prof.alt_m[i] > prof.zero_lvl_m + 1) {
          expect(prof.t_c[i]).toBeLessThan(0);
        }
      }
      // Find highest crossing from >= 0 to < 0 and verify zero_lvl_m lies inside that bracket
      let bracketIdx = -1;
      for (let i = 23; i >= 0; i--) {
        if (prof.t_c[i] >= 0 && prof.t_c[i + 1] < 0) {
          bracketIdx = i;
          break;
        }
      }
      expect(bracketIdx).toBeGreaterThanOrEqual(0);
      expect(prof.zero_lvl_m).toBeGreaterThanOrEqual(prof.alt_m[bracketIdx]);
      expect(prof.zero_lvl_m).toBeLessThanOrEqual(prof.alt_m[bracketIdx + 1]);
    }
  });

  it('exhibits vertical wind speed shear and Northern-Hemisphere veering consistent with BL wind summary', () => {
    const prof = generateDiurnalSounding({
      lat: lszx.lat,
      lng: lszx.lng,
      hsurf_m: lszx.elev_m,
      day: 1,
      hour: 14,
      wstar_ms: 2.4,
      hcrit_msl_m: 2400,
    });

    const i850 = PRESSURE_LEVELS_HPA.indexOf(850);
    const i700 = PRESSURE_LEVELS_HPA.indexOf(700);
    const i500 = PRESSURE_LEVELS_HPA.indexOf(500);
    const i300 = PRESSURE_LEVELS_HPA.indexOf(300);

    const spd850 = windSpeedMs(prof.u_ms[i850], prof.v_ms[i850]);
    const spd700 = windSpeedMs(prof.u_ms[i700], prof.v_ms[i700]);
    const spd500 = windSpeedMs(prof.u_ms[i500], prof.v_ms[i500]);
    const spd300 = windSpeedMs(prof.u_ms[i300], prof.v_ms[i300]);

    expect(spd850).toBeGreaterThan(1.5);
    expect(spd700).toBeGreaterThan(spd850);
    expect(spd500).toBeGreaterThan(spd700);
    expect(spd300).toBeGreaterThan(spd500);

    // Clockwise veering with height in the SW -> W/WNW sector
    const dir850 = windDirectionDeg(prof.u_ms[i850], prof.v_ms[i850]);
    const dir500 = windDirectionDeg(prof.u_ms[i500], prof.v_ms[i500]);
    const dir300 = windDirectionDeg(prof.u_ms[i300], prof.v_ms[i300]);
    expect(dir500).toBeGreaterThan(dir850);
    expect(dir300).toBeGreaterThan(dir500);

    // Verify bl_wind_kt and bl_wind_dir_deg match vector average of BL levels
    let sumU = 0;
    let sumV = 0;
    let count = 0;
    for (let i = 0; i < 25; i++) {
      if (prof.alt_m[i] >= lszx.elev_m && prof.alt_m[i] <= 2400) {
        sumU += prof.u_ms[i];
        sumV += prof.v_ms[i];
        count += 1;
      }
    }
    expect(count).toBeGreaterThan(0);
    const meanU = sumU / count;
    const meanV = sumV / count;
    const expectedKt = Math.hypot(meanU, meanV) * 1.94384;
    const expectedDir = windDirectionDeg(meanU, meanV);

    expect(prof.bl_wind_kt).toBeCloseTo(expectedKt, 0);
    const dirDiff = Math.abs(prof.bl_wind_dir_deg - expectedDir);
    expect(Math.min(dirDiff, 360 - dirDiff)).toBeLessThanOrEqual(1.5);
  });
});

describe('determinism, purity, stale cycle flag, and boundary/negative validation', () => {
  const baseInput: SoundingInput = {
    lat: 46.53,
    lng: 9.88,
    hsurf_m: 1707,
    day: 0,
    hour: 14,
    wstar_ms: 2.6,
    hcrit_msl_m: 3350,
  };

  it('is 100% deterministic across repeated calls and immune to external array mutation', () => {
    const first = generateDiurnalSounding(baseInput);
    const second = generateDiurnalSounding({ ...baseInput });
    expect(second).toEqual(first);

    // Mutate arrays on returned object via cast and confirm next call is unaffected
    (first.t_c as number[])[0] = 999;
    (first.p_hpa as number[])[0] = -1;
    const third = generateDiurnalSounding(baseInput);
    expect(third).toEqual(second);
    expect(third.p_hpa[0]).toBe(1000);
  });

  it('treats stale: false identically to omitted stale and produces a valid distinct cycle when stale: true', () => {
    const omitted = generateDiurnalSounding(baseInput);
    const explicitFalse = generateDiurnalSounding({ ...baseInput, stale: false });
    const staleTrue = generateDiurnalSounding({ ...baseInput, stale: true });

    expect(explicitFalse).toEqual(omitted);
    expect(staleTrue).not.toEqual(omitted);
    expect(staleTrue.t_c).toHaveLength(25);
    for (let i = 0; i < 25; i++) {
      expect(staleTrue.td_c[i]).toBeLessThanOrEqual(staleTrue.t_c[i]);
    }
    expect(Number.isFinite(staleTrue.lcl_m)).toBe(true);
    expect(Number.isFinite(staleTrue.zero_lvl_m)).toBe(true);
  });

  it('handles zero-lift, below-surface hcrit, high-elevation sub-zero, and extreme boundary values safely', () => {
    const edgeCases: readonly SoundingInput[] = [
      { ...baseInput, day: 0, hour: 0, wstar_ms: 0, hcrit_msl_m: 1707 },
      { ...baseInput, day: 4, hour: 23, wstar_ms: 0, hcrit_msl_m: 0 },
      { ...baseInput, hsurf_m: 4500, day: 4, hour: 8, wstar_ms: 0, hcrit_msl_m: 4600 },
      { ...baseInput, hsurf_m: 200, day: 3, hour: 14, wstar_ms: 4.5, hcrit_msl_m: 4400 },
      { lat: -90, lng: -180, hsurf_m: -500, day: 0, hour: 12, wstar_ms: 20, hcrit_msl_m: 12000 },
      { lat: 90, lng: 180, hsurf_m: 9000, day: 4, hour: 12, wstar_ms: 0, hcrit_msl_m: 9000 },
    ];
    for (const input of edgeCases) {
      const prof = generateDiurnalSounding(input);
      expect(prof.p_hpa).toHaveLength(25);
      expect(Number.isFinite(prof.lcl_m)).toBe(true);
      expect(Number.isFinite(prof.zero_lvl_m)).toBe(true);
      expect(Number.isFinite(prof.bl_wind_kt)).toBe(true);
      expect(prof.bl_wind_dir_deg).toBeGreaterThanOrEqual(0);
      expect(prof.bl_wind_dir_deg).toBeLessThan(360);
      expect(prof.zero_lvl_m).toBeGreaterThanOrEqual(0);
      expect(prof.lcl_m).toBeGreaterThanOrEqual(input.hsurf_m);
      expect(prof.hcrit_msl_m).toBeGreaterThanOrEqual(input.hsurf_m);
      for (let i = 0; i < 25; i++) {
        expect(Number.isFinite(prof.t_c[i])).toBe(true);
        expect(Number.isFinite(prof.td_c[i])).toBe(true);
        expect(prof.td_c[i]).toBeLessThanOrEqual(prof.t_c[i]);
      }
    }
  });

  it('throws RangeError for invalid coordinates, terrain, day, hour, wstar, or hcrit inputs', () => {
    const invalidInputs: readonly SoundingInput[] = [
      { ...baseInput, lat: -90.1 },
      { ...baseInput, lat: 90.1 },
      { ...baseInput, lat: Number.NaN },
      { ...baseInput, lng: -180.1 },
      { ...baseInput, lng: 180.1 },
      { ...baseInput, lng: Number.POSITIVE_INFINITY },
      { ...baseInput, hsurf_m: -501 },
      { ...baseInput, hsurf_m: 9001 },
      { ...baseInput, hsurf_m: Number.NaN },
      { ...baseInput, day: -1 },
      { ...baseInput, day: 5 },
      { ...baseInput, day: 1.5 },
      { ...baseInput, hour: -1 },
      { ...baseInput, hour: 24 },
      { ...baseInput, hour: 12.5 },
      { ...baseInput, wstar_ms: -0.1 },
      { ...baseInput, wstar_ms: 20.1 },
      { ...baseInput, wstar_ms: Number.NaN },
      { ...baseInput, hcrit_msl_m: -501 },
      { ...baseInput, hcrit_msl_m: 12001 },
      { ...baseInput, hcrit_msl_m: Number.NaN },
    ];

    for (const bad of invalidInputs) {
      expect(() => generateDiurnalSounding(bad)).toThrow(RangeError);
    }
  });
});
