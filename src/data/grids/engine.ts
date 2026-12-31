import type {
  EnsembleQuantiles,
  EnsembleStat,
  GliderPolar,
  LayerGridRequest,
  ModelId,
  QuantizedLayerGrid,
  SoaringLayer,
} from '../../contracts/forecast';
import {
  DAYLIGHT_HOURS,
  DOMAIN_BOUNDS,
  gridCellToLatLng,
  latLngToGridCell,
  modelForDay,
} from '../../domain/geo';
import {
  computeAglM,
  decodeLayerValue,
  encodeLayerValue,
  SOARING_LAYERS,
} from '../../domain/layers';
import { GLIDER_POLARS } from '../../domain/units';
import {
  clamp,
  ellipseSpot,
  fbm,
  hash2,
  quantileSorted,
  sortSmallBuffer,
  valNoise,
} from './noise';
import {
  getStaticGeographyCache,
  GRID_HEIGHT,
  GRID_WIDTH,
  type StaticGeographyCache,
} from './terrain';

export interface GridGenerationOptions {
  readonly empty?: boolean;
  readonly stale?: boolean;
}

export interface PointGridCell {
  readonly col: number;
  readonly row: number;
  readonly index: number;
}

export interface PointMetricsSample {
  readonly lat: number;
  readonly lng: number;
  readonly cell: PointGridCell | null;
  readonly inside_domain: boolean;
  readonly model: ModelId;
  readonly day: number;
  readonly hsurf_m: number;
  readonly hours: readonly number[];
  readonly pfd_by_polar: Readonly<Record<GliderPolar, EnsembleQuantiles>>;
  readonly wstar: readonly number[];
  readonly wstar_p10: readonly number[];
  readonly wstar_p90: readonly number[];
  readonly hcrit_msl: readonly number[];
  readonly hcrit_agl: readonly number[];
  readonly hcrit_p10_msl: readonly number[];
  readonly hcrit_p90_msl: readonly number[];
  readonly xc_by_polar: Readonly<Record<GliderPolar, readonly number[]>>;
  readonly xc_p10_by_polar: Readonly<Record<GliderPolar, readonly number[]>>;
  readonly xc_p90_by_polar: Readonly<Record<GliderPolar, readonly number[]>>;
  readonly bl_wind_ms: readonly number[];
  readonly lcl_agl_m: readonly number[];
}

interface DaySynopticProfile {
  readonly day: number;
  readonly members: number;
  readonly scale: number;
  readonly sigmaSynoptic: number;
  readonly windBaseMs: number;
  readonly moistureBase: number;
  readonly frontBaseLat: number;
  readonly frontSlope: number;
  readonly frontShiftDeg: number;
  readonly hasFront: boolean;
}

interface MemberPerturbations {
  readonly count: number;
  readonly thermal: Float64Array;
  readonly wind: Float64Array;
  readonly moisture: Float64Array;
  readonly frontPhase: Float64Array;
}

interface QuantizedByteQuad {
  p10: number;
  p50: number;
  p90: number;
  spread: number;
}

interface CachedStatBundle {
  readonly p10: Uint8Array;
  readonly p50: Uint8Array;
  readonly p90: Uint8Array;
  readonly spread: Uint8Array;
  readonly maxByStat: Readonly<Record<EnsembleStat, number>>;
}

interface DaySynopticGridCache {
  readonly baseCorridor: Float32Array;
  readonly localUncertainty: Float32Array;
  readonly windBase: Float32Array;
}

const VALID_LAYERS = new Set<string>(SOARING_LAYERS);
const VALID_STATS = new Set<string>(['p10', 'p50', 'p90', 'spread']);
const VALID_POLARS = new Set<string>(['club', '15m', '18m', 'open']);
const VALID_SCENARIOS = new Set<string>(['populated', 'empty', 'loading', 'error', 'rbac']);
const ALL_POLARS: readonly GliderPolar[] = ['club', '15m', '18m', 'open'];

/**
 * Day-by-day synoptic profiles honoring OD-1:
 * - Day 0: ICON-CH1 (11 members, tighter spread)
 * - Days +1..+4: ICON-CH2 (21 members, growing synoptic & frontal uncertainty > 150 km PFD spread)
 */
const DAY_PROFILES: readonly DaySynopticProfile[] = [
  {
    day: 0,
    members: 11,
    scale: 1.0,
    sigmaSynoptic: 0.055,
    windBaseMs: 5.4,
    moistureBase: 0.42,
    frontBaseLat: 49.4,
    frontSlope: 0.0,
    frontShiftDeg: 0.0,
    hasFront: false,
  },
  {
    day: 1,
    members: 21,
    scale: 0.95,
    sigmaSynoptic: 0.14,
    windBaseMs: 6.8,
    moistureBase: 0.48,
    frontBaseLat: 47.95,
    frontSlope: 0.4,
    frontShiftDeg: 0.85,
    hasFront: true,
  },
  {
    day: 2,
    members: 21,
    scale: 0.9,
    sigmaSynoptic: 0.18,
    windBaseMs: 8.2,
    moistureBase: 0.56,
    frontBaseLat: 47.45,
    frontSlope: 0.48,
    frontShiftDeg: 1.0,
    hasFront: true,
  },
  {
    day: 3,
    members: 21,
    scale: 1.06,
    sigmaSynoptic: 0.15,
    windBaseMs: 6.2,
    moistureBase: 0.4,
    frontBaseLat: 47.85,
    frontSlope: 0.36,
    frontShiftDeg: 0.8,
    hasFront: true,
  },
  {
    day: 4,
    members: 21,
    scale: 0.82,
    sigmaSynoptic: 0.21,
    windBaseMs: 9.2,
    moistureBase: 0.6,
    frontBaseLat: 47.15,
    frontSlope: 0.52,
    frontShiftDeg: 1.1,
    hasFront: true,
  },
];

