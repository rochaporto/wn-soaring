import type { SkewTProfile } from '../../contracts/forecast';

export interface SoundingInput {
  readonly lat: number;
  readonly lng: number;
  readonly hsurf_m: number;
  readonly day: number;
  readonly hour: number;
  readonly wstar_ms: number;
  readonly hcrit_msl_m: number;
  readonly stale?: boolean;
}

export type SoundingProfile = SkewTProfile;

export const PRESSURE_LEVELS_HPA: readonly number[] = Object.freeze([
  1000, 975, 950, 925, 900, 875, 850, 825, 800, 775, 750, 725, 700, 675, 650, 625, 600, 575, 550, 500, 450, 400, 375,
  350, 300,
]);

const ISA_P0_HPA = 1013.25;
const ISA_T0_K = 288.15;
const ISA_LAPSE_K_PER_M = 0.0065;
const ISA_EXPONENT = 5.2558761;

const GAMMA_DRY_C_PER_KM = 9.8;
const GAMMA_TD_BL_C_PER_KM = 1.8;
const GAMMA_FT_LOWER_C_PER_KM = 6.5;
const GAMMA_FT_UPPER_C_PER_KM = 7.0;
const GAMMA_TD_FT_LOWER_C_PER_KM = 7.2;
const GAMMA_TD_FT_UPPER_C_PER_KM = 7.8;
const UPPER_TROP_TRANSITION_M = 5500;
const ESPY_M_PER_C = 1000 / (GAMMA_DRY_C_PER_KM - GAMMA_TD_BL_C_PER_KM);
const MIN_DEWPOINT_DEPRESSION_C = 0.2;
const MS_TO_KT = 1.94384;

const CAP_RISE_M = 220;
const CAP_SHOULDER_M = 140;
const CAP_SHOULDER_LAPSE_C_PER_KM = 1.5;

const DAY_TEMP_OFFSET_C = [0.0, 0.9, 0.4, 1.8, -2.2] as const;
const DAY_SPREAD_OFFSET_C = [0.0, 1.2, -0.8, 1.8, -1.6] as const;
const DAY_WIND_SPEED_OFFSET_MS = [0.0, 1.0, 1.8, 2.5, 3.6] as const;
const DAY_WIND_DIR_OFFSET_DEG = [0, 6, 12, 18, 28] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function windDirFromUV(uMs: number, vMs: number): number {
  if (uMs === 0 && vMs === 0) return 0;
  return normalizeDeg((Math.atan2(-uMs, -vMs) * 180) / Math.PI);
}

export function pressureHpaToAltitudeM(pHpa: number): number {
  if (!Number.isFinite(pHpa) || pHpa <= 0) {
    throw new RangeError(`Invalid pressure (hPa): expected finite number > 0, got ${String(pHpa)}`);
  }
  return (ISA_T0_K / ISA_LAPSE_K_PER_M) * (1 - (pHpa / ISA_P0_HPA) ** (1 / ISA_EXPONENT));
}

export function altitudeMToPressureHpa(altM: number): number {
  if (!Number.isFinite(altM) || altM < -1000 || altM > 40000) {
    throw new RangeError(`Invalid altitude (m): expected finite number in [-1000, 40000], got ${String(altM)}`);
  }
  return ISA_P0_HPA * (1 - (ISA_LAPSE_K_PER_M * altM) / ISA_T0_K) ** ISA_EXPONENT;
}

function validateInput(input: SoundingInput): void {
  if (typeof input !== 'object' || input === null) {
    throw new RangeError('Invalid sounding input: expected non-null object');
  }
  if (!Number.isFinite(input.lat) || input.lat < -90 || input.lat > 90) {
    throw new RangeError(`Invalid lat: expected finite number in [-90, 90], got ${String(input.lat)}`);
  }
  if (!Number.isFinite(input.lng) || input.lng < -180 || input.lng > 180) {
    throw new RangeError(`Invalid lng: expected finite number in [-180, 180], got ${String(input.lng)}`);
  }
  if (!Number.isFinite(input.hsurf_m) || input.hsurf_m < -500 || input.hsurf_m > 9000) {
    throw new RangeError(`Invalid hsurf_m: expected finite number in [-500, 9000], got ${String(input.hsurf_m)}`);
  }
  if (!Number.isInteger(input.day) || input.day < 0 || input.day > 4) {
    throw new RangeError(`Invalid day: expected integer in [0, 4], got ${String(input.day)}`);
  }
  if (!Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23) {
    throw new RangeError(`Invalid hour: expected integer in [0, 23], got ${String(input.hour)}`);
  }
  if (!Number.isFinite(input.wstar_ms) || input.wstar_ms < 0 || input.wstar_ms > 20) {
    throw new RangeError(`Invalid wstar_ms: expected finite number in [0, 20], got ${String(input.wstar_ms)}`);
  }
  if (!Number.isFinite(input.hcrit_msl_m) || input.hcrit_msl_m < -500 || input.hcrit_msl_m > 12000) {
    throw new RangeError(
      `Invalid hcrit_msl_m: expected finite number in [-500, 12000], got ${String(input.hcrit_msl_m)}`,
    );
  }
  if (input.stale !== undefined && typeof input.stale !== 'boolean') {
    throw new RangeError(`Invalid stale flag: expected boolean or undefined, got ${String(input.stale)}`);
  }
}

