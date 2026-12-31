import type { SkewTProfile } from '../../contracts/forecast';
import { MS_TO_KT } from '../../domain/units';

export const SKEWT_P_BOTTOM_HPA = 1000;
export const SKEWT_P_TOP_HPA = 300;

export const SKEWT_ISOBARS_HPA: readonly number[] = Object.freeze([
  1000, 850, 700, 500, 400, 300,
]);

export const SKEWT_ISOTHERM_TEMPS_C: readonly number[] = Object.freeze([
  -90, -80, -70, -60, -50, -40, -30, -20, -10, 0, 10, 20, 30, 40,
]);

export const SKEWT_DRY_ADIABAT_THETAS_C: readonly number[] = Object.freeze([
  -20, -5, 10, 25, 40, 55, 70, 85, 100,
]);

export const SKEWT_BOTTOM_AXIS_TEMPS_C: readonly number[] = Object.freeze([
  -20, -10, 0, 10, 20, 30,
]);

export interface SkewTGeometry {
  readonly viewWidth: number;
  readonly viewHeight: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly windX: number;
  readonly pBottomHpa: number;
  readonly pTopHpa: number;
  readonly tMinC: number;
  readonly tMaxC: number;
  /** tan(skewAngle); 1.0 gives exact 45-degree skewed isotherms. */
  readonly skewSlope: number;
}

export const DEFAULT_SKEWT_GEOMETRY: SkewTGeometry = Object.freeze({
  viewWidth: 388,
  viewHeight: 286,
  left: 36,
  right: 268,
  top: 16,
  bottom: 248,
  windX: 338,
  pBottomHpa: SKEWT_P_BOTTOM_HPA,
  pTopHpa: SKEWT_P_TOP_HPA,
  tMinC: -25,
  tMaxC: 35,
  skewSlope: 1.0,
});

export interface SvgPoint {
  readonly x: number;
  readonly y: number;
}

export interface SkewTPlottedPoint extends SvgPoint {
  readonly pHpa: number;
  readonly tempC: number;
}

export interface EnvironmentalCurves {
  readonly pSurfHpa: number;
  readonly tSurfC: number;
  readonly tdSurfC: number;
  readonly tPoints: readonly SkewTPlottedPoint[];
  readonly tdPoints: readonly SkewTPlottedPoint[];
}

export interface WindVector {
  readonly speedMs: number;
  readonly speedKt: number;
  readonly dirDeg: number;
}

export interface WindBarbDecomposition {
  readonly speedKt: number;
  readonly roundedKt: number;
  readonly calm: boolean;
  readonly pennants: number;
  readonly fullFeathers: number;
  readonly halfFeathers: number;
}

export interface SvgSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface SvgCircle {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

export interface WindBarbGeometry extends WindVector, WindBarbDecomposition {
  readonly cx: number;
  readonly cy: number;
  readonly calmRings: readonly SvgCircle[];
  readonly staff: SvgSegment | null;
  readonly pennantPolygons: readonly string[];
  readonly fullFeatherLines: readonly SvgSegment[];
  readonly halfFeatherLines: readonly SvgSegment[];
}

export interface WindBarbLevel {
  readonly index: number;
  readonly pHpa: number;
  readonly altM: number;
  readonly uMs: number;
  readonly vMs: number;
  readonly y: number;
}

const ISA_P0_HPA = 1013.25;
const ISA_T0_K = 288.15;
const ISA_LAPSE_K_PER_M = 0.0065;
const ISA_EXPONENT = 5.2558761;

const KELVIN_OFFSET = 273.15;
const KAPPA = 0.2854; // Rd / cp
const RD = 287.05;
const CP = 1004;
const LV = 2.501e6;
const EPSILON = 0.622;

const COMPASS_16 = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
] as const;