const MAX_CACHE_ENTRIES = 256;
const gridBundleCache = new Map<string, CachedStatBundle>();
const daySynopticCache = new Map<string, DaySynopticGridCache>();
const memberTableCache = new Map<string, MemberPerturbations>();

function getMemberPerturbations(day: number, stale: boolean): MemberPerturbations {
  const key = `${day}|${stale ? 1 : 0}`;
  const existing = memberTableCache.get(key);
  if (existing) return existing;

  const count = DAY_PROFILES[day].members;
  const thermal = new Float64Array(count);
  const wind = new Float64Array(count);
  const moisture = new Float64Array(count);
  const frontPhase = new Float64Array(count);
  const staleSeed = stale ? 173 : 0;

  for (let m = 0; m < count; m++) {
    // Stratified rank-ordered thermal mode across [-1.35, +1.35] so 11m and 21m spans are realistic
    const rankU = count > 1 ? (m / (count - 1)) * 2 - 1 : 0;
    const jitter = (hash2(m * 37 + day * 113, day * 51 + staleSeed) - 0.5) * 0.28;
    thermal[m] = clamp(rankU * 1.28 + jitter, -1.45, 1.45);

    // Partially anti-correlated wind & moisture perturbations (stronger wind/moisture on weaker frontal members)
    const wNoise = hash2(m * 71 + 193, day * 97 + staleSeed) * 2 - 1;
    wind[m] = clamp(-0.35 * rankU + 0.85 * wNoise, -1.35, 1.35);

    const qNoise = hash2(m * 133 + 417, day * 39 + staleSeed) * 2 - 1;
    moisture[m] = clamp(-0.4 * rankU + 0.8 * qNoise, -1.35, 1.35);

    // Frontal position phase shift across members
    const fNoise = hash2(m * 59 + 671, day * 131 + staleSeed) * 2 - 1;
    frontPhase[m] = clamp(0.65 * rankU + 0.55 * fNoise, -1.35, 1.35);
  }

  const table: MemberPerturbations = { count, thermal, wind, moisture, frontPhase };
  memberTableCache.set(key, table);
  return table;
}

function getDaySynopticCache(geo: StaticGeographyCache, day: number, stale: boolean): DaySynopticGridCache {
  const key = `${day}|${stale ? 1 : 0}`;
  const existing = daySynopticCache.get(key);
  if (existing) return existing;

  const profile = DAY_PROFILES[day];
  const daySeed = day * 5.7 + (stale ? 0.35 : 0);
  const spreadMul = stale ? 1.08 : 1.0;
  const n = geo.cellCount;

  const baseCorridor = new Float32Array(n);
  const localUncertainty = new Float32Array(n);
  const windBase = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const lat = geo.lat[i];
    const lng = geo.lng[i];
    const rb = geo.ridge[i];
    const crest = geo.crest[i];
    const invWater = 1 - geo.water[i];

    const corridorCells = fbm(lng * 1.45 + daySeed, lat * 2.1 + daySeed * 0.6);
    const uField = fbm(lng * 0.85 + daySeed * 0.9 + 11.2, lat * 1.15 + daySeed * 0.4 + 4.7);
    const windField = fbm(lng * 0.9 + daySeed * 0.5 + 3.1, lat * 1.1 + daySeed * 0.3 + 8.4);

    baseCorridor[i] =
      (0.16 + 0.78 * (rb > 1.28 ? 1.28 : rb) + 0.64 * Math.pow(corridorCells, 1.4)) * invWater;
    localUncertainty[i] = (0.55 + 0.95 * uField) * profile.sigmaSynoptic * spreadMul;
    windBase[i] = profile.windBaseMs + 2.8 * crest + (windField - 0.5) * 3.6;
  }

  const entry: DaySynopticGridCache = { baseCorridor, localUncertainty, windBase };
  daySynopticCache.set(key, entry);
  return entry;
}

function validateLayerGridRequest(req: LayerGridRequest): {
  readonly model: ModelId;
  readonly isEmptyScenario: boolean;
} {
  if (!VALID_LAYERS.has(req.layer)) {
    throw new RangeError(`Invalid soaring layer: "${String(req.layer)}"`);
  }
  if (!VALID_STATS.has(req.stat)) {
    throw new RangeError(`Invalid ensemble stat: "${String(req.stat)}"`);
  }
  if (!VALID_POLARS.has(req.polar)) {
    throw new RangeError(`Invalid glider polar: "${String(req.polar)}"`);
  }
  if (req.scenario !== undefined && !VALID_SCENARIOS.has(req.scenario)) {
    throw new RangeError(`Invalid demo scenario: "${String(req.scenario)}"`);
  }
  const model = modelForDay(req.day);
  if (!Number.isInteger(req.hour) || req.hour < 8 || req.hour > 19) {
    throw new RangeError(`Invalid hour: expected integer 8..19, got ${String(req.hour)}`);
  }
  return {
    model,
    isEmptyScenario: req.scenario === 'empty',
  };
}