function tFreeTrop(zM: number, tSyn0: number): number {
  if (zM <= UPPER_TROP_TRANSITION_M) {
    return tSyn0 - (zM / 1000) * GAMMA_FT_LOWER_C_PER_KM;
  }
  const tAtTransition = tSyn0 - (UPPER_TROP_TRANSITION_M / 1000) * GAMMA_FT_LOWER_C_PER_KM;
  return tAtTransition - ((zM - UPPER_TROP_TRANSITION_M) / 1000) * GAMMA_FT_UPPER_C_PER_KM;
}

function freeTropTdDrop(zStartM: number, zEndM: number): number {
  if (zEndM <= zStartM) return 0;
  if (zEndM <= UPPER_TROP_TRANSITION_M) {
    return ((zEndM - zStartM) / 1000) * GAMMA_TD_FT_LOWER_C_PER_KM;
  }
  if (zStartM >= UPPER_TROP_TRANSITION_M) {
    return ((zEndM - zStartM) / 1000) * GAMMA_TD_FT_UPPER_C_PER_KM;
  }
  const lowerKm = (UPPER_TROP_TRANSITION_M - zStartM) / 1000;
  const upperKm = (zEndM - UPPER_TROP_TRANSITION_M) / 1000;
  return lowerKm * GAMMA_TD_FT_LOWER_C_PER_KM + upperKm * GAMMA_TD_FT_UPPER_C_PER_KM;
}

function morningInversionWeight(hour: number): number {
  if (hour <= 8) return 1.0;
  if (hour === 9) return 0.45;
  return 0.0;
}

function eveningStabilizationWeight(hour: number): number {
  if (hour <= 17) return 0.0;
  if (hour === 18) return 0.2;
  if (hour === 19) return 0.55;
  return 0.85;
}

function computeZeroLevelM(altM: readonly number[], tC: readonly number[]): number {
  for (let i = altM.length - 2; i >= 0; i--) {
    const tLow = tC[i];
    const tHigh = tC[i + 1];
    if (tLow >= 0 && tHigh < 0) {
      const frac = tLow / (tLow - tHigh);
      return Math.max(0, Math.round(altM[i] + frac * (altM[i + 1] - altM[i])));
    }
  }
  if (tC[0] < 0) return 0;
  const lastIdx = altM.length - 1;
  return Math.max(0, Math.round(altM[lastIdx] + (tC[lastIdx] / GAMMA_FT_UPPER_C_PER_KM) * 1000));
}