const MANDATORY_WIND_LEVELS_HPA = new Set<number>([1000, 925, 850, 700, 500, 400, 300]);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundCoord(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function assertFiniteNumber(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Invalid ${name}: expected finite number, got ${String(value)}`);
  }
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

export function pressureToY(
  pHpa: number,
  geom: SkewTGeometry = DEFAULT_SKEWT_GEOMETRY,
): number {
  if (!Number.isFinite(pHpa) || pHpa <= 0) {
    throw new RangeError(`Invalid pressure (hPa): expected finite number > 0, got ${String(pHpa)}`);
  }
  const lnTop = Math.log(geom.pTopHpa);
  const lnBot = Math.log(geom.pBottomHpa);
  const plotH = geom.bottom - geom.top;
  return geom.top + ((Math.log(pHpa) - lnTop) / (lnBot - lnTop)) * plotH;
}

export function projectSkewT(
  tempC: number,
  pHpa: number,
  geom: SkewTGeometry = DEFAULT_SKEWT_GEOMETRY,
): SvgPoint {
  assertFiniteNumber(tempC, 'tempC');
  const y = pressureToY(pHpa, geom);
  const plotW = geom.right - geom.left;
  const tSpan = geom.tMaxC - geom.tMinC;
  const x = geom.left + ((tempC - geom.tMinC) / tSpan) * plotW + (geom.bottom - y) * geom.skewSlope;
  return { x, y };
}

export function formatSvgPoints(points: readonly SvgPoint[]): string {
  return points.map((pt) => `${roundCoord(pt.x)},${roundCoord(pt.y)}`).join(' ');
}

export function dryAdiabatTempC(thetaC: number, pHpa: number): number {
  assertFiniteNumber(thetaC, 'thetaC');
  if (!Number.isFinite(pHpa) || pHpa <= 0) {
    throw new RangeError(`Invalid pressure (hPa): expected finite number > 0, got ${String(pHpa)}`);
  }
  return (thetaC + KELVIN_OFFSET) * (pHpa / 1000) ** KAPPA - KELVIN_OFFSET;
}

export function computeDryAdiabatPoints(
  thetaC: number,
  geom: SkewTGeometry = DEFAULT_SKEWT_GEOMETRY,
  stepHpa = 25,
): readonly SkewTPlottedPoint[] {
  assertFiniteNumber(thetaC, 'thetaC');
  if (!Number.isFinite(stepHpa) || stepHpa <= 0) {
    throw new RangeError(`Invalid stepHpa: expected finite number > 0, got ${String(stepHpa)}`);
  }
  const points: SkewTPlottedPoint[] = [];
  for (let p = geom.pBottomHpa; p >= geom.pTopHpa; p -= stepHpa) {
    const tempC = dryAdiabatTempC(thetaC, p);
    const pt = projectSkewT(tempC, p, geom);
    points.push({ pHpa: p, tempC, x: pt.x, y: pt.y });
  }
  if (points.length === 0 || points[points.length - 1].pHpa !== geom.pTopHpa) {
    const tempC = dryAdiabatTempC(thetaC, geom.pTopHpa);
    const pt = projectSkewT(tempC, geom.pTopHpa, geom);
    points.push({ pHpa: geom.pTopHpa, tempC, x: pt.x, y: pt.y });
  }
  return points;
}

function moistAdiabatDTdLnP(tempC: number, pHpa: number): number {
  const tempK = Math.max(150, tempC + KELVIN_OFFSET);
  const esHpa = 6.112 * Math.exp((17.67 * tempC) / (tempC + 243.5));
  const denomP = Math.max(1, pHpa - esHpa);
  const rs = (EPSILON * esHpa) / denomP;
  const numerator = KAPPA + (LV * rs) / (CP * tempK);
  const denominator = 1 + (EPSILON * LV * LV * rs) / (CP * RD * tempK * tempK);
  return tempK * (numerator / denominator);
}

function stepMoistAdiabatC(tempC: number, pStartHpa: number, pEndHpa: number): number {
  const dLnP = Math.log(pEndHpa / pStartHpa);
  const k1 = moistAdiabatDTdLnP(tempC, pStartHpa);
  const midP = Math.sqrt(pStartHpa * pEndHpa);
  const midT = tempC + 0.5 * dLnP * k1;
  const k2 = moistAdiabatDTdLnP(midT, midP);
  return tempC + dLnP * k2;
}

function extractSortedLevels(profile: SkewTProfile): readonly {
  readonly pHpa: number;
  readonly altM: number;
  readonly tC: number;
  readonly tdC: number;
  readonly uMs: number;
  readonly vMs: number;
  readonly origIndex: number;
}[] {
  const count = Math.min(
    profile.p_hpa.length,
    profile.alt_m.length,
    profile.t_c.length,
    profile.td_c.length,
    profile.u_ms.length,
    profile.v_ms.length,
  );
  const levels: {
    pHpa: number;
    altM: number;
    tC: number;
    tdC: number;
    uMs: number;
    vMs: number;
    origIndex: number;
  }[] = [];

  for (let i = 0; i < count; i++) {
    const pHpa = profile.p_hpa[i];
    const altM = profile.alt_m[i];
    const tC = profile.t_c[i];
    const tdC = profile.td_c[i];
    const uMs = profile.u_ms[i];
    const vMs = profile.v_ms[i];
    if (
      Number.isFinite(pHpa) &&
      pHpa > 0 &&
      Number.isFinite(altM) &&
      Number.isFinite(tC) &&
      Number.isFinite(tdC) &&
      Number.isFinite(uMs) &&
      Number.isFinite(vMs)
    ) {
      levels.push({ pHpa, altM, tC, tdC, uMs, vMs, origIndex: i });
    }
  }
  // Sort from bottom (highest pressure) to top (lowest pressure)
  levels.sort((a, b) => b.pHpa - a.pHpa);
  return levels;
}

export function interpolatePressureAtAltitude(altM: number, profile: SkewTProfile): number {
  assertFiniteNumber(altM, 'altM');
  const levels = extractSortedLevels(profile);
  if (levels.length >= 2) {
    for (let i = 0; i < levels.length - 1; i++) {
      const lo = levels[i];
      const hi = levels[i + 1];
      if (altM >= lo.altM && altM <= hi.altM && hi.altM > lo.altM) {
        const frac = (altM - lo.altM) / (hi.altM - lo.altM);
        const lnP = Math.log(lo.pHpa) + frac * (Math.log(hi.pHpa) - Math.log(lo.pHpa));
        return Math.exp(lnP);
      }
    }
  }
  return altitudeMToPressureHpa(clamp(altM, -1000, 40000));
}

function interpolateValueInLogP(
  targetPHpa: number,
  levels: readonly { readonly pHpa: number; readonly value: number }[],
): number {
  if (levels.length === 0) return 0;
  if (levels.length === 1 || targetPHpa >= levels[0].pHpa) return levels[0].value;
  if (targetPHpa <= levels[levels.length - 1].pHpa) return levels[levels.length - 1].value;
  const targetLnP = Math.log(targetPHpa);
  for (let i = 0; i < levels.length - 1; i++) {
    const lo = levels[i];
    const hi = levels[i + 1];
    if (targetPHpa <= lo.pHpa && targetPHpa >= hi.pHpa && lo.pHpa > hi.pHpa) {
      const frac = (Math.log(lo.pHpa) - targetLnP) / (Math.log(lo.pHpa) - Math.log(hi.pHpa));
      return lo.value + frac * (hi.value - lo.value);
    }
  }
  return levels[levels.length - 1].value;
}

export function buildEnvironmentalCurves(
  profile: SkewTProfile,
  hsurfM: number,
  geom: SkewTGeometry = DEFAULT_SKEWT_GEOMETRY,
): EnvironmentalCurves {
  assertFiniteNumber(hsurfM, 'hsurfM');
  const levels = extractSortedLevels(profile);
  const rawPSurf = interpolatePressureAtAltitude(hsurfM, profile);
  const pSurfHpa = clamp(rawPSurf, geom.pTopHpa, geom.pBottomHpa);

  if (levels.length === 0) {
    return { pSurfHpa, tSurfC: 0, tdSurfC: 0, tPoints: [], tdPoints: [] };
  }

  const tSeries = levels.map((lvl) => ({ pHpa: lvl.pHpa, value: lvl.tC }));
  const tdSeries = levels.map((lvl) => ({ pHpa: lvl.pHpa, value: lvl.tdC }));

  const tSurfC = interpolateValueInLogP(pSurfHpa, tSeries);
  const tdSurfC = Math.min(tSurfC, interpolateValueInLogP(pSurfHpa, tdSeries));

  const tPoints: SkewTPlottedPoint[] = [];
  const tdPoints: SkewTPlottedPoint[] = [];

  const pushPoint = (pHpa: number, tC: number, tdC: number): void => {
    const tPt = projectSkewT(tC, pHpa, geom);
    const tdPt = projectSkewT(Math.min(tC, tdC), pHpa, geom);
    tPoints.push({ pHpa, tempC: tC, x: tPt.x, y: tPt.y });
    tdPoints.push({ pHpa, tempC: Math.min(tC, tdC), x: tdPt.x, y: tdPt.y });
  };

  pushPoint(pSurfHpa, tSurfC, tdSurfC);

  for (const lvl of levels) {
    if (lvl.pHpa < pSurfHpa - 0.5 && lvl.pHpa >= geom.pTopHpa) {
      pushPoint(lvl.pHpa, lvl.tC, lvl.tdC);
    }
  }

  if (tPoints[tPoints.length - 1].pHpa > geom.pTopHpa + 0.5 && levels[levels.length - 1].pHpa <= geom.pTopHpa) {
    const tTop = interpolateValueInLogP(geom.pTopHpa, tSeries);
    const tdTop = interpolateValueInLogP(geom.pTopHpa, tdSeries);
    pushPoint(geom.pTopHpa, tTop, tdTop);
  }

  return { pSurfHpa, tSurfC, tdSurfC, tPoints, tdPoints };
}

export function computeParcelAscentPoints(
  profile: SkewTProfile,
  hsurfM: number,
  geom: SkewTGeometry = DEFAULT_SKEWT_GEOMETRY,
  stepHpa = 20,
): readonly SkewTPlottedPoint[] {
  assertFiniteNumber(hsurfM, 'hsurfM');
  if (!Number.isFinite(stepHpa) || stepHpa <= 0) {
    throw new RangeError(`Invalid stepHpa: expected finite number > 0, got ${String(stepHpa)}`);
  }
  const env = buildEnvironmentalCurves(profile, hsurfM, geom);
  if (env.tPoints.length === 0) return [];

  const pSurf = env.pSurfHpa;
  const tSurf = env.tSurfC;
  const pHcrit = Number.isFinite(profile.hcrit_msl_m)
    ? interpolatePressureAtAltitude(Math.max(hsurfM, profile.hcrit_msl_m), profile)
    : pSurf - 150;
  const pLcl = Number.isFinite(profile.lcl_m)
    ? interpolatePressureAtAltitude(Math.max(hsurfM, profile.lcl_m), profile)
    : geom.pTopHpa;

  const targetTopP = clamp(
    Math.min(pHcrit * 0.86, pLcl * 0.88, pSurf - 80),
    geom.pTopHpa,
    pSurf,
  );

  // Build descending pressure grid from pSurf to targetTopP, including pLcl if inside the range
  const pressureGrid: number[] = [pSurf];
  for (let p = pSurf - stepHpa; p > targetTopP; p -= stepHpa) {
    pressureGrid.push(p);
  }
  if (pLcl < pSurf - 1 && pLcl > targetTopP + 1) {
    pressureGrid.push(pLcl);
  }
  if (targetTopP < pSurf - 0.5) {
    pressureGrid.push(targetTopP);
  }
  pressureGrid.sort((a, b) => b - a);

  // Deduplicate close pressure nodes
  const deduped: number[] = [];
  for (const p of pressureGrid) {
    if (deduped.length === 0 || deduped[deduped.length - 1] - p > 0.5) {
      deduped.push(p);
    }
  }

  const thetaSurfC = (tSurf + KELVIN_OFFSET) * (1000 / pSurf) ** KAPPA - KELVIN_OFFSET;
  const points: SkewTPlottedPoint[] = [];

  let prevP = pSurf;
  let prevT = tSurf;
  for (let i = 0; i < deduped.length; i++) {
    const p = deduped[i];
    let tempC: number;
    if (i === 0) {
      tempC = tSurf;
    } else if (p >= pLcl - 1e-6) {
      tempC = dryAdiabatTempC(thetaSurfC, p);
    } else {
      tempC = stepMoistAdiabatC(prevT, prevP, p);
    }
    const pt = projectSkewT(tempC, p, geom);
    points.push({ pHpa: p, tempC, x: pt.x, y: pt.y });
    prevP = p;
    prevT = tempC;
  }

  return points;
}

export function windFromUV(uMs: number, vMs: number): WindVector {
  assertFiniteNumber(uMs, 'uMs');
  assertFiniteNumber(vMs, 'vMs');
  const speedMs = Math.hypot(uMs, vMs);
  const speedKt = speedMs * MS_TO_KT;
  if (speedMs === 0) {
    return { speedMs: 0, speedKt: 0, dirDeg: 0 };
  }
  const dirDeg = (((Math.atan2(-uMs, -vMs) * 180) / Math.PI) % 360 + 360) % 360;
  return { speedMs, speedKt, dirDeg };
}

export function formatCompassDirection(dirDeg: number): string {
  assertFiniteNumber(dirDeg, 'dirDeg');
  const normalized = ((dirDeg % 360) + 360) % 360;
  const idx = Math.round(normalized / 22.5) % 16;
  return COMPASS_16[idx];
}

export function decomposeWindBarb(speedKt: number): WindBarbDecomposition {
  if (!Number.isFinite(speedKt) || speedKt < 0) {
    throw new RangeError(`Invalid wind speed (kt): expected finite number >= 0, got ${String(speedKt)}`);
  }
  const roundedKt = Math.round(speedKt / 5) * 5;
  if (roundedKt < 5) {
    return {
      speedKt,
      roundedKt: 0,
      calm: true,
      pennants: 0,
      fullFeathers: 0,
      halfFeathers: 0,
    };
  }
  const pennants = Math.floor(roundedKt / 50);
  const remAfterPennants = roundedKt - pennants * 50;
  const fullFeathers = Math.floor(remAfterPennants / 10);
  const halfFeathers = Math.floor((remAfterPennants - fullFeathers * 10) / 5);
  return {
    speedKt,
    roundedKt,
    calm: false,
    pennants,
    fullFeathers,
    halfFeathers,
  };
}

export function buildWindBarbGeometry(
  cx: number,
  cy: number,
  uMs: number,
  vMs: number,
  staffLength = 16,
): WindBarbGeometry {
  assertFiniteNumber(cx, 'cx');
  assertFiniteNumber(cy, 'cy');
  if (!Number.isFinite(staffLength) || staffLength <= 0) {
    throw new RangeError(`Invalid staffLength: expected finite number > 0, got ${String(staffLength)}`);
  }
  const vec = windFromUV(uMs, vMs);
  const dec = decomposeWindBarb(vec.speedKt);

  if (dec.calm) {
    return {
      ...vec,
      ...dec,
      cx: roundCoord(cx),
      cy: roundCoord(cy),
      calmRings: [
        { cx: roundCoord(cx), cy: roundCoord(cy), r: 4.2 },
        { cx: roundCoord(cx), cy: roundCoord(cy), r: 1.4 },
      ],
      staff: null,
      pennantPolygons: [],
      fullFeatherLines: [],
      halfFeatherLines: [],
    };
  }

  const dirRad = (vec.dirDeg * Math.PI) / 180;
  const cos = Math.cos(dirRad);
  const sin = Math.sin(dirRad);

  const rotatePoint = (lx: number, ly: number): SvgPoint => ({
    x: roundCoord(cx + lx * cos - ly * sin),
    y: roundCoord(cy + lx * sin + ly * cos),
  });

  const basePt = rotatePoint(0, 0);
  const tipPt = rotatePoint(0, -staffLength);
  const staff: SvgSegment = {
    x1: basePt.x,
    y1: basePt.y,
    x2: tipPt.x,
    y2: tipPt.y,
  };

  const fullLen = staffLength * 0.46;
  const halfLen = staffLength * 0.26;
  const slantY = -staffLength * 0.11;
  const totalSlots = dec.pennants * 1.65 + dec.fullFeathers + dec.halfFeathers;
  const usableSpan = staffLength * 0.78;
  const step = Math.min(staffLength * 0.19, totalSlots > 1 ? usableSpan / totalSlots : staffLength * 0.19);
  const pennantBase = step * 1.25;

  let pos = staffLength;
  const pennantPolygons: string[] = [];
  const fullFeatherLines: SvgSegment[] = [];
  const halfFeatherLines: SvgSegment[] = [];

  for (let i = 0; i < dec.pennants; i++) {
    const pTop = rotatePoint(0, -pos);
    const pApex = rotatePoint(fullLen, -(pos - pennantBase * 0.35 + slantY * 0.3));
    const pBot = rotatePoint(0, -Math.max(2, pos - pennantBase));
    pennantPolygons.push(`${pTop.x},${pTop.y} ${pApex.x},${pApex.y} ${pBot.x},${pBot.y}`);
    pos = Math.max(2.5, pos - pennantBase - step * 0.45);
  }

  for (let i = 0; i < dec.fullFeathers; i++) {
    const start = rotatePoint(0, -pos);
    const end = rotatePoint(fullLen, -(pos - slantY));
    fullFeatherLines.push({ x1: start.x, y1: start.y, x2: end.x, y2: end.y });
    pos = Math.max(2.5, pos - step);
  }

  if (dec.halfFeathers > 0) {
    // WMO rule: a lone 5 kt half feather is inset slightly from the staff tip
    const halfPos = dec.pennants === 0 && dec.fullFeathers === 0 ? Math.max(2.5, staffLength - step) : pos;
    const start = rotatePoint(0, -halfPos);
    const end = rotatePoint(halfLen, -(halfPos - slantY * 0.55));
    halfFeatherLines.push({ x1: start.x, y1: start.y, x2: end.x, y2: end.y });
  }

  return {
    ...vec,
    ...dec,
    cx: roundCoord(cx),
    cy: roundCoord(cy),
    calmRings: [],
    staff,
    pennantPolygons,
    fullFeatherLines,
    halfFeatherLines,
  };
}

export function selectWindBarbLevels(
  profile: SkewTProfile,
  hsurfM: number,
  geom: SkewTGeometry = DEFAULT_SKEWT_GEOMETRY,
  minSpacingPx = 22,
): readonly WindBarbLevel[] {
  assertFiniteNumber(hsurfM, 'hsurfM');
  const levels = extractSortedLevels(profile).filter(
    (lvl) => lvl.altM >= hsurfM - 40 && lvl.pHpa >= geom.pTopHpa && lvl.pHpa <= geom.pBottomHpa,
  );
  if (levels.length === 0) return [];

  const withY = levels.map((lvl) => ({
    index: lvl.origIndex,
    pHpa: lvl.pHpa,
    altM: lvl.altM,
    uMs: lvl.uMs,
    vMs: lvl.vMs,
    y: pressureToY(lvl.pHpa, geom),
  }));

  // First prioritize mandatory levels (300, 400, 500, 700, 850, 925, 1000 hPa) from top down,
  // then fill gaps with intermediate levels so spacing stays >= minSpacingPx.
  const selected: WindBarbLevel[] = [];
  const fitsSpacing = (candidateY: number): boolean =>
    selected.every((existing) => Math.abs(existing.y - candidateY) >= minSpacingPx);

  for (let i = withY.length - 1; i >= 0; i--) {
    const lvl = withY[i];
    if (MANDATORY_WIND_LEVELS_HPA.has(lvl.pHpa) && fitsSpacing(lvl.y)) {
      selected.push(lvl);
    }
  }
  for (let i = 0; i < withY.length; i++) {
    const lvl = withY[i];
    if (fitsSpacing(lvl.y)) {
      selected.push(lvl);
    }
  }

  selected.sort((a, b) => b.pHpa - a.pHpa);
  return selected;
}