function computePolarWindPenalty(windMs: number, glideVulnerability: number): number {
  const windExcess = windMs > 4.0 ? windMs - 4.0 : 0;
  if (windExcess === 0) return 1.0;
  return clamp(
    1 - 0.024 * windExcess * glideVulnerability - 0.0014 * windExcess * windExcess * glideVulnerability,
    0.42,
    1.0,
  );
}

/** Fast exact x^0.625 = x^(1/2) * x^(1/8) for MacCready climb-to-cruise scaling. */
function pow0625(x: number): number {
  if (x <= 0) return 0;
  const s = Math.sqrt(x);
  return s * Math.sqrt(Math.sqrt(s));
}

function computePolarLclPenalty(
  blDepthM: number,
  lclAglM: number,
  glideVulnerability: number,
): number {
  const usableTopAgl = Math.min(blDepthM, lclAglM * 1.18);
  const cloudCap =
    lclAglM < blDepthM * 0.84 ? clamp(lclAglM / (blDepthM * 0.84), 0.62, 1.0) : 1.0;
  // Clamp ratio <= 1 so smaller glideVulnerability (higher bestGlide) is strictly monotonically better
  if (usableTopAgl >= 1450) return clamp(cloudCap, 0.42, 1.0);
  const ceilingNorm = usableTopAgl <= 116 ? 0.08 : usableTopAgl / 1450;
  const s = Math.sqrt(Math.sqrt(ceilingNorm));
  const ceilingFactor = 1 - (1 - s) * (1.12 * glideVulnerability);
  return clamp(cloudCap * ceilingFactor, 0.42, 1.0);
}

function quantizeMemberBuffer(
  layer: SoaringLayer,
  buf: Float64Array,
  count: number,
  out: QuantizedByteQuad,
): void {
  sortSmallBuffer(buf, count);
  const p10Byte = encodeLayerValue(layer, quantileSorted(buf, count, 0.1), 'p10');
  const p50Byte = encodeLayerValue(layer, quantileSorted(buf, count, 0.5), 'p50');
  const p90Byte = encodeLayerValue(layer, quantileSorted(buf, count, 0.9), 'p90');
  out.p10 = p10Byte;
  out.p50 = p50Byte;
  out.p90 = p90Byte;
  out.spread = p90Byte - p10Byte;
}

function computeEmptyByteQuad(
  layer: SoaringLayer,
  hsurfM: number,
  out: QuantizedByteQuad,
): void {
  if (layer === 'wstar') {
    // 0.10 / 0.15 / 0.20 m/s (all < 0.5 m/s cutoff; spread 0.10 < 0.25)
    out.p10 = 2;
    out.p50 = 3;
    out.p90 = 4;
    out.spread = 2;
    return;
  }
  if (layer === 'hcrit') {
    // Ensure decoded AGL is strictly < 300 m for p10, p50, and p90, and spread < 150 m
    const p10Byte = encodeLayerValue('hcrit', hsurfM + 100, 'p10');
    const p50Byte = encodeLayerValue('hcrit', hsurfM + 150, 'p50');
    const p90Byte = encodeLayerValue('hcrit', hsurfM + 200, 'p90');
    out.p10 = p10Byte;
    out.p50 = p50Byte;
    out.p90 = p90Byte;
    out.spread = p90Byte - p10Byte;
    return;
  }
  // pfd and xc are 0 (below 80 km / 40 km/h cutoffs)
  out.p10 = 0;
  out.p50 = 0;
  out.p90 = 0;
  out.spread = 0;
}

interface DailyCellWorkspace {
  readonly baseIntegral: Float64Array;
  readonly blPeak: Float64Array;
  readonly windMs: Float64Array;
  readonly lclAglM: Float64Array;
  readonly polarBuf: Float64Array;
}

function createDailyWorkspace(): DailyCellWorkspace {
  return {
    baseIntegral: new Float64Array(21),
    blPeak: new Float64Array(21),
    windMs: new Float64Array(21),
    lclAglM: new Float64Array(21),
    polarBuf: new Float64Array(21),
  };
}