export function generateDiurnalSounding(input: SoundingInput): SoundingProfile {
  validateInput(input);

  const { lat, lng, hsurf_m, day, hour, wstar_ms } = input;
  const isStale = input.stale === true;
  const effectiveHcritM = Math.max(hsurf_m, input.hcrit_msl_m);
  const blDepthM = effectiveHcritM - hsurf_m;

  const tSyn0 =
    24.2 +
    DAY_TEMP_OFFSET_C[day] -
    (lat - 46.8) * 0.65 +
    (lng - 9.5) * 0.12 +
    (isStale ? -0.8 : 0.0);

  const morningInv = morningInversionWeight(hour);
  const eveningInv = eveningStabilizationWeight(hour);
  const convStrength = clamp((wstar_ms - 0.15) / 1.65, 0, 1) * clamp(blDepthM / 450, 0, 1);

  // Morning cold-pool inversion parameters (active for hour <= 9)
  const invDepthM = 460 + 120 * morningInv;
  const zInvTop = hsurf_m + invDepthM;
  const invDeltaC = (3.4 + (hsurf_m > 1000 ? 0.6 : 0)) * morningInv;
  const tInvTop = tFreeTrop(zInvTop, tSyn0);

  // Convective boundary-layer & capping inversion parameters (active for hour >= 10)
  const capDepthScale = clamp(blDepthM / 250, 0, 1);
  const capActive = capDepthScale * Math.max(0.25, convStrength) * (1 - 0.5 * eveningInv);
  const zCapPeak = effectiveHcritM + CAP_RISE_M;
  const zCapTop = zCapPeak + CAP_SHOULDER_M;
  const capJumpC = 2.8 * capActive;
  const subsidenceWarmC = 0.8 * capActive;
  const tCapTop = tFreeTrop(zCapTop, tSyn0) + subsidenceWarmC;
  const tCapPeak = tCapTop + (CAP_SHOULDER_M / 1000) * CAP_SHOULDER_LAPSE_C_PER_KM;
  const tAtHcrit = tCapPeak - capJumpC;

  let gammaBl: number;
  if (hour === 10) {
    gammaBl = 7.6 + 1.2 * convStrength;
  } else if (hour === 18) {
    gammaBl = 7.2 + 2.0 * Math.max(0.3, convStrength);
  } else if (hour >= 19) {
    gammaBl = 6.8 + 1.6 * Math.max(0.2, convStrength);
  } else {
    gammaBl =
      convStrength >= 0.3
        ? GAMMA_DRY_C_PER_KM
        : 7.2 + (convStrength / 0.3) * (GAMMA_DRY_C_PER_KM - 7.2);
  }

  const eveDepthM = 360;
  const eveCoolC = (2.8 + (hsurf_m > 1000 ? 0.4 : 0)) * eveningInv;
  const tSurfConv = tAtHcrit + (blDepthM / 1000) * gammaBl;
  const tSurf = morningInv > 0 ? tInvTop - invDeltaC : tSurfConv - eveCoolC;

  // Surface dewpoint depression & Espy LCL
  const solarShift = (9.5 - lng) * 0.08;
  const diurnalHeat = clamp(Math.sin(((hour - 7.5 + solarShift) / 12.5) * Math.PI), 0, 1);
  const elevDryBonus = hsurf_m > 1000 ? Math.min(2.4, (hsurf_m - 1000) * 0.0025) : 0;
  const wstarNorm = clamp(wstar_ms / 2.8, 0, 1);
  const spreadSurf = Math.max(
    1.2,
    2.4 +
      1.4 * wstarNorm +
      diurnalHeat * (3.2 + 5.8 * wstarNorm) +
      elevDryBonus +
      DAY_SPREAD_OFFSET_C[day] +
      (isStale ? -0.5 : 0.0),
  );
  const tdSurf = tSurf - spreadSurf;
  const lclM = Math.round(hsurf_m + ESPY_M_PER_C * spreadSurf);

  const tdAtHcrit = Math.min(
    tAtHcrit - MIN_DEWPOINT_DEPRESSION_C,
    tdSurf - (blDepthM / 1000) * GAMMA_TD_BL_C_PER_KM,
  );
  const capDryDropC = 5.5 * Math.max(0.35, capActive);
  const tdAtCapTop = tdAtHcrit - capDryDropC;
  const tdAtInvTop = tdSurf - (invDepthM / 1000) * 1.4;

  // Synoptic wind base (SW turning clockwise toward W/WNW with height)
  const baseDirDeg =
    212 + DAY_WIND_DIR_OFFSET_DEG[day] + (lat - 46.8) * 3.5 + (lng - 9.5) * 1.2 + (isStale ? -6 : 0);
  const baseSpeedMs =
    3.2 + DAY_WIND_SPEED_OFFSET_MS[day] + Math.max(0, (lat - 46.0) * 0.45) + (isStale ? -0.4 : 0);

  const pHpa: number[] = [];
  const altM: number[] = [];
  const tC: number[] = [];
  const tdC: number[] = [];
  const uMs: number[] = [];
  const vMs: number[] = [];

  for (let i = 0; i < PRESSURE_LEVELS_HPA.length; i++) {
    const p = PRESSURE_LEVELS_HPA[i];
    const zExact = pressureHpaToAltitudeM(p);
    const zRounded = Math.round(zExact);
    pHpa.push(p);
    altM.push(zRounded);

    // Environmental temperature T(z)
    let tVal: number;
    if (zExact < hsurf_m) {
      tVal = tSurf + ((hsurf_m - zExact) / 1000) * GAMMA_FT_LOWER_C_PER_KM;
    } else if (morningInv > 0) {
      if (zExact < zInvTop) {
        const frac = (zExact - hsurf_m) / invDepthM;
        tVal = tInvTop - invDeltaC * (1 - frac);
      } else {
        tVal = tFreeTrop(zExact, tSyn0);
      }
    } else if (zExact <= effectiveHcritM) {
      tVal = tAtHcrit + ((effectiveHcritM - zExact) / 1000) * gammaBl;
      if (eveningInv > 0 && zExact - hsurf_m < eveDepthM) {
        tVal -= eveCoolC * (1 - (zExact - hsurf_m) / eveDepthM);
      }
    } else if (zExact <= zCapPeak) {
      const frac = (zExact - effectiveHcritM) / CAP_RISE_M;
      tVal = tAtHcrit + capJumpC * frac ** 0.8;
    } else if (zExact <= zCapTop) {
      const frac = (zExact - zCapPeak) / CAP_SHOULDER_M;
      tVal = tCapPeak - frac * (CAP_SHOULDER_M / 1000) * CAP_SHOULDER_LAPSE_C_PER_KM;
    } else {
      tVal = tFreeTrop(zExact, tSyn0) + subsidenceWarmC * Math.exp(-(zExact - zCapTop) / 1200);
    }

    // Environmental dewpoint Td(z)
    let tdVal: number;
    if (zExact < hsurf_m) {
      tdVal = tdSurf + ((hsurf_m - zExact) / 1000) * GAMMA_TD_BL_C_PER_KM;
    } else if (morningInv > 0) {
      if (zExact <= zInvTop) {
        tdVal = tdSurf - ((zExact - hsurf_m) / 1000) * 1.4;
      } else {
        tdVal = tdAtInvTop - freeTropTdDrop(zInvTop, zExact);
      }
    } else if (zExact <= effectiveHcritM) {
      tdVal = tdSurf - ((zExact - hsurf_m) / 1000) * GAMMA_TD_BL_C_PER_KM;
    } else if (zExact <= zCapTop) {
      const frac = (zExact - effectiveHcritM) / (CAP_RISE_M + CAP_SHOULDER_M);
      tdVal = tdAtHcrit - capDryDropC * frac;
    } else {
      tdVal = tdAtCapTop - freeTropTdDrop(zCapTop, zExact);
    }

    const tOut = roundTo(tVal, 2);
    const tdOut = Math.min(tOut, roundTo(Math.min(tVal - MIN_DEWPOINT_DEPRESSION_C, tdVal), 2));
    tC.push(tOut);
    tdC.push(tdOut);

    // Vertical wind shear (speed increases & direction veers clockwise with altitude)
    const zKm = Math.max(0, zExact) / 1000;
    const freeSpeed = baseSpeedMs + 1.45 * zKm + 0.14 * zKm * zKm;
    const frictionCoeff = clamp(0.35 + 0.1 * morningInv - 0.1 * convStrength, 0.15, 0.5);
    const frictionFactor =
      zExact <= hsurf_m ? 1 - frictionCoeff : 1 - frictionCoeff * Math.exp(-(zExact - hsurf_m) / 550);
    const speedMs = Math.max(0.5, freeSpeed * frictionFactor);
    const dirDeg = normalizeDeg(baseDirDeg + 6.8 * zKm);
    const dirRad = (dirDeg * Math.PI) / 180;

    uMs.push(roundTo(-speedMs * Math.sin(dirRad), 2));
    vMs.push(roundTo(-speedMs * Math.cos(dirRad), 2));
  }

  // Vector-average boundary-layer wind over [hsurf_m, effectiveHcritM]
  let sumU = 0;
  let sumV = 0;
  let blCount = 0;
  for (let i = 0; i < altM.length; i++) {
    if (altM[i] >= hsurf_m && altM[i] <= effectiveHcritM) {
      sumU += uMs[i];
      sumV += vMs[i];
      blCount += 1;
    }
  }
  if (blCount === 0) {
    const firstAbove = altM.findIndex((z) => z >= hsurf_m);
    const fallbackIdx = firstAbove >= 0 ? firstAbove : altM.length - 1;
    sumU = uMs[fallbackIdx];
    sumV = vMs[fallbackIdx];
    blCount = 1;
  }
  const meanU = sumU / blCount;
  const meanV = sumV / blCount;
  const blWindKt = roundTo(Math.hypot(meanU, meanV) * MS_TO_KT, 1);
  const blWindDirDeg = Math.round(windDirFromUV(meanU, meanV)) % 360;

  return {
    hour,
    p_hpa: pHpa,
    alt_m: altM,
    t_c: tC,
    td_c: tdC,
    u_ms: uMs,
    v_ms: vMs,
    lcl_m: lclM,
    zero_lvl_m: computeZeroLevelM(altM, tC),
    hcrit_msl_m: Math.round(effectiveHcritM),
    bl_wind_kt: blWindKt,
    bl_wind_dir_deg: blWindDirDeg,
  };
}