function evaluateDailyMemberBase(
  geo: StaticGeographyCache,
  syn: DaySynopticGridCache,
  idx: number,
  day: number,
  stale: boolean,
  ws: DailyCellWorkspace,
): number {
  const profile = DAY_PROFILES[day];
  const members = getMemberPerturbations(day, stale);

  const lat = geo.lat[idx];
  const lng = geo.lng[idx];
  const rb = geo.ridge[idx];
  const water = geo.water[idx];
  const col = idx % geo.width;
  const colHourBase = col * DAYLIGHT_HOURS.length;

  const baseCorridor = syn.baseCorridor[idx];
  const localUncertainty = syn.localUncertainty[idx];
  const windBase = syn.windBase[idx];

  const count = members.count;
  for (let m = 0; m < count; m++) {
    let frontShadow = 0;
    if (profile.hasFront) {
      const frontPos = profile.frontBaseLat + members.frontPhase[m] * profile.frontShiftDeg;
      frontShadow = clamp((lat - frontPos - (lng - 6.5) * 0.35) * profile.frontSlope, 0, 0.76);
    }

    const buoyancyMul = clamp(1 + members.thermal[m] * localUncertainty, 0.25, 1.55);
    const dq = clamp(
      baseCorridor * (1 - frontShadow * 0.78) * profile.scale * buoyancyMul,
      0.03,
      1.32,
    );

    const wPeak = 3.55 * dq;
    const blPeak = 1880 * dq;

    // Nonlinear hourly soaring threshold integration across 08:00..19:00 BEFORE quantile reduction
    let thermalIntegral = 0;
    for (let h = 0; h < DAYLIGHT_HOURS.length; h++) {
      const df = geo.colDiurnal[colHourBase + h];
      if (wPeak * df >= 0.5 && blPeak * geo.colBlScale[colHourBase + h] >= 300) {
        thermalIntegral += geo.colDiurnalPow[colHourBase + h];
      }
    }

    if (thermalIntegral <= 0) {
      ws.baseIntegral[m] = 0;
      ws.blPeak[m] = blPeak;
      ws.windMs[m] = 0;
      ws.lclAglM[m] = 0;
      continue;
    }

    ws.baseIntegral[m] = 98 * pow0625(wPeak / 3.2) * thermalIntegral;
    ws.blPeak[m] = blPeak > 300 ? blPeak : 300;
    ws.windMs[m] = clamp(
      windBase + members.wind[m] * (1.2 + day * 0.85) + frontShadow * 4.5,
      1.5,
      22.0,
    );
    const dewpointSpread = clamp(
      14.2 - profile.moistureBase * 8.0 - members.moisture[m] * (1.6 + day * 0.75) + rb * 2.2 - water * 5.0 - frontShadow * 3.5,
      3.0,
      22.0,
    );
    ws.lclAglM[m] = 125 * dewpointSpread;
  }

  return count;
}

function quantizeDailyPfdForPolar(
  ws: DailyCellWorkspace,
  count: number,
  polar: GliderPolar,
  out: QuantizedByteQuad,
): void {
  const polarSpec = GLIDER_POLARS[polar];
  const glideVuln = 36 / polarSpec.bestGlide;

  for (let m = 0; m < count; m++) {
    const base = ws.baseIntegral[m];
    if (base <= 0) {
      ws.polarBuf[m] = 0;
      continue;
    }
    const windPen = computePolarWindPenalty(ws.windMs[m], glideVuln);
    const lclPen = computePolarLclPenalty(ws.blPeak[m], ws.lclAglM[m], glideVuln);
    const pfdKm = base * polarSpec.factor * windPen * lclPen;
    ws.polarBuf[m] = pfdKm < 60 ? 0 : pfdKm;
  }

  quantizeMemberBuffer('pfd', ws.polarBuf, count, out);
}

interface HourlyCellWorkspace {
  readonly wstarBuf: Float64Array;
  readonly wstarPowBuf: Float64Array;
  readonly hcritBuf: Float64Array;
  readonly xcBuf: Float64Array;
  readonly windBuf: Float64Array;
  readonly lclBuf: Float64Array;
}

function createHourlyWorkspace(): HourlyCellWorkspace {
  return {
    wstarBuf: new Float64Array(21),
    wstarPowBuf: new Float64Array(21),
    hcritBuf: new Float64Array(21),
    xcBuf: new Float64Array(21),
    windBuf: new Float64Array(21),
    lclBuf: new Float64Array(21),
  };
}

function evaluateHourlyMemberPhysics(
  geo: StaticGeographyCache,
  syn: DaySynopticGridCache,
  idx: number,
  day: number,
  hour: number,
  stale: boolean,
  ws: HourlyCellWorkspace,
): number {
  const profile = DAY_PROFILES[day];
  const members = getMemberPerturbations(day, stale);
  const lat = geo.lat[idx];
  const lng = geo.lng[idx];
  const hsurfM = geo.hsurf_m[idx];
  const rb = geo.ridge[idx];
  const water = geo.water[idx];
  const invWater = 1 - water;
  const col = idx % geo.width;
  const hourIdx = hour - 8;
  const df = geo.colDiurnal[col * DAYLIGHT_HOURS.length + hourIdx];
  const blScale = geo.colBlScale[col * DAYLIGHT_HOURS.length + hourIdx];

  const daySeed = day * 5.7 + (stale ? 0.35 : 0);

  // Drifting 10-35 km mesoscale convective cells across 08:00..19:00
  const hrDriftLng = (hour - 12) * 0.11;
  const hrDriftLat = (hour - 12) * 0.04;
  const fineCells = fbm((lng - hrDriftLng) * 2.55 + daySeed, (lat - hrDriftLat) * 3.55 + daySeed * 0.7);
  const micro = valNoise((lng - hrDriftLng) * 5.4 + daySeed * 1.3, (lat - hrDriftLat) * 7.2 + hour * 0.28);
  const cpRaw = (fineCells * 0.68 + micro * 0.32 - 0.14) / 0.74;
  const cellPulse = cpRaw <= 0 ? 0 : cpRaw >= 1 ? 1 : Math.pow(cpRaw, 1.35);

  const odSpot =
    hour >= 15
      ? ellipseSpot(lat, lng, 47.32 + (hour - 15) * 0.08, 10.05 + (hour - 15) * 0.12, 0.28, 0.42) *
        clamp((hour - 14.5) * 0.45, 0, 1)
      : 0;

  const baseCorridor = syn.baseCorridor[idx];
  const localUncertainty = syn.localUncertainty[idx];
  const windBase = syn.windBase[idx] + (hour - 13) * 0.18;
  const baseInst = (0.06 + 0.52 * (rb > 1.2 ? 1.2 : rb) + 0.92 * cellPulse) * invWater;

  const count = members.count;
  for (let m = 0; m < count; m++) {
    let frontShadow = 0;
    if (profile.hasFront) {
      const frontPos = profile.frontBaseLat + members.frontPhase[m] * profile.frontShiftDeg;
      frontShadow = clamp((lat - frontPos - (lng - 6.5) * 0.35) * profile.frontSlope, 0, 0.76);
    }

    const buoyancyMul = clamp(1 + members.thermal[m] * localUncertainty, 0.25, 1.55);
    const odMul = odSpot > 0 ? 1 - odSpot * clamp(0.68 + 0.24 * members.moisture[m], 0.25, 0.92) : 1;

    const dq = clamp(
      baseCorridor * (1 - frontShadow * 0.78) * profile.scale * buoyancyMul,
      0.03,
      1.32,
    );
    const iq = clamp(
      baseInst * odMul * (1 - frontShadow * 0.8) * profile.scale * buoyancyMul,
      0.02,
      1.35,
    );

    const wstar = 3.65 * iq * df;
    const blDepth = Math.max(100, 1880 * (0.55 * dq + 0.45 * iq) * blScale);
    const hcritMsl = Math.min(4350, hsurfM + blDepth);

    const windMs = clamp(
      windBase + members.wind[m] * (1.2 + day * 0.85) + frontShadow * 4.5,
      1.5,
      22.0,
    );
    const dewpointSpread = clamp(
      14.2 - profile.moistureBase * 8.0 - members.moisture[m] * (1.6 + day * 0.75) + rb * 2.2 - water * 5.0 - frontShadow * 3.5,
      3.0,
      22.0,
    );
    const lclAglM = 125 * dewpointSpread;

    ws.wstarBuf[m] = wstar;
    ws.wstarPowBuf[m] = wstar >= 0.5 && hcritMsl - hsurfM >= 300 ? 130 * pow0625(wstar / 3.2) : 0;
    ws.hcritBuf[m] = hcritMsl;
    ws.windBuf[m] = windMs;
    ws.lclBuf[m] = lclAglM;
  }

  return count;
}

function quantizeMemberXcForPolar(
  ws: HourlyCellWorkspace,
  count: number,
  hsurfM: number,
  polar: GliderPolar,
  out: QuantizedByteQuad,
): void {
  const polarSpec = GLIDER_POLARS[polar];
  const glideVuln = 36 / polarSpec.bestGlide;

  for (let m = 0; m < count; m++) {
    const baseXc = ws.wstarPowBuf[m];
    if (baseXc <= 0) {
      ws.xcBuf[m] = 0;
      continue;
    }
    const agl = ws.hcritBuf[m] - hsurfM;
    const windPen = computePolarWindPenalty(ws.windBuf[m], glideVuln);
    const lclPen = computePolarLclPenalty(agl, ws.lclBuf[m], glideVuln);
    ws.xcBuf[m] = baseXc * polarSpec.factor * windPen * lclPen;
  }

  quantizeMemberBuffer('xc', ws.xcBuf, count, out);
}

function putBundleCache(key: string, bundle: CachedStatBundle): void {
  if (gridBundleCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = gridBundleCache.keys().next().value;
    if (oldestKey !== undefined) gridBundleCache.delete(oldestKey);
  }
  gridBundleCache.set(key, bundle);
}

function makeBundleKey(
  layer: SoaringLayer,
  day: number,
  hour: number,
  polar: GliderPolar,
  empty: boolean,
  stale: boolean,
): string {
  const hourKey = layer === 'pfd' ? 'd' : String(hour);
  const polarKey = layer === 'pfd' || layer === 'xc' ? polar : '_';
  return `${layer}|${day}|${hourKey}|${polarKey}|${empty ? 1 : 0}|${stale ? 1 : 0}`;
}

interface MutableBundleAccumulator {
  readonly p10: Uint8Array;
  readonly p50: Uint8Array;
  readonly p90: Uint8Array;
  readonly spread: Uint8Array;
  maxP10: number;
  maxP50: number;
  maxP90: number;
  maxSpread: number;
}

function createAccumulator(n: number): MutableBundleAccumulator {
  return {
    p10: new Uint8Array(n),
    p50: new Uint8Array(n),
    p90: new Uint8Array(n),
    spread: new Uint8Array(n),
    maxP10: 0,
    maxP50: 0,
    maxP90: 0,
    maxSpread: 0,
  };
}

function recordQuad(acc: MutableBundleAccumulator, i: number, q: QuantizedByteQuad): void {
  acc.p10[i] = q.p10;
  acc.p50[i] = q.p50;
  acc.p90[i] = q.p90;
  acc.spread[i] = q.spread;
  if (q.p10 > acc.maxP10) acc.maxP10 = q.p10;
  if (q.p50 > acc.maxP50) acc.maxP50 = q.p50;
  if (q.p90 > acc.maxP90) acc.maxP90 = q.p90;
  if (q.spread > acc.maxSpread) acc.maxSpread = q.spread;
}

function finalizeAccumulator(layer: SoaringLayer, acc: MutableBundleAccumulator): CachedStatBundle {
  return {
    p10: acc.p10,
    p50: acc.p50,
    p90: acc.p90,
    spread: acc.spread,
    maxByStat: {
      p10: decodeLayerValue(layer, acc.maxP10, 'p10'),
      p50: decodeLayerValue(layer, acc.maxP50, 'p50'),
      p90: decodeLayerValue(layer, acc.maxP90, 'p90'),
      spread: decodeLayerValue(layer, acc.maxSpread, 'spread'),
    },
  };
}

function buildEmptyLayerStatBundle(layer: SoaringLayer): CachedStatBundle {
  const geo = getStaticGeographyCache();
  const n = geo.cellCount;
  const quad: QuantizedByteQuad = { p10: 0, p50: 0, p90: 0, spread: 0 };
  const acc = createAccumulator(n);

  for (let i = 0; i < n; i++) {
    computeEmptyByteQuad(layer, geo.hsurf_m[i], quad);
    recordQuad(acc, i, quad);
  }
  return finalizeAccumulator(layer, acc);
}

function buildDailyPfdBundles(
  day: number,
  hour: number,
  requestedPolar: GliderPolar,
  stale: boolean,
): CachedStatBundle {
  const geo = getStaticGeographyCache();
  const n = geo.cellCount;
  const syn = getDaySynopticCache(geo, day, stale);
  const quad: QuantizedByteQuad = { p10: 0, p50: 0, p90: 0, spread: 0 };
  const ws = createDailyWorkspace();

  const accByPolar: Record<GliderPolar, MutableBundleAccumulator> = {
    club: createAccumulator(n),
    '15m': createAccumulator(n),
    '18m': createAccumulator(n),
    open: createAccumulator(n),
  };

  for (let i = 0; i < n; i++) {
    const count = evaluateDailyMemberBase(geo, syn, i, day, stale, ws);
    for (const p of ALL_POLARS) {
      quantizeDailyPfdForPolar(ws, count, p, quad);
      recordQuad(accByPolar[p], i, quad);
    }
  }

  let requestedBundle!: CachedStatBundle;
  for (const p of ALL_POLARS) {
    const bundle = finalizeAccumulator('pfd', accByPolar[p]);
    putBundleCache(makeBundleKey('pfd', day, hour, p, false, stale), bundle);
    if (p === requestedPolar) requestedBundle = bundle;
  }
  return requestedBundle;
}

function buildHourlyLayerBundles(
  requestedLayer: Exclude<SoaringLayer, 'pfd'>,
  day: number,
  hour: number,
  requestedPolar: GliderPolar,
  stale: boolean,
): CachedStatBundle {
  const geo = getStaticGeographyCache();
  const n = geo.cellCount;
  const syn = getDaySynopticCache(geo, day, stale);
  const quad: QuantizedByteQuad = { p10: 0, p50: 0, p90: 0, spread: 0 };
  const ws = createHourlyWorkspace();

  const wstarAcc = createAccumulator(n);
  const hcritAcc = createAccumulator(n);
  const xcAccByPolar: Record<GliderPolar, MutableBundleAccumulator> = {
    club: createAccumulator(n),
    '15m': createAccumulator(n),
    '18m': createAccumulator(n),
    open: createAccumulator(n),
  };

  for (let i = 0; i < n; i++) {
    const count = evaluateHourlyMemberPhysics(geo, syn, i, day, hour, stale, ws);
    const hsurfM = geo.hsurf_m[i];

    // Quantize per-polar XC before sorting ws.wstarBuf/ws.hcritBuf so member indices stay aligned
    for (const p of ALL_POLARS) {
      quantizeMemberXcForPolar(ws, count, hsurfM, p, quad);
      recordQuad(xcAccByPolar[p], i, quad);
    }

    quantizeMemberBuffer('wstar', ws.wstarBuf, count, quad);
    recordQuad(wstarAcc, i, quad);

    quantizeMemberBuffer('hcrit', ws.hcritBuf, count, quad);
    recordQuad(hcritAcc, i, quad);
  }

  const wstarBundle = finalizeAccumulator('wstar', wstarAcc);
  putBundleCache(makeBundleKey('wstar', day, hour, '18m', false, stale), wstarBundle);

  const hcritBundle = finalizeAccumulator('hcrit', hcritAcc);
  putBundleCache(makeBundleKey('hcrit', day, hour, '18m', false, stale), hcritBundle);

  let requestedXcBundle!: CachedStatBundle;
  for (const p of ALL_POLARS) {
    const bundle = finalizeAccumulator('xc', xcAccByPolar[p]);
    putBundleCache(makeBundleKey('xc', day, hour, p, false, stale), bundle);
    if (p === requestedPolar) requestedXcBundle = bundle;
  }

  if (requestedLayer === 'wstar') return wstarBundle;
  if (requestedLayer === 'hcrit') return hcritBundle;
  return requestedXcBundle;
}

function getOrComputeStatBundle(
  layer: SoaringLayer,
  day: number,
  hour: number,
  polar: GliderPolar,
  empty: boolean,
  stale: boolean,
): CachedStatBundle {
  const key = makeBundleKey(layer, day, hour, polar, empty, stale);
  const cached = gridBundleCache.get(key);
  if (cached) return cached;

  if (empty) {
    const built = buildEmptyLayerStatBundle(layer);
    putBundleCache(key, built);
    return built;
  }

  if (layer === 'pfd') {
    return buildDailyPfdBundles(day, hour, polar, stale);
  }

  return buildHourlyLayerBundles(layer, day, hour, polar, stale);
}

/**
 * Generates a deterministic quantized uint8 forecast grid honoring OD-1, OD-2, and OD-4.
 * Per-member nonlinear PFD and XC computation incorporates synthetic BL wind and LCL penalties
 * across all 4 polars before percentile reduction (`p10 <= p50 <= p90`, `spread == p90 - p10`).
 */
export function generateLayerGrid(
  req: LayerGridRequest,
  options?: GridGenerationOptions,
): QuantizedLayerGrid {
  const { model, isEmptyScenario } = validateLayerGridRequest(req);
  const empty = Boolean(options?.empty || isEmptyScenario);
  const stale = Boolean(options?.stale);
  const geo = getStaticGeographyCache();
  const bundle = getOrComputeStatBundle(req.layer, req.day, req.hour, req.polar, empty, stale);

  return {
    layer: req.layer,
    stat: req.stat,
    model,
    day: req.day,
    hour: req.hour,
    polar: req.polar,
    width: geo.width,
    height: geo.height,
    bounds: DOMAIN_BOUNDS,
    // Defensive copy keeps internal cache immutable against caller mutations
    values: new Uint8Array(bundle[req.stat]),
    hsurf_m: geo.hsurf_m,
    maxValue: bundle.maxByStat[req.stat],
  };
}

function zeroHourlyArray(): readonly number[] {
  return DAYLIGHT_HOURS.map(() => 0);
}

/**
 * Samples the exact snapped grid cell used by `generateLayerGrid` so hover readouts
 * and `PointAnalysisResponse` share identical quantized values (zero rounding drift).
 */
export function samplePointMetrics(
  lat: number,
  lng: number,
  day: number,
  options?: GridGenerationOptions,
): PointMetricsSample {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new RangeError(`Invalid coordinates: lat=${String(lat)}, lng=${String(lng)}`);
  }
  const model = modelForDay(day);
  const empty = Boolean(options?.empty);
  const stale = Boolean(options?.stale);

  const cell = latLngToGridCell(lat, lng, GRID_WIDTH, GRID_HEIGHT, DOMAIN_BOUNDS);
  if (cell === null) {
    const zeroQuantiles: EnsembleQuantiles = { p10: 0, p50: 0, p90: 0 };
    return {
      lat,
      lng,
      cell: null,
      inside_domain: false,
      model,
      day,
      hsurf_m: 0,
      hours: DAYLIGHT_HOURS,
      pfd_by_polar: {
        club: zeroQuantiles,
        '15m': zeroQuantiles,
        '18m': zeroQuantiles,
        open: zeroQuantiles,
      },
      wstar: zeroHourlyArray(),
      wstar_p10: zeroHourlyArray(),
      wstar_p90: zeroHourlyArray(),
      hcrit_msl: zeroHourlyArray(),
      hcrit_agl: zeroHourlyArray(),
      hcrit_p10_msl: zeroHourlyArray(),
      hcrit_p90_msl: zeroHourlyArray(),
      xc_by_polar: {
        club: zeroHourlyArray(),
        '15m': zeroHourlyArray(),
        '18m': zeroHourlyArray(),
        open: zeroHourlyArray(),
      },
      xc_p10_by_polar: {
        club: zeroHourlyArray(),
        '15m': zeroHourlyArray(),
        '18m': zeroHourlyArray(),
        open: zeroHourlyArray(),
      },
      xc_p90_by_polar: {
        club: zeroHourlyArray(),
        '15m': zeroHourlyArray(),
        '18m': zeroHourlyArray(),
        open: zeroHourlyArray(),
      },
      bl_wind_ms: zeroHourlyArray(),
      lcl_agl_m: zeroHourlyArray(),
    };
  }

  const geo = getStaticGeographyCache();
  const syn = getDaySynopticCache(geo, day, stale);
  const snapped = gridCellToLatLng(cell.col, cell.row, geo.width, geo.height, DOMAIN_BOUNDS);
  const hsurfM = geo.hsurf_m[cell.index];
  const quad: QuantizedByteQuad = { p10: 0, p50: 0, p90: 0, spread: 0 };

  // 1. Daily PFD across all 4 polars using the exact same cell pipeline as generateLayerGrid
  const dailyWs = createDailyWorkspace();
  const pfdByPolar = {} as Record<GliderPolar, EnsembleQuantiles>;
  if (empty) {
    computeEmptyByteQuad('pfd', hsurfM, quad);
    const emptyQ: EnsembleQuantiles = {
      p10: decodeLayerValue('pfd', quad.p10, 'p10'),
      p50: decodeLayerValue('pfd', quad.p50, 'p50'),
      p90: decodeLayerValue('pfd', quad.p90, 'p90'),
    };
    for (const polar of ALL_POLARS) {
      pfdByPolar[polar] = emptyQ;
    }
  } else {
    const count = evaluateDailyMemberBase(geo, syn, cell.index, day, stale, dailyWs);
    for (const polar of ALL_POLARS) {
      quantizeDailyPfdForPolar(dailyWs, count, polar, quad);
      pfdByPolar[polar] = {
        p10: decodeLayerValue('pfd', quad.p10, 'p10'),
        p50: decodeLayerValue('pfd', quad.p50, 'p50'),
        p90: decodeLayerValue('pfd', quad.p90, 'p90'),
      };
    }
  }

  // 2. Hourly 08:00..19:00 metrics using the exact same member physics + quantization
  const wstar: number[] = [];
  const wstarP10: number[] = [];
  const wstarP90: number[] = [];
  const hcritMsl: number[] = [];
  const hcritAgl: number[] = [];
  const hcritP10Msl: number[] = [];
  const hcritP90Msl: number[] = [];
  const blWindMs: number[] = [];
  const lclAglM: number[] = [];

  const xcByPolar: Record<GliderPolar, number[]> = { club: [], '15m': [], '18m': [], open: [] };
  const xcP10ByPolar: Record<GliderPolar, number[]> = { club: [], '15m': [], '18m': [], open: [] };
  const xcP90ByPolar: Record<GliderPolar, number[]> = { club: [], '15m': [], '18m': [], open: [] };

  const ws = createHourlyWorkspace();

  for (const hour of DAYLIGHT_HOURS) {
    if (empty) {
      computeEmptyByteQuad('wstar', hsurfM, quad);
      wstarP10.push(decodeLayerValue('wstar', quad.p10, 'p10'));
      wstar.push(decodeLayerValue('wstar', quad.p50, 'p50'));
      wstarP90.push(decodeLayerValue('wstar', quad.p90, 'p90'));

      computeEmptyByteQuad('hcrit', hsurfM, quad);
      const h50 = decodeLayerValue('hcrit', quad.p50, 'p50');
      hcritP10Msl.push(decodeLayerValue('hcrit', quad.p10, 'p10'));
      hcritMsl.push(h50);
      hcritP90Msl.push(decodeLayerValue('hcrit', quad.p90, 'p90'));
      hcritAgl.push(computeAglM(h50, hsurfM));

      for (const polar of ALL_POLARS) {
        xcP10ByPolar[polar].push(0);
        xcByPolar[polar].push(0);
        xcP90ByPolar[polar].push(0);
      }

      blWindMs.push(4.0);
      lclAglM.push(400);
      continue;
    }

    const count = evaluateHourlyMemberPhysics(geo, syn, cell.index, day, hour, stale, ws);

    // Compute per-polar XC BEFORE sorting ws.wstarBuf/ws.hcritBuf so member indices stay aligned
    for (const polar of ALL_POLARS) {
      quantizeMemberXcForPolar(ws, count, hsurfM, polar, quad);
      xcP10ByPolar[polar].push(decodeLayerValue('xc', quad.p10, 'p10'));
      xcByPolar[polar].push(decodeLayerValue('xc', quad.p50, 'p50'));
      xcP90ByPolar[polar].push(decodeLayerValue('xc', quad.p90, 'p90'));
    }

    quantizeMemberBuffer('wstar', ws.wstarBuf, count, quad);
    wstarP10.push(decodeLayerValue('wstar', quad.p10, 'p10'));
    wstar.push(decodeLayerValue('wstar', quad.p50, 'p50'));
    wstarP90.push(decodeLayerValue('wstar', quad.p90, 'p90'));

    quantizeMemberBuffer('hcrit', ws.hcritBuf, count, quad);
    const h50 = decodeLayerValue('hcrit', quad.p50, 'p50');
    hcritP10Msl.push(decodeLayerValue('hcrit', quad.p10, 'p10'));
    hcritMsl.push(h50);
    hcritP90Msl.push(decodeLayerValue('hcrit', quad.p90, 'p90'));
    hcritAgl.push(computeAglM(h50, hsurfM));

    sortSmallBuffer(ws.windBuf, count);
    sortSmallBuffer(ws.lclBuf, count);
    blWindMs.push(Math.round(quantileSorted(ws.windBuf, count, 0.5) * 10) / 10);
    lclAglM.push(Math.round(quantileSorted(ws.lclBuf, count, 0.5)));
  }

  return {
    lat: snapped.lat,
    lng: snapped.lng,
    cell,
    inside_domain: true,
    model,
    day,
    hsurf_m: hsurfM,
    hours: DAYLIGHT_HOURS,
    pfd_by_polar: pfdByPolar,
    wstar,
    wstar_p10: wstarP10,
    wstar_p90: wstarP90,
    hcrit_msl: hcritMsl,
    hcrit_agl: hcritAgl,
    hcrit_p10_msl: hcritP10Msl,
    hcrit_p90_msl: hcritP90Msl,
    xc_by_polar: xcByPolar,
    xc_p10_by_polar: xcP10ByPolar,
    xc_p90_by_polar: xcP90ByPolar,
    bl_wind_ms: blWindMs,
    lcl_agl_m: lclAglM,
  };
}
